'use strict';
const $ = id => document.getElementById(id);
const B = window.BOOT, NC = window.NavCore;
const CODES = {Sitabuldi: 'SIT', Dharampeth: 'DHA', Sadar: 'SAD'};
const S = {zones: [], area: B.area, veh: 'ALL', sel: B.zone, scanned: !!B.scanned,
           me: {staff: false, parked: null}, reports: [], stats: null, tab: 'driver', lastOk: 0};

const esc = s => String(s).replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
const ago = iso => { const m = Math.round((Date.now() - Date.parse(iso)) / 60000); return m < 1 ? 'just now' : m < 60 ? m + ' min ago' : Math.round(m / 60) + ' h ago'; };
const cls = z => z.free === 0 ? 'bad' : z.free / z.capacity < .3 ? 'warn' : 'ok';
const zid = id => S.zones.find(z => z.id === id);
const inArea = () => S.zones.filter(z => z.area === S.area).sort((a, b) => a.distance - b.distance);
const shown = () => inArea().filter(z => S.veh === 'ALL' || z.vehicles.includes(S.veh));
// Only touch the DOM when the HTML really changed: no flicker, focus and scroll survive the 8 s refresh.
const put = (id, html) => { const e = $(id); if (e && e._h !== html) { e._h = html; e.innerHTML = html; } };

function toast(t) {
  const e = $('toast'); e.textContent = t; e.className = 'on';
  clearTimeout(toast.h); toast.h = setTimeout(() => e.className = '', 3200);
}
async function api(path, method = 'GET', body) {
  const r = await fetch(path, {method, credentials: 'same-origin', headers: {'Content-Type': 'application/json'}, body: body ? JSON.stringify(body) : undefined});
  let j = {}; try { j = await r.json(); } catch (e) {}
  if (!r.ok) { const e = new Error(j.error || 'Request failed'); e.status = r.status; throw e; }
  return j;
}
async function load() {
  try {
    const [zones, me] = await Promise.all([api('/api/zones'), api('/api/me')]);
    S.zones = zones; S.me = me; S.lastOk = Date.now();
    if (me.staff) [S.reports, S.stats] = await Promise.all([api('/api/reports?status=pending'), api('/api/stats')]);
    render();
  } catch (e) { S.lastOk = 0; tickLive(); }
}
function tickLive() {
  const e = $('live'); if (!e) return;
  if (!S.lastOk) { e.className = 'live off'; e.textContent = 'Offline, retrying…'; return; }
  const s = Math.round((Date.now() - S.lastOk) / 1000);
  e.className = 'live'; e.textContent = 'Live · updated ' + (s < 5 ? 'just now' : s + ' s ago');
}

