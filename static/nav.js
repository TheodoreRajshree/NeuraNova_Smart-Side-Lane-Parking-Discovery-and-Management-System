'use strict';
/* Navigation engine. Two layers:
   1. Pure core (geometry, route model, Navigator): no DOM, unit-tested in Node.
   2. Map providers: Google Maps (needs key) or OpenStreetMap + OSRM (free, prototype use). */
(function (root) {
  const R = 6371000, RAD = Math.PI / 180;

  /* ---------------- geometry ---------------- */
  const hav = (a, b) => {
    const dLa = (b.lat - a.lat) * RAD, dLo = (b.lng - a.lng) * RAD;
    const x = Math.sin(dLa / 2) ** 2 + Math.cos(a.lat * RAD) * Math.cos(b.lat * RAD) * Math.sin(dLo / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(x));
  };
  const toXY = (p, ref) => ({x: (p.lng - ref.lng) * RAD * R * Math.cos(ref.lat * RAD), y: (p.lat - ref.lat) * RAD * R});

  /* Snap a GPS point to the route. Returns {d: metres off the route, along: metres travelled along it}.
     Searches near the last known position first so a route that doubles back cannot snap to the wrong leg. */
  function snap(pt, path, cum, hint) {
    const scan = (lo, hi) => {
      let best = {d: Infinity, along: 0};
      for (let i = lo; i < hi; i++) {
        const a = toXY(path[i], pt), b = toXY(path[i + 1], pt);
        const dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy;
        const t = l2 ? Math.max(0, Math.min(1, (-a.x * dx - a.y * dy) / l2)) : 0;
        const d = Math.hypot(a.x + t * dx, a.y + t * dy);
        if (d < best.d) best = {d, along: cum[i] + t * Math.sqrt(l2)};
      }
      return best;
    };
    const n = path.length - 1;
    if (hint != null) {
      let lo = 0; while (lo < n - 1 && cum[lo + 1] < hint - 150) lo++;
      let hi = lo; while (hi < n && cum[hi] < hint + 1500) hi++;
      const w = scan(lo, Math.max(hi, lo + 1));
      if (w.d < 80) return w;
    }
    return scan(0, n);
  }

  /* ---------------- instruction text and icons ---------------- */
  const ICON = {left: '↰', right: '↱', straight: '↑', 'slight-left': '↖', 'slight-right': '↗',
                'sharp-left': '↙', 'sharp-right': '↘', uturn: '↶', roundabout: '⟳', arrive: '⚑', depart: '↑'};
  const iconFromGoogle = m => {
    m = (m || '').toLowerCase();
    if (m.includes('uturn')) return 'uturn';
    if (m.includes('roundabout')) return 'roundabout';
    if (m.includes('sharp-left')) return 'sharp-left';
    if (m.includes('sharp-right')) return 'sharp-right';
    if (m.includes('slight-left') || m.includes('keep-left') || m.includes('fork-left') || m.includes('ramp-left')) return 'slight-left';
    if (m.includes('slight-right') || m.includes('keep-right') || m.includes('fork-right') || m.includes('ramp-right')) return 'slight-right';
    if (m.includes('left')) return 'left';
    if (m.includes('right')) return 'right';
    return 'straight';
  };
  const compass = b => ['north', 'northeast', 'east', 'southeast', 'south', 'southwest', 'west', 'northwest'][Math.round(((b % 360) + 360) % 360 / 45) % 8];
  function osrmStep(s) {
    const m = s.maneuver || {}, mod = (m.modifier || '').toLowerCase(), name = s.name ? ' onto ' + s.name : '';
    const dir = mod === 'uturn' ? 'uturn' : mod.replace(' ', '-').replace('sharp-', 'sharp-');
    const icon = ICON[dir] ? dir : 'straight';
    let text;
    switch (m.type) {
      case 'depart': text = 'Head ' + compass(m.bearing_after || 0) + (s.name ? ' on ' + s.name : ''); return {text, icon: 'depart'};
      case 'arrive': return {text: 'Arrive at your destination', icon: 'arrive'};
      case 'roundabout': case 'rotary': return {text: 'Enter the roundabout' + (m.exit ? ' and take exit ' + m.exit : ''), icon: 'roundabout'};
      case 'exit roundabout': case 'exit rotary': return {text: 'Exit the roundabout' + name, icon: 'straight'};
      case 'new name': case 'continue': return mod && mod !== 'straight'
        ? {text: 'Continue ' + mod.replace('-', ' ') + name, icon} : {text: 'Continue straight' + name, icon: 'straight'};
      default:
        if (mod === 'uturn') return {text: 'Make a U-turn' + name, icon: 'uturn'};
        if (!mod || mod === 'straight') return {text: 'Continue straight' + name, icon: 'straight'};
        return {text: 'Turn ' + mod.replace('-', ' ') + name, icon};
    }
  }

  /* ---------------- route model ----------------
     norm = {steps: [{text, icon, coords: [{lat,lng}...]}], dur: seconds}
     Each step's text is the manoeuvre performed at the START of that step (Google and OSRM both work this way),
     so while driving step k the driver needs the instruction of step k+1. */
  function buildRoute(norm) {
    const path = [], steps = [];
    norm.steps.forEach(st => {
      st.coords.forEach((c, i) => {
        const last = path[path.length - 1];
        if (i === 0 && last && Math.abs(last.lat - c.lat) < 1e-7 && Math.abs(last.lng - c.lng) < 1e-7) return;
        path.push({lat: c.lat, lng: c.lng});
      });
      steps.push({text: st.text, icon: st.icon, endIdx: path.length - 1});
    });
    const cum = [0];
    for (let i = 1; i < path.length; i++) cum.push(cum[i - 1] + hav(path[i - 1], path[i]));
    steps.forEach(s => { s.endCum = cum[s.endIdx]; });
    return {path, cum, steps, total: cum[cum.length - 1], dur: norm.dur || 0};
  }

  const fmtDist = m => m >= 1000 ? (m / 1000).toFixed(1) + ' km' : Math.max(10, Math.round(m / 10) * 10) + ' m';
  const fmtDur = s => { const m = Math.max(1, Math.round(s / 60)); return m < 60 ? m + ' min' : Math.floor(m / 60) + ' h ' + (m % 60) + ' min'; };

  /* ---------------- Navigator ---------------- */
  class Navigator {
    constructor(route, dest) {
      this.r = route; this.dest = dest; this.k = 0; this.along = 0; this.off = 0; this.said = {}; this.arrived = false;
    }
    begin() { return [{type: 'say', text: this.r.steps[0] ? this.r.steps[0].text : 'Start driving'}]; }
    /* pt = {lat,lng}, acc = GPS accuracy in metres. Returns a snapshot for the UI plus events to speak. */
    update(pt, acc = 10) {
      const r = this.r, ev = [];
      const s = snap(pt, r.path, r.cum, this.along);
      this.along = Math.max(this.along, s.along - 5);           // progress never goes backwards (GPS jitter)
      const remaining = Math.max(0, r.total - this.along);
      if (!this.arrived && (hav(pt, this.dest) < Math.max(30, acc) || remaining < 25)) {
        this.arrived = true; ev.push({type: 'say', text: 'You have arrived'});
        return {arrived: true, remaining: 0, eta: 0, offRoute: false, events: ev, along: this.along, deviation: s.d};
      }
      while (this.k < r.steps.length - 1 && r.steps[this.k].endCum < this.along + 3) this.k++;
      const cur = r.steps[this.k], next = r.steps[this.k + 1];
      const upcoming = next ? {text: next.text, icon: next.icon} : {text: 'Arrive at your destination', icon: 'arrive'};
      const toTurn = Math.max(0, cur.endCum - this.along);
      const key = this.k;
      if (toTurn <= 60 && !this.said[key + 'n']) { this.said[key + 'n'] = 1; ev.push({type: 'say', text: upcoming.text}); }
      else if (toTurn <= 320 && toTurn > 90 && cur.endCum - (this.k ? r.steps[this.k - 1].endCum : 0) > 180 && !this.said[key + 'f']) {
        this.said[key + 'f'] = 1; ev.push({type: 'say', text: 'In ' + fmtDist(toTurn).replace(' m', ' metres') + ', ' + upcoming.text.toLowerCase()});
      }
      this.off = s.d > Math.max(45, acc * 1.5) ? this.off + 1 : 0;   // 3 bad fixes in a row = really off route
      const frac = r.total ? remaining / r.total : 0;
      return {arrived: false, upcoming, toTurn, remaining, eta: r.dur * frac, offRoute: this.off >= 3,
              events: ev, along: this.along, deviation: s.d, stepIndex: this.k};
    }
  }

  /* Position at a given distance along the route (used by Demo drive). */
  function pointAt(route, m) {
    const {path, cum} = route; m = Math.max(0, Math.min(m, route.total));
    let i = 1; while (i < cum.length - 1 && cum[i] < m) i++;
    const a = path[i - 1], b = path[i], span = cum[i] - cum[i - 1] || 1, t = (m - cum[i - 1]) / span;
    return {lat: a.lat + (b.lat - a.lat) * t, lng: a.lng + (b.lng - a.lng) * t};
  }

  /* ---------------- providers (browser only) ---------------- */
  const loadScript = (src, test) => new Promise((res, rej) => {
    if (test && test()) return res();
    const s = document.createElement('script'); s.src = src; s.async = true; s.onload = res;
    s.onerror = () => rej(new Error('Could not load ' + src)); document.head.appendChild(s);
  });
  const loadCss = href => { if (!document.querySelector(`link[href="${href}"]`)) { const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = href; document.head.appendChild(l); } };

  function googleProvider(key) {
    let map, svc, rend, me, dest, panCb;
    const plain = h => { const d = document.createElement('div'); d.innerHTML = h; return d.textContent; };
    return {
      name: 'Google Maps',
      load() {
        if (window.google && google.maps && google.maps.DirectionsService) return Promise.resolve();
        return new Promise((res, rej) => {
          window.__gm = res;
          window.gm_authFailure = () => rej(new Error('Google rejected the API key (check billing, enabled APIs and referrer restrictions).'));
          loadScript(`https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(key)}&callback=__gm&v=weekly`).catch(rej);
        });
      },
      init(el, start, d) {
        dest = d; svc = new google.maps.DirectionsService();
        map = new google.maps.Map(el, {center: start, zoom: 15, disableDefaultUI: true, zoomControl: true, gestureHandling: 'greedy'});
        rend = new google.maps.DirectionsRenderer({map, suppressMarkers: true, polylineOptions: {strokeColor: '#0a4d9c', strokeWeight: 6}});
        new google.maps.Marker({map, position: d, label: {text: 'P', color: '#fff', fontWeight: '800'}, title: 'Parking lane'});
        me = new google.maps.Marker({map, position: start, title: 'You', zIndex: 9,
          icon: {path: google.maps.SymbolPath.CIRCLE, scale: 8, fillColor: '#1a73e8', fillOpacity: 1, strokeColor: '#fff', strokeWeight: 3}});
        map.addListener('dragstart', () => panCb && panCb());
      },
      route(from, d, fit) {
        return new Promise((res, rej) => svc.route({origin: from, destination: d, travelMode: 'DRIVING'}, (r, st) => {
          if (st !== 'OK') return rej(new Error('Google could not find a route (' + st + ').'));
          rend.setOptions({preserveViewport: !fit}); rend.setDirections(r);
          const leg = r.routes[0].legs[0];
          res({dur: leg.duration.value, steps: leg.steps.map(s => ({
            text: plain(s.instructions), icon: iconFromGoogle(s.maneuver),
            coords: s.path.map(p => ({lat: p.lat(), lng: p.lng()}))}))});
        }));
      },
      setMe(p) { me.setPosition(p); },
      follow(p, zoom) { map.panTo(p); if (zoom && map.getZoom() < zoom) map.setZoom(zoom); },
      onPan(cb) { panCb = cb; },
      fit() { rend.setOptions({preserveViewport: false}); rend.setMap(map); },
      destroy() { map = null; }
    };
  }

  function osmProvider() {
    let map, line, me, panCb, dest;
    const LV = '1.9.4', base = `https://cdnjs.cloudflare.com/ajax/libs/leaflet/${LV}/`;
    return {
      name: 'OpenStreetMap',
      load() { loadCss(base + 'leaflet.min.css'); return loadScript(base + 'leaflet.min.js', () => window.L); },
      init(el, start, d) {
        dest = d;
        map = L.map(el, {zoomControl: true}).setView([start.lat, start.lng], 15);
        L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {maxZoom: 19, attribution: '© OpenStreetMap contributors'}).addTo(map);
        L.marker([d.lat, d.lng], {icon: L.divIcon({className: 'pin-p', html: 'P', iconSize: [30, 30], iconAnchor: [15, 15]})}).addTo(map);
        me = L.marker([start.lat, start.lng], {icon: L.divIcon({className: 'pin-me', iconSize: [18, 18], iconAnchor: [9, 9]}), zIndexOffset: 1000}).addTo(map);
        map.on('dragstart', () => panCb && panCb());
        setTimeout(() => map && map.invalidateSize(), 50);
      },
      async route(from, d, fit) {
        const url = `https://router.project-osrm.org/route/v1/driving/${from.lng},${from.lat};${d.lng},${d.lat}?steps=true&geometries=geojson&overview=full`;
        const ctl = new AbortController(), to = setTimeout(() => ctl.abort(), 12000);
        let j;
        try { const r = await fetch(url, {signal: ctl.signal}); if (!r.ok) throw new Error('HTTP ' + r.status); j = await r.json(); }
        catch (e) { throw new Error('Routing service not reachable. Check your internet connection and retry.'); }
        finally { clearTimeout(to); }
        if (j.code !== 'Ok' || !j.routes || !j.routes[0]) throw new Error('No driving route found to this lane.');
        const rt = j.routes[0], steps = rt.legs[0].steps.map(s => Object.assign(osrmStep(s), {coords: s.geometry.coordinates.map(c => ({lat: c[1], lng: c[0]}))}));
        if (line) line.remove();
        const pts = steps.flatMap(s => s.coords.map(c => [c.lat, c.lng]));
        line = L.polyline(pts, {color: '#0a4d9c', weight: 6, opacity: .85}).addTo(map);
        if (fit) map.fitBounds(line.getBounds(), {padding: [24, 24]});
        return {dur: rt.duration, steps};
      },
      setMe(p) { me.setLatLng([p.lat, p.lng]); },
      follow(p, zoom) { map.setView([p.lat, p.lng], Math.max(map.getZoom(), zoom || 0), {animate: true}); },
      onPan(cb) { panCb = cb; },
      fit() { if (line) map.fitBounds(line.getBounds(), {padding: [24, 24]}); },
      destroy() { if (map) { map.remove(); map = null; } }
    };
  }

  const api = {hav, snap, buildRoute, Navigator, pointAt, osrmStep, iconFromGoogle, ICON, fmtDist, fmtDur,
               providers: {google: googleProvider, osm: osmProvider}};
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.NavCore = api;
})(typeof window !== 'undefined' ? window : globalThis);
