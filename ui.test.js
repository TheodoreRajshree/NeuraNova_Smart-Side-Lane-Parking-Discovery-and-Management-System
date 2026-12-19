// Runs the real page in jsdom against a live server. Usage: node tests/ui.test.js http://localhost:5090  (needs: npm i jsdom)
const {JSDOM, VirtualConsole, CookieJar} = require(process.env.JSDOM_PATH || 'jsdom');
const assert = require('assert'); const URL0 = process.argv[2] || 'http://localhost:5000';
const sleep = ms => new Promise(r => setTimeout(r, ms));
(async () => {
  const errors = [], vc = new VirtualConsole();
  vc.on('jsdomError', e => !/Could not load link/.test(e.message) && errors.push('jsdomError: ' + (e.detail || e.message))); vc.on('error', e => errors.push('console.error: ' + e));
  const jar = new CookieJar();
  const dom = await JSDOM.fromURL(URL0 + '/', {runScripts: 'dangerously', resources: 'usable', pretendToBeVisual: true, cookieJar: jar, virtualConsole: vc,
    beforeParse(w) {
      w.scrollTo = () => {}; w.Element.prototype.scrollIntoView = () => {};
      w.fetch = async (u, o = {}) => {                      // fetch with the jsdom cookie jar so sessions work
        const url = new URL(u, URL0).href, ck = jar.getCookieStringSync(url);
        const r = await fetch(url, {...o, headers: {...(o.headers || {}), cookie: ck}});
        (r.headers.getSetCookie ? r.headers.getSetCookie() : []).forEach(c => jar.setCookieSync(c, url));
        return r;
      };
    }});
  const w = dom.window, d = w.document, $ = id => d.getElementById(id);
  const click = el => el.dispatchEvent(new w.MouseEvent('click', {bubbles: true}));
  const until = async (fn, what, ms = 8000) => { const t = Date.now(); while (Date.now() - t < ms) { try { const v = fn(); if (v) return v; } catch (e) {} await sleep(60); } throw new Error('timeout waiting for ' + what); };

  await until(() => w.NavCore && $('stats').textContent.includes('free'), 'initial render');
  assert($('live').textContent.startsWith('Live'), 'live pill');
  console.log('ok initial render:', $('stats').textContent.replace(/\s+/g, ' ').trim().slice(0, 70));

  // fake map provider (real Google/OSM need internet + a browser)
  const calls = []; const o = {lat: 21.1535, lng: 79.0935};
  w.NavCore.providers.osm = () => ({name: 'FakeMap', load: async () => {}, init: (el, s, dd) => calls.push('init'), onPan() {},
    route: async (from, dest) => { calls.push('route'); const steps = [], N = 8, mk = (a, b, k) => Array.from({length: k + 1}, (_, i) => ({lat: a.lat + (b.lat - a.lat) * i / k, lng: a.lng + (b.lng - a.lng) * i / k}));
      const mid = {lat: from.lat, lng: dest.lng};
      return {dur: 90, steps: [{text: 'Head west on Main Road', icon: 'depart', coords: mk(from, mid, 6)}, {text: 'Turn left onto the side lane', icon: 'left', coords: mk(mid, dest, 6)}, {text: 'Arrive at your destination', icon: 'arrive', coords: [dest]}]}; },
    setMe: p => calls.push('me'), follow() {}, destroy() { calls.push('destroy'); }});
  // shrink the route: start the demo origin right next to the lane so the test is quick
  w.eval(`DEMO_START.Sitabuldi = {lat: ${21.1462 + 0.0009}, lng: ${79.0885 + 0.0012}}`);

  click(d.querySelector('[data-act=scan]'));
  await until(() => !$('res').hidden && d.querySelector('.zone'), 'zones list');
  const zones = d.querySelectorAll('.zone'); assert(zones.length === 3, 'three Sitabuldi lanes');
  assert($('zones').textContent.includes('Best pick'), 'best pick shown');
  console.log('ok scan + zone list + best pick');

  click(d.querySelector('[data-veh="4W"]')); await sleep(100);
  assert(d.querySelectorAll('.zone').length === 2, 'car filter hides the two-wheeler-only lane');
  click(d.querySelector('[data-veh="ALL"]')); await sleep(100);
  console.log('ok vehicle filter');

  click(d.querySelector('[data-zone="SIT001"]')); await sleep(100);
  assert($('detail').textContent.includes('Lane A'), 'detail updated');
  click(d.querySelector('[data-act=route]'));
  await until(() => $('navhud') && $('navhud').textContent.includes('Press Demo drive'), 'route ready HUD');
  assert(!$('navdemo').disabled && !$('navgo').disabled, 'buttons enabled after route');
  assert(calls.includes('init') && calls.includes('route'));
  console.log('ok route ready:', $('navhud').textContent.replace(/\s+/g, ' ').trim());

  click($('navdemo'));
  await until(() => $('navhud').textContent.includes('Turn left') || $('navhud').textContent.includes('Arrive'), 'turn instruction in HUD');
  const mid = $('navhud').textContent.replace(/\s+/g, ' ').trim(); console.log('ok navigating HUD:', mid);
  assert(/In \d+ m|Continue/.test(mid), 'distance to next manoeuvre shown');
  await until(() => $('navhud').textContent.includes('You have arrived'), 'arrival', 30000);
  console.log('ok arrival');

  // switching lane during a route closes the old one; reopen and test "lane filled" warning path via staff
  const park = [...d.querySelectorAll('#navhud [data-act=in]')][0]; assert(park, 'arrival offers I have parked here');
  const before = w.eval('S.zones.find(z=>z.id==="SIT001").free');
  click(park);
  await until(() => w.eval('S.me.parked') === 'SIT001', 'parked state'); await until(() => !w.eval('NV.open'), 'route closed after parking');
  const after = w.eval('S.zones.find(z=>z.id==="SIT001").free'); assert.strictEqual(after, before - 1, 'free decreased by 1');
  assert($('detail').textContent.includes('I have left'), 'leave button shown');
  console.log('ok parked: free', before, '->', after);
  click(d.querySelector('[data-act=out]')); await until(() => w.eval('S.me.parked') === null, 'left');
  console.log('ok left');

  // ---- repeat taps send one request; parked elsewhere offers 'I have left' ----
  let posts = 0; const f0 = w.fetch; w.fetch = (u, o = {}) => { if (/\/report$/.test(String(u))) posts++; return f0(u, o); };
  click(d.querySelector('[data-zone="SIT002"]')); await sleep(100);
  const parkBtn = d.querySelector('[data-act=in]'); for (let i = 0; i < 6; i++) click(parkBtn);
  await until(() => w.eval('S.me.parked') === 'SIT002', 'parked after rapid taps'); assert.strictEqual(posts, 1, 'six taps must send exactly one request, sent ' + posts);
  click(d.querySelector('[data-zone="SIT001"]')); await sleep(150);
  assert($('detail').textContent.includes('registered as parked at') && !d.querySelector('#detail [data-act=in]'), 'parked-elsewhere message, no park button');
  click(d.querySelector('#detail [data-act=out]')); await until(() => w.eval('S.me.parked') === null, 'left via other lane button');
  w.fetch = f0; console.log('ok repeat taps -> 1 request; parked elsewhere handled');

  // ---- current location -> lane (mocked GPS) ----
  const z1 = w.eval('zid("SIT001")'); let feeding = null;
  Object.defineProperty(w, 'isSecureContext', {value: true, configurable: true});
  const here = {latitude: z1.lat + 0.004, longitude: z1.lng + 0.003, accuracy: 12};
  Object.defineProperty(w.navigator, 'geolocation', {configurable: true, value: {
    getCurrentPosition: ok => setTimeout(() => ok({coords: here}), 20),
    watchPosition: ok => { let m = 0; feeding = setInterval(() => { m += 12; const r = w.eval('NV.route'); if (!r) return;
        const p = w.NavCore.pointAt(r, m); ok({coords: {latitude: p.lat, longitude: p.lng, accuracy: 8}}); }, 120); return 7; },
    clearWatch: () => { clearInterval(feeding); }}});
  w.NavCore.providers.osm = () => ({name: 'FakeMap', load: async () => {}, init() {}, onPan() {}, setMe() {}, follow() {}, destroy() {},
    route: async (from, dest) => { const mk = (a, b, k) => Array.from({length: k + 1}, (_, i) => ({lat: a.lat + (b.lat - a.lat) * i / k, lng: a.lng + (b.lng - a.lng) * i / k}));
      const mid = {lat: from.lat, lng: dest.lng}; calls.push('from:' + from.lat.toFixed(4));
      return {dur: 120, steps: [{text: 'Head west', icon: 'depart', coords: mk(from, mid, 8)}, {text: 'Turn left onto the lane', icon: 'left', coords: mk(mid, dest, 8)}, {text: 'Arrive', icon: 'arrive', coords: [dest]}]}; }});
  click(d.querySelector('[data-tab=driver]')); await sleep(200);
  click(d.querySelector('[data-zone="SIT001"]')); await sleep(100);
  click(d.querySelector('[data-act=route]'));
  await until(() => $('navhud') && $('navhud').textContent.includes('your current location'), 'live-origin HUD');
  assert(w.eval('NV.origin.live') === true, 'origin is the real position');
  assert(calls.includes('from:' + here.latitude.toFixed(4)), 'route requested from the device position');
  assert($('navloc') && !$('navloc').disabled, 'Use my location button present');
  console.log('ok route starts from current location:', $('navhud').textContent.replace(/\s+/g, ' ').trim().slice(0, 90));
  click($('navgo'));
  await until(() => $('navhud').textContent.includes('You have arrived'), 'arrival via real GPS feed', 30000);
  console.log('ok live GPS navigation to arrival');
  click(d.querySelector('[data-act=routeoff]')); await sleep(100);

  // staff flow
  click(d.querySelector('[data-tab=nmc]')); await until(() => d.querySelector('#nmcBody .pin'), 'login card');
  d.querySelector('#nmcBody .pin').value = '1234'; click(d.querySelector('#nmcBody [data-act=login]'));
  await until(() => $('nmcBody').textContent.includes('diverted'), 'nmc dashboard');
  console.log('ok nmc dashboard');
  click(d.querySelector('[data-act=logout]')); await until(() => d.querySelector('#nmcBody .pin'), 'signed out');
  console.log('ok sign out');

  // error handling: route failure shows message + Retry
  w.NavCore.providers.osm = () => ({name: 'Broken', load: async () => {}, init() {}, onPan() {}, route: async () => { throw new Error('Routing service not reachable.'); }, setMe() {}, follow() {}, destroy() {}});
  click(d.querySelector('[data-tab=driver]')); await sleep(300);
  click(d.querySelector('[data-act=route]')); await until(() => $('navhud').textContent.includes('not reachable'), 'error HUD');
  assert($('navgo').textContent === 'Retry', 'retry button'); console.log('ok error + retry');

  assert.deepStrictEqual(errors, [], 'page errors: ' + errors.join(' | '));
  console.log('ALL UI TESTS PASSED'); w.close(); process.exit(0);
})().catch(e => { console.error('UI TEST FAILED:', e.message); process.exit(1); });