/* ---------------------------------------------------------------- driver */
function renderDriver() {
  const all = S.zones, free = all.reduce((s, z) => s + z.free, 0), fresh = all.filter(z => !z.stale).length;
  put('stats', `<div class="stat"><b>${free}</b><span>free side-lane spaces now</span></div>
    <div class="stat"><b>${all.filter(z => z.free > 0).length}/${all.length}</b><span>lanes with space</span></div>
    <div class="stat"><b>${fresh}/${all.length}</b><span>lanes updated in the last ${30} min</span></div>`);
  put('areas', Object.keys(CODES).map(a => `<button class="chip" aria-pressed="${a === S.area}" data-area="${a}">${a}</button>`).join(''));
  const zs = inArea(), tot = zs.reduce((s, z) => s + z.free, 0), code = CODES[S.area];
  put('board', `<div><h2><span class="p">P</span>SMART PARKING – NAGPUR</h2>
    <div class="big">${tot} parking spaces available<small>SIDE LANE – ${esc(S.area.toUpperCase())}</small></div>
    <ul><li>Check available spaces</li><li>View parking charges</li><li>Get directions</li><li>Check parking rules</li></ul>
    <button class="scan" data-act="scan">${S.scanned ? 'Scan again' : 'Simulate scanning this board'}</button></div>
    <div><div class="qrbox"><img src="/qr/area/${code}.png" alt="QR code for ${esc(S.area)} board" width="96" height="96"></div>
    <div style="font-size:11px;text-align:center;margin-top:4px">Scan to find parking</div></div>`);
  $('res').hidden = !S.scanned;
  if (!S.scanned) return;

  put('veh', [['ALL', 'Any vehicle'], ['2W', 'Two-wheeler'], ['4W', 'Car']].map(v =>
    `<button class="chip" aria-pressed="${S.veh === v[0]}" data-veh="${v[0]}">${v[1]}</button>`).join(''));
  const list = shown();
  if (!list.some(z => z.id === S.sel)) S.sel = list.length ? list[0].id : null;
  const best = list.find(z => z.free > 0 && !z.stale) || list.find(z => z.free > 0);

  const at = B.zone && zid(B.zone);
  put('atzone', at && !S.me.parked ? `<div class="atzone"><div><b>You scanned the QR at ${esc(at.area)} ${esc(at.name)}</b>
    <div class="mut">${at.free} of ${at.capacity} spaces free. Parked? Register it so others see the real count.</div></div>
    <button class="btn ok" data-act="in-at" ${at.free ? '' : 'disabled'}>I have parked here</button></div>` : '');

  put('zones', list.length ? list.map(z => {
    const c = cls(z), tag = z.free === 0 ? '<span class="pill bad">✕ Full</span>' : z.stale ? '<span class="pill warn">? Unverified</span>'
      : z.free / z.capacity < .3 ? '<span class="pill warn">◐ Few left</span>' : '<span class="pill ok">✓ Available</span>';
    return `<button class="zone" data-zone="${z.id}" aria-current="${z.id === S.sel}">
      <div class="row"><b>${esc(z.name)} – ${esc(z.area)}</b><span class="${c}"><b>${z.free}</b> free of ${z.capacity}</span></div>
      <div class="row" style="margin-top:2px"><span class="mut">${S.pos ? NC.fmtDist(NC.hav(S.pos, z)) + ' from you · ' : ''}${z.distance} m from main road · ${ago(z.updated_at)}</span>
        <span>${best && best.id === z.id ? '<span class="pill best">★ Best pick</span> ' : ''}${tag}</span></div>
      <div class="bar"><i class="bg-${c}" style="width:${100 * z.free / z.capacity}%"></i></div></button>`; }).join('')
    : '<div class="card">No lane here allows this vehicle type. Try another area.</div>');
  drawMap(list);

  const z = zid(S.sel);
  if (!z) { put('detail', ''); return; }
  const c = cls(z), mine = S.me.parked === z.id, other = S.me.parked && !mine ? zid(S.me.parked) : null, has2 = z.vehicles.includes('2W'), has4 = z.vehicles.includes('4W');
  const fee = (has2 ? `Two-wheeler ₹${z.fee2w}/hr` : '') + (has2 && has4 ? ' · ' : '') + (has4 ? `Car ₹${z.fee4w}/hr` : '');
  put('detail', `<div class="card"><div class="row"><h3>${esc(z.name)} – ${esc(z.area)}</h3><span class="badge">NMC-approved</span></div>
    <div class="num ${c}">${z.free}<span class="mut"> / ${z.capacity} free</span></div>
    <p class="mut">${z.stale ? '⚠ Not updated for ' + z.age_min + ' min, so this may be out of date. ' : ''}Last update ${ago(z.updated_at)} by ${esc(z.source)}.</p>
    <table><tr><td>Charges</td><td>${fee}</td></tr>
    <tr><td>Allowed</td><td>${z.vehicles.map(v => v === '2W' ? 'Two-wheelers' : 'Cars').join(', ')}</td></tr>
    <tr><td>Legal timings</td><td>${esc(z.hours)}</td></tr>
    <tr><td>Distance</td><td>${z.distance} m from the main road</td></tr>
    <tr><td>Rules</td><td>Park within marked bays. No parking in front of gates. Pay the attendant.</td></tr></table>
    ${other ? `<p class="navwarn" style="margin:8px 0">You are registered as parked at <b>${esc(other.area)} ${esc(other.name)}</b>. Tap “I have left” there before parking here.</p>` : ''}
    <div class="btns"><button class="btn" data-act="route">Navigate here</button>
    ${mine ? `<button class="btn alt" data-act="out" data-lane="${z.id}">I have left</button>`
      : other ? `<button class="btn alt" data-act="out" data-lane="${other.id}">I have left ${esc(other.name)}</button>`
      : `<button class="btn alt" data-act="in" data-lane="${z.id}" ${z.free ? '' : 'disabled'}>I have parked here</button>`}</div></div>
    <div class="card"><div class="row" style="align-items:center"><div><b>Lane QR (second scan)</b>
    <p class="mut" style="margin:4px 0">Printed at the lane. Scanning it registers arrival. Code: ${z.id}</p>
    <div class="mut" style="word-break:break-all">${esc(B.base)}/zone/${z.id}</div></div>
    <div class="qrbox"><img src="/qr/zone/${z.id}.png" alt="QR code for zone ${z.id}" width="96" height="96"></div></div></div>`);
}

