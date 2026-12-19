"""Nagpur Smart Side-Lane Parking: Flask backend.

QR code -> unique URL (/zone/SIT001) -> this server looks the zone up in the
database and serves live availability. Availability is updated by
Method 1 (attendant) and Method 2 (driver reports, verified by attendant).
"""
import io
import os
import time
import uuid
from collections import defaultdict, deque
from datetime import datetime, timedelta, timezone
from functools import wraps

import qrcode
from flask import (Flask, abort, jsonify, redirect, render_template, request,
                   send_file, session)
from flask_sqlalchemy import SQLAlchemy

try:  # optional .env support
    from dotenv import load_dotenv
    load_dotenv()
except ImportError:
    pass

app = Flask(__name__)
app.config.update(
    SQLALCHEMY_DATABASE_URI=os.getenv("DATABASE_URL", "sqlite:///parking.db"),
    SQLALCHEMY_TRACK_MODIFICATIONS=False,
    SECRET_KEY=os.getenv("SECRET_KEY", "dev-only-change-me"),
    SESSION_COOKIE_HTTPONLY=True,
    SESSION_COOKIE_SAMESITE="Lax",
    PERMANENT_SESSION_LIFETIME=timedelta(hours=12),
)
MAPS_KEY = os.getenv("GOOGLE_MAPS_KEY") or os.getenv("GOOGLE_MAPS_EMBED_KEY", "")
NAV_PROVIDER = "google" if (MAPS_KEY and os.getenv("NAV_PROVIDER", "").lower() != "osm") else "osm"
print(f"Navigation provider: {NAV_PROVIDER}" + ("" if MAPS_KEY else " (no GOOGLE_MAPS_KEY set: using the free OpenStreetMap engine)"))
if app.config["SECRET_KEY"] == "dev-only-change-me":
    print("NOTE: using the default SECRET_KEY. Set SECRET_KEY in .env before any real deployment.")
STAY_HOURS = float(os.getenv("STAY_HOURS", "4"))          # driver-reported stays auto-expire
STALE_MIN = int(os.getenv("STALE_MIN", "30"))             # data older than this is shown as unverified
BASE_URL = os.getenv("BASE_URL", "http://localhost:5000").rstrip("/")
STAFF_PIN = os.getenv("STAFF_PIN", "1234")
db = SQLAlchemy(app)

AREAS = {"SIT": "Sitabuldi", "DHA": "Dharampeth", "SAD": "Sadar"}


def utcnow():
    return datetime.now(timezone.utc).replace(tzinfo=None)


