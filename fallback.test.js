// Google refuses the route (REQUEST_DENIED) -> app must fall back to OpenStreetMap by itself.
// Start the server with GOOGLE_MAPS_KEY=dummy, then: node tests/fallback.test.js http://localhost:5095
const {JSDOM, VirtualConsole, CookieJar} = require(process.env.JSDOM_PATH || 'jsdom'); const assert = require('assert');
const U = process.argv[2], sleep = ms => new Promise(r => setTimeout(r, ms));
(async () => {
  const errs = [], vc = new VirtualConsole(); vc.on('jsdomError', e => !/Could not load link/.test(e.message) && errs.push(e.message));
  const jar = new CookieJar();
  const dom = await JSDOM.fromURL(U + '/', {runScripts: 'dangerously', resources: 'usable', pretendToBeVisual: true, cookieJar: jar, virtualConsole: vc,
    beforeParse(w) { w.scrollTo = () => {}; w.Element.prototype.scrollIntoView = () => {};
      w.fetch = async (u, o = {}) => fetch(new URL(u, U).href, {...o, headers: {...(o.headers || {}), cookie: jar.getCookieStringSync(U)}}); }});
  const w = dom.window, d = w.document, $ = id => d.getElementById(id), click = el => el.dispatchEvent(new w.MouseEvent('click', {bubbles: true}));
  const until = async (f, what, ms = 8000) => { const t = Date.now(); while (Date.now() - t < ms) { try { const v = f(); if (v) return v; } catch (e) {} await sleep(60); } throw new Error('timeout: ' + what); };
  await until(() => w.NavCore && w.BOOT, 'boot'); assert.strictEqual(w.BOOT.nav, 'google'); assert(w.BOOT.mapsKey);
  const log = [];
  w.NavCore.providers.google = () => ({name: 'Google Maps', load: async () => {}, init() { log.push('g-init'); }, onPan() {}, setMe() {}, follow() {}, destroy() { log.push('g-destroy'); },
    route: async () => { throw new Error('Google could not find a route (REQUEST_DENIED).'); }});
  w.NavCore.providers.osm = () => ({name: 'OpenStreetMap', load: async () => { log.push('osm-load'); }, init() { log.push('osm-init'); }, onPan() {}, setMe() {}, follow() {}, destroy() {},
    route: async (f, t) => ({dur: 60, steps: [{text: 'Head north', icon: 'depart', coords: [f, t]}, {text: 'Arrive at your destination', icon: 'arrive', coords: [t]}]})});
  await until(() => $('stats').textContent.includes('free'), 'render');
  click(d.querySelector('[data-act=scan]')); await until(() => d.querySelector('.zone'), 'zones');
  click(d.querySelector('[data-act=route]'));
  await until(() => $('navhud') && $('navhud').textContent.includes('Press Demo drive'), 'route ready after fallback');
  assert.deepStrictEqual(log.filter(x => x !== 'g-destroy' || true).slice(0, 4), ['g-init', 'g-destroy', 'osm-load', 'osm-init']);
  assert($('navcredit').textContent.includes('REQUEST_DENIED') && $('navcredit').textContent.includes('OpenStreetMap'), $('navcredit').textContent);
  assert(!$('navdemo').disabled && !$('navgo').disabled, 'buttons usable after fallback');
  console.log('ok fallback:', $('navcredit').textContent.slice(0, 110) + '...');
  assert.deepStrictEqual(errs, []); console.log('FALLBACK TEST PASSED'); process.exit(0);
})().catch(e => { console.error('FAILED:', e.message); process.exit(1); });