function drawMap(list) {
  let sv = `<svg viewBox="0 0 360 220" width="100%" role="img" aria-label="Schematic of side lanes off the main road">
    <rect x="0" y="96" width="360" height="28" fill="#555"/><line x1="0" y1="110" x2="360" y2="110" stroke="#ddd" stroke-dasharray="8 6"/>
    <text x="180" y="91" text-anchor="middle" font-size="11" fill="currentColor" opacity=".7">Main road (crowded)</text>
    <circle cx="16" cy="110" r="7" fill="#e8790c"/><text x="16" y="138" font-size="10" text-anchor="middle" fill="currentColor">You</text>`;
  list.forEach((z, i) => {
    const x = 70 + i * 110, up = i % 2 === 0, y2 = up ? 28 : 192, on = z.id === S.sel;
    const col = {ok: '#12803f', warn: '#d98b00', bad: '#c62f2f'}[cls(z)];
    sv += `<g data-zone="${z.id}" style="cursor:pointer" tabindex="0" role="button" aria-label="${esc(z.name)}, ${z.free} free">
      <rect x="${x - 9}" y="${up ? y2 : 124}" width="18" height="68" fill="#8a96a3" opacity=".55"/>
      <circle cx="${x}" cy="${y2}" r="${on ? 19 : 16}" fill="${col}" stroke="${on ? '#e8790c' : '#fff'}" stroke-width="${on ? 4 : 2}"/>
      <text x="${x}" y="${y2 + 5}" text-anchor="middle" font-size="14" font-weight="700" fill="#fff">${z.free}</text>
      <text x="${x}" y="${up ? y2 - 24 : y2 + 34}" text-anchor="middle" font-size="11" fill="currentColor">${esc(z.name)} · ${z.distance} m</text></g>`;
  });
  put('map', sv + '</svg>');
}

/* ------------------------------------------------------------ navigation */
// Approximate start points ~1-2 km out on each main road. Routing engines snap them to the nearest road.
// Used for Demo drive and whenever the device is not near Nagpur or location is blocked. Replace with surveyed points.
const DEMO_START = {Sitabuldi: {lat: 21.1535, lng: 79.0935}, Dharampeth: {lat: 21.1440, lng: 79.0560}, Sadar: {lat: 21.1730, lng: 79.0900}};
const NV = {seq: 0, open: false, prov: null, nav: null, route: null, z: null, origin: null, on: false, sim: null, watch: null, wake: null,
            follow: true, lastRe: 0, rerouting: false, firstFix: true, voice: true, failed: false};
try { NV.voice = localStorage.getItem('voice') !== '0'; } catch (e) {}