# ---------------------------------------------------------------- models
class Zone(db.Model):
    id = db.Column(db.String(12), primary_key=True)          # e.g. SIT001
    area = db.Column(db.String(40), nullable=False, index=True)
    name = db.Column(db.String(40), nullable=False)
    capacity = db.Column(db.Integer, nullable=False)
    free = db.Column(db.Integer, nullable=False)
    distance = db.Column(db.Integer, default=0)               # metres from main road
    fee2w = db.Column(db.Integer, default=0)
    fee4w = db.Column(db.Integer, default=0)
    allows2w = db.Column(db.Boolean, default=True)
    allows4w = db.Column(db.Boolean, default=True)
    hours = db.Column(db.String(40), default="8 AM to 9 PM")
    lat = db.Column(db.Float)
    lng = db.Column(db.Float)
    approved = db.Column(db.Boolean, default=True)            # NMC-approved only
    source = db.Column(db.String(40), default="Attendant")
    updated_at = db.Column(db.DateTime, default=utcnow)

    def to_dict(self):
        v = (["2W"] if self.allows2w else []) + (["4W"] if self.allows4w else [])
        age = int((utcnow() - self.updated_at).total_seconds() // 60)
        return dict(id=self.id, area=self.area, name=self.name,
                    capacity=self.capacity, free=self.free, distance=self.distance,
                    fee2w=self.fee2w, fee4w=self.fee4w, vehicles=v, hours=self.hours,
                    lat=self.lat, lng=self.lng, source=self.source,
                    updated_at=self.updated_at.isoformat() + "Z",
                    age_min=age, stale=age > STALE_MIN)


class Report(db.Model):
    id = db.Column(db.Integer, primary_key=True)
    zone_id = db.Column(db.String(12), db.ForeignKey("zone.id"), nullable=False)
    kind = db.Column(db.String(3), nullable=False)            # in | out
    status = db.Column(db.String(10), default="pending")      # pending|verified|rejected
    created_at = db.Column(db.DateTime, default=utcnow)
    zone = db.relationship("Zone")


class Stay(db.Model):
    """One driver's parking session. Lets us undo / expire a driver-reported change safely."""
    id = db.Column(db.Integer, primary_key=True)
    sid = db.Column(db.String(36), index=True, nullable=False)   # anonymous browser session id
    zone_id = db.Column(db.String(12), db.ForeignKey("zone.id"), nullable=False)
    status = db.Column(db.String(10), default="active")          # active|left|rejected|expired
    in_report_id = db.Column(db.Integer)
    out_report_id = db.Column(db.Integer)
    created_at = db.Column(db.DateTime, default=utcnow)


class Event(db.Model):
    id = db.Column(db.Integer, primary_key=True)
    kind = db.Column(db.String(10), default="info")           # info | scan
    message = db.Column(db.String(200), nullable=False)
    created_at = db.Column(db.DateTime, default=utcnow)


SEED = [  # id, area, name, cap, free, dist, fee2w, fee4w, 2w, 4w, hours, lat, lng, mins_ago, source
    ("SIT001", "Sitabuldi", "Lane A", 8, 5, 150, 10, 20, 1, 1, "8 AM to 9 PM", 21.1462, 79.0885, 2, "Attendant"),
    ("SIT002", "Sitabuldi", "Lane B", 6, 4, 250, 10, 20, 1, 1, "8 AM to 9 PM", 21.1451, 79.0890, 5, "Attendant"),
    ("SIT003", "Sitabuldi", "Lane C", 5, 3, 350, 10, 0, 1, 0, "9 AM to 8 PM", 21.1447, 79.0878, 9, "Driver report"),
    ("DHA001", "Dharampeth", "Lane A", 10, 6, 120, 10, 20, 1, 1, "8 AM to 9 PM", 21.1370, 79.0650, 3, "Attendant"),
    ("DHA002", "Dharampeth", "Lane B", 6, 1, 220, 10, 20, 1, 1, "8 AM to 9 PM", 21.1362, 79.0657, 1, "Attendant"),
    ("DHA003", "Dharampeth", "Lane C", 7, 4, 400, 5, 15, 1, 1, "8 AM to 8 PM", 21.1359, 79.0641, 12, "Attendant"),
    ("SAD001", "Sadar", "Lane A", 9, 7, 180, 10, 20, 1, 1, "8 AM to 9 PM", 21.1655, 79.0825, 4, "Attendant"),
    ("SAD002", "Sadar", "Lane B", 5, 0, 300, 10, 0, 1, 0, "9 AM to 8 PM", 21.1646, 79.0831, 2, "Driver report"),
    ("SAD003", "Sadar", "Lane C", 6, 3, 450, 10, 20, 1, 1, "8 AM to 9 PM", 21.1642, 79.0812, 7, "Attendant"),
]
# NOTE: names, counts, fees and coordinates are illustrative placeholders.
# Replace with NMC-approved lanes before any real pilot.


def seed():
    for s in SEED:
        db.session.add(Zone(id=s[0], area=s[1], name=s[2], capacity=s[3], free=s[4],
                            distance=s[5], fee2w=s[6], fee4w=s[7], allows2w=bool(s[8]),
                            allows4w=bool(s[9]), hours=s[10], lat=s[11], lng=s[12],
                            updated_at=utcnow() - timedelta(minutes=s[13]), source=s[14]))
    db.session.add(Event(message="System started with illustrative data"))
    db.session.commit()


with app.app_context():
    db.create_all()
    if not Zone.query.first():
        seed()


@app.cli.command("reset-db")
def reset_db():
    """Drop all tables and re-seed demo data."""
    db.drop_all()
    db.create_all()
    seed()
    print("Database reset.")


# --------------------------------------------------------------- helpers
def err(msg, code=400):
    return jsonify(error=msg), code


def staff_required(fn):
    @wraps(fn)
    def wrap(*a, **kw):
        if not session.get("staff"):
            return err("Staff PIN required.", 401)
        return fn(*a, **kw)
    return wrap


def sid():
    if "sid" not in session:
        session["sid"] = str(uuid.uuid4())
    return session["sid"]


def active_stay(sid_):
    return Stay.query.filter_by(sid=sid_, status="active").order_by(Stay.id.desc()).first()


def expire_stays():
    """Self-healing: a driver who forgets 'I have left' must not block a bay forever."""
    cutoff = utcnow() - timedelta(hours=STAY_HOURS)
    old = Stay.query.filter(Stay.status == "active", Stay.created_at < cutoff).all()
    for st in old:
        if shift_free(st.zone_id, +1):
            z = db.session.get(Zone, st.zone_id)
            log(f"{label(z)}: driver stay expired after {STAY_HOURS:g} h, space released")
        st.status = "expired"
    if old:
        db.session.commit()


_attempts = defaultdict(deque)


def too_many_attempts(ip, limit=5, window=300):
    q, now = _attempts[ip], time.time()
    while q and now - q[0] > window:
        q.popleft()
    if len(q) >= limit:
        return True
    q.append(now)
    return False


def log(msg, kind="info"):
    db.session.add(Event(message=msg, kind=kind))


def label(z):
    return f"{z.area} {z.name}"


def shift_free(zid, delta):
    """Atomic +/-1 on free count that never leaves 0..capacity."""
    cond = Zone.free > 0 if delta < 0 else Zone.free < Zone.capacity
    return Zone.query.filter(Zone.id == zid, cond).update(
        {Zone.free: Zone.free + delta}, synchronize_session=False)


# ----------------------------------------------------------------- pages
def page(area=None, zone=None, scanned=False):
    boot = dict(area=area or "Sitabuldi", zone=zone, scanned=scanned, base=BASE_URL,
                nav=NAV_PROVIDER, mapsKey=MAPS_KEY if NAV_PROVIDER == "google" else "")
    return render_template("index.html", boot=boot)


@app.get("/")
def index():
    return page()


@app.get("/area/<code>")
def area_page(code):
    if code.upper() not in AREAS:
        abort(404)
    return page(area=AREAS[code.upper()], scanned=True)


@app.get("/zone/<zid>")
def zone_page(zid):
    z = db.session.get(Zone, zid.upper())
    if not z or not z.approved:
        abort(404)
    return page(area=z.area, zone=z.id, scanned=True)


@app.get("/qr/<kind>/<code>.png")
def qr_png(kind, code):
    if kind == "zone" and db.session.get(Zone, code.upper()):
        data = f"{BASE_URL}/zone/{code.upper()}"
    elif kind == "area" and code.upper() in AREAS:
        data = f"{BASE_URL}/area/{code.upper()}"
    else:
        abort(404)
    img = qrcode.make(data, box_size=8, border=1,
                      error_correction=qrcode.constants.ERROR_CORRECT_M)
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    buf.seek(0)
    return send_file(buf, mimetype="image/png", max_age=86400)


@app.get("/qr-sheet")
def qr_sheet():
    if not session.get("staff"):
        return redirect("/")
    zones = Zone.query.filter_by(approved=True).order_by(Zone.id).all()
    return render_template("qr_sheet.html", zones=zones, base=BASE_URL)


# ------------------------------------------------------------------ API
@app.get("/api/zones")
def api_zones():
    expire_stays()
    q = Zone.query.filter_by(approved=True)
    if request.args.get("area"):
        q = q.filter_by(area=request.args["area"])
    return jsonify([z.to_dict() for z in q.order_by(Zone.distance).all()])


@app.get("/api/me")
def api_me():
    st = active_stay(session["sid"]) if "sid" in session else None
    return jsonify(staff=bool(session.get("staff")), parked=st.zone_id if st else None)


@app.post("/api/login")
def api_login():
    if too_many_attempts(request.remote_addr or "?"):
        return err("Too many attempts. Wait a few minutes and try again.", 429)
    pin = str((request.get_json(silent=True) or {}).get("pin", ""))
    if pin != STAFF_PIN:
        return err("Wrong PIN.", 401)
    session.permanent = True
    session["staff"] = True
    return jsonify(ok=True)


@app.post("/api/logout")
def api_logout():
    session.pop("staff", None)
    return jsonify(ok=True)


@app.post("/api/scan")
def api_scan():
    d = request.get_json(silent=True) or {}
    log(f"QR scanned: {d.get('where', 'unknown board')}"[:190], kind="scan")
    db.session.commit()
    return jsonify(ok=True)


@app.post("/api/zones/<zid>/report")
def api_report(zid):
    """Method 2: driver-assisted update (arrival / departure)."""
    zid = zid.upper()
    kind = (request.get_json(silent=True) or {}).get("type")
    if kind not in ("in", "out"):
        return err("type must be 'in' or 'out'.")
    z = db.session.get(Zone, zid)
    if not z or not z.approved:
        return err("Unknown zone.", 404)
    me = sid()
    stay = active_stay(me)
    if kind == "in":
        if stay:
            return err("You already registered parking. Tap 'I have left' first.", 409)
        if not shift_free(zid, -1):
            db.session.rollback()
            return err("This lane is full.", 409)
        rep = Report(zone_id=zid, kind="in")
        db.session.add(rep)
        db.session.flush()
        db.session.add(Stay(sid=me, zone_id=zid, in_report_id=rep.id))
    else:
        if not stay or stay.zone_id != zid:
            return err("You have no active parking in this lane.", 409)
        shift_free(zid, +1)
        rep = Report(zone_id=zid, kind="out")
        db.session.add(rep)
        db.session.flush()
        stay.status, stay.out_report_id = "left", rep.id
    z.source, z.updated_at = "Driver report", utcnow()
    log(f"{label(z)}: driver reports {'arrival' if kind == 'in' else 'departure'}")
    db.session.commit()
    db.session.refresh(z)
    now_stay = active_stay(me)
    return jsonify(zone=z.to_dict(), parked=now_stay.zone_id if now_stay else None)


@app.post("/api/zones/<zid>/count")
@staff_required
def api_count(zid):
    """Method 1: attendant manual update. delta=-1 vehicle arrived, +1 vehicle left."""
    delta = (request.get_json(silent=True) or {}).get("delta")
    if delta not in (-1, 1):
        return err("delta must be -1 or 1.")
    z = db.session.get(Zone, zid)
    if not z:
        return err("Unknown zone.", 404)
    if not shift_free(zid, delta):
        db.session.rollback()
        return err("Count is already at its limit.", 409)
    z.source, z.updated_at = "Attendant", utcnow()
    log(f"{label(z)}: attendant {'marked a vehicle left' if delta > 0 else 'marked a vehicle arrived'}")
    db.session.commit()
    db.session.refresh(z)
    return jsonify(zone=z.to_dict())


@app.get("/api/reports")
@staff_required
def api_reports():
    status = request.args.get("status", "pending")
    rows = Report.query.filter_by(status=status).order_by(Report.created_at.desc()).limit(50).all()
    return jsonify([dict(id=r.id, zone_id=r.zone_id, zone_label=label(r.zone), kind=r.kind,
                         created_at=r.created_at.isoformat() + "Z") for r in rows])


@app.post("/api/reports/<int:rid>/review")
@staff_required
def api_review(rid):
    ok = bool((request.get_json(silent=True) or {}).get("ok"))
    r = db.session.get(Report, rid)
    if not r or r.status != "pending":
        return err("Report not found or already reviewed.", 404)
    z = r.zone
    stay = Stay.query.filter((Stay.in_report_id == rid) | (Stay.out_report_id == rid)).first()
    if ok:
        r.status, z.source = "verified", "Attendant verified"
        log(f"{label(z)}: report verified")
    else:
        r.status = "rejected"
        # Undo the provisional change exactly once, based on the driver's stay state.
        if stay and r.kind == "in":
            if stay.status == "active":
                shift_free(z.id, +1)
            stay.status = "rejected"
        elif stay and r.kind == "out":
            if stay.status == "left" and shift_free(z.id, -1):
                stay.status = "active"
        z.source = "Attendant"
        log(f"{label(z)}: report rejected, count restored")
    z.updated_at = utcnow()
    db.session.commit()
    return jsonify(ok=True)


@app.get("/api/stats")
@staff_required
def api_stats():
    zs = Zone.query.filter_by(approved=True).all()
    cap, free = sum(z.capacity for z in zs), sum(z.free for z in zs)
    ev = Event.query.order_by(Event.id.desc()).limit(40).all()
    return jsonify(
        capacity=cap, free=free,
        utilisation=round(100 * (cap - free) / cap) if cap else 0,
        pending=Report.query.filter_by(status="pending").count(),
        verified=Report.query.filter_by(status="verified").count(),
        diverted=Stay.query.filter(Stay.status != "rejected").count(),
        parked_now=Stay.query.filter_by(status="active").count(),
        scans=Event.query.filter_by(kind="scan").count(),
        events=[dict(t=e.created_at.isoformat() + "Z", m=e.message) for e in ev])


@app.get("/healthz")
def healthz():
    return jsonify(ok=True)


if __name__ == "__main__":
    app.run(debug=os.getenv("FLASK_DEBUG") == "1", host=os.getenv("HOST", "127.0.0.1"),
            port=int(os.getenv("PORT", 5000)))
