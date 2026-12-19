const assert = require('assert');
const N = require('../static/nav.js');
const M = 1 / 111320;                           // degrees of latitude per metre
const O = {lat: 21.15, lng: 79.08}, mx = 1 / (111320 * Math.cos(O.lat * Math.PI / 180));
const P = (e, n) => ({lat: O.lat + n * M, lng: O.lng + e * mx});     // metres east / north of origin
const seg = (a, b, k = 10) => Array.from({length: k + 1}, (_, i) => P(a[0] + (b[0] - a[0]) * i / k, a[1] + (b[1] - a[1]) * i / k));

// route: north 400 m, turn right, east 300 m, turn left, north 200 m, arrive
const norm = {dur: 240, steps: [
  {text: 'Head north on Main Road', icon: 'depart', coords: seg([0, 0], [0, 400], 40)},
  {text: 'Turn right onto Lane 7', icon: 'right', coords: seg([0, 400], [300, 400], 30)},
  {text: 'Turn left onto Side Lane A', icon: 'left', coords: seg([300, 400], [300, 600], 20)},
  {text: 'Arrive at your destination', icon: 'arrive', coords: [P(300, 600)]}]};
const route = N.buildRoute(norm), dest = P(300, 600);
assert(Math.abs(route.total - 900) < 3, 'route length ~900 m, got ' + route.total);

// 1. drive it: upcoming instruction must be the NEXT manoeuvre, not the one already done
const nav = new N.Navigator(route, dest); const said = []; let first = null, atStep1 = null, arrived = false;
nav.begin().forEach(e => said.push(e.text));
for (let m = 0; m <= 900; m += 5) {
  const u = nav.update(P(...[[0, m], [Math.min(m - 400, 300), 400], [300, 400 + m - 700]][m <= 400 ? 0 : m <= 700 ? 1 : 2].map((v, i) => i === 0 ? v : v)), 8);
  u.events.forEach(e => said.push(e.text));
  if (m === 10) first = u; if (m === 450) atStep1 = u; if (u.arrived) { arrived = true; break; }
  assert(!u.offRoute, 'false off-route at ' + m);
}
assert.strictEqual(first.upcoming.text, 'Turn right onto Lane 7', 'at start, next manoeuvre is the right turn');
assert(Math.abs(first.toTurn - 390) < 8, 'distance to first turn ~390, got ' + first.toTurn);
assert.strictEqual(atStep1.upcoming.text, 'Turn left onto Side Lane A', 'after first turn, next is the left turn');
assert(arrived, 'must arrive');
assert.strictEqual(said.filter(t => t === 'Turn right onto Lane 7').length, 1, 'turn announced once at 60 m');
assert(said.some(t => t.startsWith('In ') && t.includes('turn right')), 'far announcement made');
assert(said.includes('You have arrived'));
console.log('ok drive: upcoming turn correct, announcements once, arrival');

// 2. GPS noise +-10 m on a straight 400 m must not flag off route
const nav2 = new N.Navigator(route, dest); let bad = 0; let seed = 5;
const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5;
for (let m = 0; m <= 380; m += 4) if (nav2.update(P(rnd() * 20, m), 12).offRoute) bad++;
assert.strictEqual(bad, 0, 'noise caused false off-route'); console.log('ok noise');

// 3. real detour: 120 m east of the route for 3+ fixes => off route
const nav3 = new N.Navigator(route, dest); let flagged = false;
for (let i = 0; i < 4; i++) flagged = nav3.update(P(120, 200), 8).offRoute;
assert(flagged, 'detour not detected'); console.log('ok detour');

// 4. sparse long straight (2 points, 1 km): point-distance would false-alarm, segment distance must not
const sparse = N.buildRoute({dur: 60, steps: [{text: 'Head north', icon: 'depart', coords: [P(0, 0), P(0, 1000)]}, {text: 'Arrive', icon: 'arrive', coords: [P(0, 1000)]}]});
const n4 = new N.Navigator(sparse, P(0, 1000));
for (let i = 0; i < 4; i++) assert(!n4.update(P(3, 500), 8).offRoute, 'sparse route false off-route'); console.log('ok sparse segment');

// 5. route that doubles back near itself: must not snap to the return leg
const loop = N.buildRoute({dur: 100, steps: [{text: 'Head north', icon: 'depart', coords: seg([0, 0], [0, 300], 30)},
  {text: 'U-turn', icon: 'uturn', coords: seg([0, 300], [20, 300], 2).concat(seg([20, 300], [20, 0], 30))}, {text: 'Arrive', icon: 'arrive', coords: [P(20, 0)]}]});
const n5 = new N.Navigator(loop, P(20, 0)); let u5;
for (let m = 0; m <= 200; m += 5) u5 = n5.update(P(0, m), 6);
assert(u5.remaining > 300, 'snapped to return leg; remaining ' + u5.remaining); console.log('ok doubling-back');

// 6. text builders
assert.strictEqual(N.iconFromGoogle('turn-sharp-left'), 'sharp-left');
assert.strictEqual(N.iconFromGoogle('roundabout-right'), 'roundabout');
assert.strictEqual(N.osrmStep({maneuver: {type: 'turn', modifier: 'left'}, name: 'Wardha Road'}).text, 'Turn left onto Wardha Road');
assert.strictEqual(N.osrmStep({maneuver: {type: 'depart', bearing_after: 92}, name: 'Palm Road'}).text, 'Head east on Palm Road');
assert.strictEqual(N.osrmStep({maneuver: {type: 'roundabout', exit: 2}}).text, 'Enter the roundabout and take exit 2');
assert.strictEqual(N.osrmStep({maneuver: {type: 'arrive'}}).icon, 'arrive');
assert.strictEqual(N.osrmStep({maneuver: {type: 'turn', modifier: 'uturn'}}).text, 'Make a U-turn');
console.log('ok text builders');

// 7. pointAt / demo drive stays on route
const mid = N.pointAt(route, 450); assert(N.snap(mid, route.path, route.cum).d < 1);
console.log('ALL NAV TESTS PASSED');