function say(t) {
  if (!NV.voice || !('speechSynthesis' in window)) return;
  try { speechSynthesis.cancel(); const u = new SpeechSynthesisUtterance(t); u.lang = 'en-IN'; speechSynthesis.speak(u); } catch (e) {}
}
function hud(kind, o = {}) {
  const el = $('navhud'); if (!el) return;
  let h = '';
  if (kind === 'load') h = `<div class="hud load"><span><span class="spin"></span>${esc(o.msg)}</span></div>`;
  else if (kind === 'error') h = `<div class="hud err"><div><div class="hud-main">${esc(o.msg)}</div></div></div>`;
  else if (kind === 'idle') h = `<div class="hud idle"><div class="hud-ico">P</div><div><div class="hud-main">${esc(NC.fmtDur(NV.route.dur))} · ${esc(NC.fmtDist(NV.route.total))}</div>
    <div class="hud-sub">${esc(o.note)}</div></div></div>`;
  else if (kind === 'nav') {
    const eta = new Date(Date.now() + o.eta * 1000).toLocaleTimeString('en-IN', {hour: '2-digit', minute: '2-digit'});
    h = `<div class="hud"><div class="hud-ico" aria-hidden="true">${NC.ICON[o.upcoming.icon] || '↑'}</div><div><div class="hud-dist">${o.toTurn > 400 ? 'Continue ' : 'In '}${esc(NC.fmtDist(o.toTurn))}</div>
    <div class="hud-main">${esc(o.upcoming.text)}</div></div></div>
    <div class="hud-foot">${esc(NC.fmtDist(o.remaining))} left · ${esc(NC.fmtDur(o.eta))} · arrive ${eta}</div>`;
  } else if (kind === 'arrived') h = `<div class="hud done"><div class="hud-ico">✔</div><div><div class="hud-main">You have arrived at ${esc(NV.z.name)}</div>
    <div class="hud-sub">Park inside the marked bays, then register it.</div></div></div>
    ${S.me.parked ? '' : `<div class="btns" style="padding:10px 14px 0;margin:0"><button class="btn ok" data-act="in" data-lane="${NV.z.id}">I have parked here</button></div>`}`;
  if (el._h !== h) { el._h = h; el.innerHTML = h; }
}
function setButtons() {
  const go = $('navgo'), demo = $('navdemo'), rec = $('navrec'), v = $('navvoice'), loc = $('navloc');
  if (loc) loc.disabled = NV.on;
  if (NV.failed && go) { go.textContent = 'Retry'; go.dataset.act = 'route'; go.disabled = false; if (demo) demo.disabled = true; return; }
  if (go) { go.textContent = NV.on && !NV.sim ? 'Stop navigation' : 'Start navigation'; go.dataset.act = NV.on && !NV.sim ? 'navstop' : 'navstart'; go.disabled = !NV.route || NV.sim; }
  if (demo) { demo.textContent = NV.sim ? 'Stop demo' : 'Demo drive'; demo.dataset.act = NV.sim ? 'navstop' : 'navdemo'; demo.disabled = !NV.route || (NV.on && !NV.sim); }
  if (rec) rec.hidden = !(NV.on && !NV.follow);
  if (v) v.textContent = NV.voice ? '🔊 Voice on' : '🔇 Voice off';
}
// Ask the browser for the current position. Resolves {pt, acc} or {error} so callers can explain exactly what went wrong.
function locate() {
  return new Promise(res => {
    if (!window.isSecureContext) return res({error: 'insecure'});
    if (!navigator.geolocation) return res({error: 'unsupported'});
    navigator.geolocation.getCurrentPosition(
      p => res({pt: {lat: p.coords.latitude, lng: p.coords.longitude}, acc: p.coords.accuracy}),
      e => res({error: e.code === 1 ? 'denied' : 'timeout'}), {enableHighAccuracy: true, timeout: 10000, maximumAge: 15000});
  });
}
const LOC_WHY = {
  insecure: 'Location needs https:// or localhost (this address is not secure)',
  unsupported: 'This device does not support location',
  denied: 'Location permission is blocked. Allow it in the browser address bar',
  timeout: 'Could not get a GPS fix in time'};
async function getOrigin(z) {
  const dest = {lat: z.lat, lng: z.lng};
  const demo = why => ({pt: DEMO_START[z.area] || {lat: z.lat + .008, lng: z.lng}, live: false, label: why + '. Using a demo start point on the ' + z.area + ' main road'});
  const r = await locate();
  if (!r.pt) return demo(LOC_WHY[r.error]);
  S.pos = r.pt;
  if (NC.hav(r.pt, dest) > 30000) return demo('You are outside Nagpur');
  return {pt: r.pt, acc: r.acc, live: true, label: 'your location'};
}
const idleNote = o => o.live
  ? `Route from your current location (accuracy ±${Math.round(o.acc)} m). Press Start navigation to begin turn-by-turn guidance.`
  : `${o.label}. Press Demo drive to see navigation, or tap Use my location to retry.`;
