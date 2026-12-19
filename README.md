# Smart Side-Lane Parking, Nagpur

Drivers scan a QR board on a main road, see **live free spaces in legal side lanes** next to it, get **turn-by-turn navigation inside the page**, and register their parking. Attendants keep counts honest, and NMC sees utilisation and impact.

## Run it
**One click:** double-click `run.bat` (Windows) or run `./run.sh` (Mac/Linux). It creates a virtual environment, installs everything, and starts the app.

**Manually:**
```
python -m venv venv
venv\Scripts\activate          # Mac/Linux: source venv/bin/activate
pip install -r requirements.txt
copy .env.example .env         # Mac/Linux: cp .env.example .env
python app.py
```
Open http://localhost:5000. Staff PIN is `1234` (change `STAFF_PIN` in `.env`).
To test on a phone, set `HOST=0.0.0.0` and open `http://<your-laptop-IP>:5000` on the same Wi-Fi. Location needs HTTPS (or localhost), so for a real phone test use a tunnel (e.g. ngrok) and set `BASE_URL` to it.

## 2-minute demo script
1. **Driver tab:** press *Simulate scanning this board*. The three lanes appear, with a ★ Best pick.
2. Pick a lane, press **Navigate here**, then **Demo drive**. The map follows a simulated car, the banner shows the *next* turn with distance, voice speaks it, and arrival offers **I have parked here**.
3. **Attendant tab** (PIN 1234): the driver's report waits for **Verify / Reject**. Use − and + to change counts. Open the Driver tab in another window and watch it update.
4. **NMC tab:** KPIs, utilisation, activity log, vehicles diverted off the main road, printable QR boards.

## Navigation
- **Free engine (default, no key):** OpenStreetMap map + OSRM routing. Works as soon as the app runs. The OSRM server is a public demo, fine for prototypes but not for production.
- **Google Maps (optional):** put `GOOGLE_MAPS_KEY` in `.env` (enable *Maps JavaScript API* and *Directions API*, turn on billing, restrict the key to your site's address, add `http://localhost:5000/*` for testing). If Google fails to load or refuses the route (`REQUEST_DENIED`: wrong key, billing off, API not enabled, referrer restriction, or a new Google project that cannot use the older Directions API), the app switches to the free engine automatically and says why. To skip Google entirely, leave `GOOGLE_MAPS_KEY` empty.
- **Starts from your current location.** Opening a route asks for location, shows the accuracy, and plans from where you are. **📍 Use my location** re-reads it and re-plans. Pressing *Start navigation* follows live GPS and re-plans automatically if you are more than 150 m from the planned start. Lane cards show "x km from you" once location is allowed. If location is unavailable, the panel says exactly why (not https, permission blocked, no GPS fix, or outside Nagpur) and uses a demo start point.
- Features: route preview, ETA, **next-turn** banner with distance, voice (toggle), re-routing when off course, arrival detection, "lane just filled, go to X instead" prompt, **Demo drive** for presenting on a laptop. If the device is outside Nagpur or location is blocked, it uses a demo start point on the main road.

## How data stays trustworthy
- Attendants set the truth (Method 1). Driver arrival/departure reports are provisional until verified (Method 2).
- Rejecting a report undoes it exactly once and frees the driver (no double counting).
- A driver who forgets *I have left* is released after `STAY_HOURS` (default 4 h).
- Counts older than `STALE_MIN` (default 30 min) are labelled *Unverified*.
- Staff PIN has brute-force protection (5 tries per 5 minutes).

## Tests (all pass)
```
python tests/test_backend.py          # 8 backend tests: sessions, undo logic, expiry, auth, bounds
node tests/nav.test.js                # navigation core: next turn, noise, detour, doubling-back
node tests/ui.test.js http://localhost:5000   # full page flow in jsdom (npm i jsdom first)
node tests/fallback.test.js <url>     # Google refuses a route -> falls back to OpenStreetMap (server needs GOOGLE_MAPS_KEY=dummy)
```
**Not covered by tests:** live Google Maps and the OSRM/OpenStreetMap servers (they need the internet and a real browser), and real GPS on a moving device. Please try one real route on your own machine before presenting.

## Bugs fixed in this version
- Sign-in on the NMC tab read the PIN box of the Attendant tab, so the PIN was never accepted there.
- A rejected driver report left the driver stuck as "parked" and allowed double counting.
- Forgotten check-outs blocked bays forever.
- Navigation showed the turn already made instead of the next one; off-route detection false-alarmed on long straight roads.
- Repeat taps on "I have parked here" sent a request each time, and a driver already parked in one lane was still offered "I have parked here" in another (the server rightly answered 409). Now one tap = one request, and the other lane shows "I have left <lane>" instead.
- The page re-rendered everything every 8 s (flicker, lost focus); now it only updates what changed.

## Known limitations
- Lane names, capacities, fees and **all coordinates are illustrative**. Replace `SEED` in `app.py` with NMC-approved lanes and GPS points taken at each lane entrance, and update `DEMO_START` in `static/app.js`.
- Availability is one count per lane (not split by two-wheeler/car).
- Nothing stops kerb parking by itself; this makes the alternative easy and gives enforcement data.
- For production: HTTPS, a strong `SECRET_KEY`, MySQL/PostgreSQL, and a paid or self-hosted routing service.

## Layout
`app.py` (API, models) · `static/nav.js` (navigation engine) · `static/app.js` (UI) · `static/style.css` · `templates/` · `tests/`