async function useMyLocation() {
  if (!NV.open || NV.on || !NV.prov) return;
  const my = NV.seq; hud('load', {msg: 'Getting your location…'});
  const o = await getOrigin(NV.z); if (my !== NV.seq) return;
  NV.origin = o; NV.prov.setMe(o.pt);
  try { if (!await planRoute(o.pt, true, my)) return; setButtons(); hud('idle', {note: idleNote(o)}); }
  catch (e) { hud('error', {msg: e.message || 'Could not plan the route.'}); }
  if (o.live) renderDriver();
}
async function loadProvider(my) {
  const wantGoogle = B.nav === 'google' && B.mapsKey;
  let prov = wantGoogle ? NC.providers.google(B.mapsKey) : NC.providers.osm(), note = '';
  try { await prov.load(); }
  catch (e) {
    if (!wantGoogle) throw e;
    note = 'Google Maps unavailable (' + e.message + ') Using OpenStreetMap instead.';
    prov = NC.providers.osm(); await prov.load();
    const old = $('navmap'); if (old) { const n = old.cloneNode(false); old.replaceWith(n); }   // drop any half-initialised Google map
  }
  return {prov, note};
}
async function planRoute(from, fit, my) {
  const norm = await NV.prov.route(from, {lat: NV.z.lat, lng: NV.z.lng}, fit);
  if (my !== NV.seq) return false;
  NV.route = NC.buildRoute(norm);
  NV.nav = new NC.Navigator(NV.route, {lat: NV.z.lat, lng: NV.z.lng});
  return true;
}
async function showRoute() {
  const z = zid(S.sel); if (!z) return;
  closeRoute();
  const my = ++NV.seq; NV.z = z; NV.open = true; NV.failed = false;
  $('route').innerHTML = `<div class="card nav"><div class="head row"><h3>Navigate to ${esc(z.area)} ${esc(z.name)}</h3><button class="btn alt" data-act="routeoff">Close</button></div>
    <div id="navhud"></div><div id="navwarn"></div><div id="navmap" class="navmap"></div>
    <div class="btns"><button class="btn" id="navgo" data-act="navstart" disabled>Start navigation</button>
    <button class="btn alt" id="navdemo" data-act="navdemo" disabled>Demo drive</button>
    <button class="btn alt" id="navloc" data-act="navloc">📍 Use my location</button>
    <button class="btn alt" id="navrec" data-act="navrecenter" hidden>Recenter</button>
    <button class="btn alt" id="navvoice" data-act="navvoice"></button></div>
    <p class="mut" id="navcredit" style="padding:0 14px 12px;margin:0"></p></div>`;
  setButtons(); hud('load', {msg: 'Preparing your route…'});
  $('route').scrollIntoView({behavior: 'smooth', block: 'nearest'});
  try {
    let {prov, note} = await loadProvider(my); if (my !== NV.seq) { prov.destroy(); return; }
    const o = await getOrigin(z); if (my !== NV.seq) return;
    NV.origin = o;
    const dest = {lat: z.lat, lng: z.lng};
    const start = async p => {            // init the map and plan the first route with provider p
      NV.prov = p; p.init($('navmap'), o.pt, dest);
      p.onPan(() => { NV.follow = false; setButtons(); });
      return planRoute(o.pt, true, my);
    };
    let ok;
    try { ok = await start(prov); }
    catch (e) {
      if (prov.name !== 'Google Maps') throw e;
      // Google refused (REQUEST_DENIED: key, billing or API not enabled). Do not dead-end: switch to the free engine.
      note = 'Google Maps refused the route (' + e.message.replace(/^Google could not find a route \((.*)\)\.$/, '$1') + '). Using OpenStreetMap instead. Check your key, billing and enabled APIs.';
      try { prov.destroy(); } catch (x) {}
      const old = $('navmap'); if (old) old.replaceWith(old.cloneNode(false));
      prov = NC.providers.osm(); await prov.load(); if (my !== NV.seq) return;
      ok = await start(prov);
    }
    if (!ok) return;
    $('navcredit').textContent = (note ? note + ' ' : '') + 'Map: ' + prov.name + (prov.name === 'OpenStreetMap' ? ' · routing by OSRM demo server (prototype use only)' : '') + '.';
    setButtons();
    hud('idle', {note: idleNote(o)});
  } catch (e) { if (my === NV.seq) { NV.failed = true; hud('error', {msg: e.message || 'Could not prepare the route.'}); setButtons(); } }
}

function startNav() {
  if (!NV.route) return;
  if (!navigator.geolocation) { toast('GPS is not available on this device. Try Demo drive.'); return; }
  stopNav(true);
  NV.on = true; NV.sim = null; NV.follow = true; NV.firstFix = true;
  NV.nav = new NC.Navigator(NV.route, {lat: NV.z.lat, lng: NV.z.lng});
  NV.nav.begin().forEach(e => say(e.text));
  setButtons(); hud('load', {msg: 'Waiting for GPS signal…'});
  try { if ('wakeLock' in navigator) navigator.wakeLock.request('screen').then(w => NV.wake = w).catch(() => {}); } catch (e) {}
  NV.watch = navigator.geolocation.watchPosition(p => handleFix({lat: p.coords.latitude, lng: p.coords.longitude}, p.coords.accuracy, false),
    err => { stopNav(); hud('error', {msg: err.code === 1 ? 'Location permission is blocked. Allow location for this site, or use Demo drive.' : 'GPS signal lost. Check that location is on and try again.'}); setButtons(); },
    {enableHighAccuracy: true, maximumAge: 1000, timeout: 20000});
}
function demoDrive() {
  if (!NV.route) return;
  stopNav(true);
  NV.on = true; NV.follow = true; NV.firstFix = false;
  NV.nav = new NC.Navigator(NV.route, {lat: NV.z.lat, lng: NV.z.lng});
  NV.nav.begin().forEach(e => say(e.text));
  let m = 0; const route = NV.route;
  NV.sim = setInterval(() => { m = Math.min(route.total, m + 3.5); handleFix(NC.pointAt(route, m), 5, true); }, 250);   // about 50 km/h
  setButtons();
}
function stopNav(quiet) {
  if (NV.watch != null) { try { navigator.geolocation.clearWatch(NV.watch); } catch (e) {} NV.watch = null; }
  if (NV.sim) { clearInterval(NV.sim); NV.sim = null; }
  if (NV.wake) { NV.wake.release().catch(() => {}); NV.wake = null; }
  if ('speechSynthesis' in window) try { speechSynthesis.cancel(); } catch (e) {}
  NV.on = false; NV.rerouting = false; setButtons();
  if (!quiet && NV.route && $('navhud')) hud('idle', {note: 'Navigation stopped. Press Start navigation to resume.'});
}
function handleFix(pt, acc, simulated) {
  if (!NV.on || !NV.prov) return;
  const dest = {lat: NV.z.lat, lng: NV.z.lng};
  if (NV.firstFix && !simulated) {
    NV.firstFix = false;
    if (NC.hav(pt, dest) > 30000) { stopNav(); hud('error', {msg: 'You are far from Nagpur, so live GPS navigation cannot run here. Use Demo drive.'}); return; }
    if (NC.hav(pt, NV.origin.pt) > 150) { reroute(pt); }
  }
  if (acc > 150) { if (!NV.rerouting) hud('load', {msg: 'GPS signal is weak (±' + Math.round(acc) + ' m)…'}); return; }
  NV.prov.setMe(pt); if (NV.follow) NV.prov.follow(pt, 17);
  if (NV.rerouting) return;
  const u = NV.nav.update(pt, acc);
  u.events.forEach(e => say(e.text));
  if (u.arrived) { stopNav(true); hud('arrived'); toast('You have arrived.'); NV.prov.setMe(dest); return; }
  if (u.offRoute && Date.now() - NV.lastRe > 10000) { reroute(pt); return; }
  hud('nav', u);
}
async function reroute(pt) {
  NV.lastRe = Date.now(); NV.rerouting = true; const my = NV.seq;
  hud('load', {msg: 'Finding a new route…'}); say('Re-routing');
  try { if (!await planRoute(pt, false, my)) return; NV.rerouting = false; }
  catch (e) { NV.rerouting = false; toast('Could not re-route: ' + e.message); }
}
function closeRoute() {
  NV.seq++; stopNav(true);
  if (NV.prov) { try { NV.prov.destroy(); } catch (e) {} NV.prov = null; }
  NV.route = null; NV.nav = null; NV.open = false;
  const r = $('route'); if (r) r.innerHTML = '';
}
function syncRoute() {
  if (!NV.open) return;
  if (S.sel !== NV.z.id) return closeRoute();
  // The lane filled up while the driver was on the way: offer the nearest lane that still has space.
  const cur = zid(NV.z.id);
  if (cur && cur.free === 0 && S.me.parked !== cur.id) {
    const alt = inArea().filter(z => z.id !== cur.id && z.free > 0 && !z.stale).sort((a, b) => NC.hav(a, cur) - NC.hav(b, cur))[0];
    put('navwarn', `<div class="navwarn">⚠ ${esc(cur.name)} just filled up. ${alt ? `${esc(alt.name)} has ${alt.free} free (${alt.distance} m from the main road).` : 'No other lane has space right now.'}
      ${alt ? `<br><button class="btn" data-switch="${alt.id}">Navigate to ${esc(alt.name)} instead</button>` : ''}</div>`);
  } else put('navwarn', '');
}

/* ------------------------------------------------------------ staff views */
function loginCard(what) {
  return `<div class="card"><h3>Staff sign-in</h3><p class="mut">The ${what} view is for authorised attendants and NMC staff. Demo PIN: 1234 (set STAFF_PIN in .env).</p>
    <div class="btns"><input class="pin" type="password" inputmode="numeric" placeholder="Staff PIN" aria-label="Staff PIN" autocomplete="off">
    <button class="btn" data-act="login">Sign in</button></div></div>`;
}
function guard(id, what) { if (S.me.staff) return true; put(id, loginCard(what)); return false; }
const logoutBtn = '<div class="btns" style="margin:0 0 12px"><button class="btn alt" data-act="logout">Sign out</button></div>';

function renderAtt() {
  if (!guard('attBody', 'attendant')) return;
  const rows = S.zones.map(z => `<div class="row" style="padding:8px 0;border-bottom:1px solid var(--line);align-items:center">
    <div><b>${esc(z.name)} – ${esc(z.area)}</b> <span class="mut">(${z.id})</span>
    <div class="mut">Updated ${ago(z.updated_at)} by ${esc(z.source)}</div></div>
    <div class="btns" style="margin:0">
    <button class="step" data-zone-d="${z.id}" data-d="-1" aria-label="One vehicle arrived">−</button>
    <b class="${cls(z)}" style="min-width:56px;text-align:center">${z.free} / ${z.capacity}</b>
    <button class="step" data-zone-d="${z.id}" data-d="1" aria-label="One vehicle left">+</button></div></div>`).join('');
  const pend = S.reports.length ? S.reports.map(r => `<div class="row" style="padding:8px 0;align-items:center">
    <span>Driver says: <b>${r.kind === 'in' ? 'parked in' : 'left'}</b> ${esc(r.zone_label)} <span class="mut">${ago(r.created_at)}</span></span>
    <span class="btns" style="margin:0"><button class="btn" data-rev="${r.id}" data-ok="1">Verify</button>
    <button class="btn alt" data-rev="${r.id}" data-ok="0">Reject</button></span></div>`).join('')
    : '<p class="mut">Nothing waiting. Open the Driver tab, scan, and tap “I have parked here” to create a report.</p>';
  put('attBody', logoutBtn + `<div class="card"><h3>Update counts (Method 1: manual)</h3><p class="mut">Tap − when a vehicle arrives and + when one leaves. No sensors needed.</p>${rows}</div>
    <div class="card"><h3>Driver reports waiting for verification (Method 2: driver-assisted)</h3>${pend}</div>`);
}
function renderNmc() {
  if (!guard('nmcBody', 'NMC dashboard')) return;
  const st = S.stats; if (!st) return;
  const k = [['Approved spaces', st.capacity], ['Free right now', st.free], ['Side-lane use', st.utilisation + '%'], ['Vehicles diverted off main road', st.diverted],
             ['Parked via app now', st.parked_now], ['QR scans', st.scans], ['Reports to verify', st.pending], ['Reports verified', st.verified]]
    .map(x => `<div class="kpi"><b>${x[1]}</b><span class="mut">${x[0]}</span></div>`).join('');
  const util = S.zones.map(z => { const u = Math.round(100 * (z.capacity - z.free) / z.capacity);
    return `<div style="margin-bottom:8px"><div class="row"><span>${esc(z.area)} · ${esc(z.name)}</span><span class="mut">${u}% used</span></div>
      <div class="bar"><i style="width:${u}%;background:var(--blue)"></i></div></div>`; }).join('');
  const log = st.events.map(e => `<li>${new Date(e.t).toLocaleTimeString('en-IN', {hour: '2-digit', minute: '2-digit'})}  ${esc(e.m)}</li>`).join('');
  put('nmcBody', `<div class="btns" style="margin:0 0 12px"><a class="btn" href="/qr-sheet">Printable QR boards</a><button class="btn alt" data-act="logout">Sign out</button></div>
    <div class="kpis">${k}</div>
    <div class="grid"><div class="card"><h3>Side-lane utilisation by zone</h3>${util}</div>
    <div class="card"><h3>Activity log</h3><ul class="log">${log}</ul></div></div>` + $('nmcStatic').innerHTML);
}
function render() { renderDriver(); renderAtt(); renderNmc(); syncRoute(); tickLive(); }

/* ---------------------------------------------------------------- events */
let busy = false;   // ignore repeat taps while a request is in flight
async function register(kind, lane) {
  if (busy) return; busy = true;
  try {
    const r = await api(`/api/zones/${lane || S.sel}/report`, 'POST', {type: kind});
    toast(kind === 'in' ? 'Arrival registered. The attendant will verify it.' : 'Departure registered. Thank you.');
    S.me.parked = r.parked; closeRoute(); await load();
  } catch (err) { toast(err.message); await load(); }   // refresh so the buttons match the server's real state
  finally { busy = false; }
}
document.addEventListener('click', async e => {
  const t = e.target.closest('button,a,g[data-zone]'); if (!t || t.tagName === 'A') return;
  const d = t.dataset;
  try {
    if (d.tab) {
      S.tab = d.tab;
      document.querySelectorAll('.tab').forEach(b => b.setAttribute('aria-selected', b === t));
      ['driver', 'att', 'nmc'].forEach(v => $('v-' + v).hidden = v !== d.tab);
      return load();
    }
    if (d.area) { S.area = d.area; S.sel = null; closeRoute(); return render(); }
    if (d.veh) { S.veh = d.veh; return render(); }
    if (d.zone) { S.sel = d.zone; return render(); }
    if (d.switch) { S.sel = d.switch; render(); return showRoute(); }
    if (d.act === 'scan') { S.scanned = true; await api('/api/scan', 'POST', {where: S.area + ' board'}); locate().then(r => { if (r.pt) { S.pos = r.pt; render(); } }); await load(); return $('res').scrollIntoView({behavior: 'smooth'}); }
    if (d.act === 'route') return showRoute();
    if (d.act === 'routeoff') return closeRoute();
    if (d.act === 'navstart') return startNav();
    if (d.act === 'navstop') { stopNav(); return; }
    if (d.act === 'navloc') return useMyLocation();
    if (d.act === 'navdemo') return demoDrive();
    if (d.act === 'navrecenter') { NV.follow = true; setButtons(); return; }
    if (d.act === 'navvoice') { NV.voice = !NV.voice; try { localStorage.setItem('voice', NV.voice ? '1' : '0'); } catch (x) {} if (!NV.voice && 'speechSynthesis' in window) speechSynthesis.cancel(); return setButtons(); }
    if (d.act === 'in' || d.act === 'out') return register(d.act, d.lane);
    if (d.act === 'in-at') { S.sel = B.zone; return register('in', B.zone); }
    if (d.act === 'login') {
      await api('/api/login', 'POST', {pin: t.closest('.card').querySelector('.pin').value}); toast('Signed in.');
      put('attBody', ''); put('nmcBody', ''); return load();
    }
    if (d.act === 'logout') { await api('/api/logout', 'POST'); put('attBody', ''); put('nmcBody', ''); return load(); }
    if (d.zoneD) { await api(`/api/zones/${d.zoneD}/count`, 'POST', {delta: +d.d}); return load(); }
    if (d.rev) { await api(`/api/reports/${d.rev}/review`, 'POST', {ok: d.ok === '1'}); return load(); }
  } catch (err) { toast(err.message); if (err.status === 401 && d.act !== 'login') load(); }
});
document.addEventListener('keydown', e => {
  if (e.key === 'Enter' && e.target.matches && e.target.matches('.pin')) e.target.closest('.card').querySelector('[data-act=login]').click();
  if ((e.key === 'Enter' || e.key === ' ') && e.target.tagName === 'g' && e.target.dataset.zone) { e.preventDefault(); S.sel = e.target.dataset.zone; render(); }
});

load();
setInterval(() => { if (!document.hidden && !(document.activeElement && document.activeElement.matches('input'))) load(); }, 8000);
setInterval(tickLive, 1000);
