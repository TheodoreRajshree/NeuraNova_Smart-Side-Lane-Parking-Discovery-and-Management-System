"""Backend tests: python -m pytest tests -q   (or: python tests/test_backend.py)"""
import os, sys, tempfile, importlib
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
os.environ["DATABASE_URL"] = "sqlite:///" + os.path.join(tempfile.mkdtemp(), "t.db")
os.environ["STAFF_PIN"] = "1234"
import app as A

def client(): return A.app.test_client()
def zone(c, zid): return next(z for z in c.get("/api/zones").get_json() if z["id"] == zid)

def test_pages_and_qr():
    c = client()
    for u in ["/", "/area/SIT", "/zone/SIT001", "/healthz"]: assert c.get(u).status_code == 200, u
    assert c.get("/zone/NOPE").status_code == 404
    r = c.get("/qr/zone/SIT001.png"); assert r.status_code == 200 and r.data[:4] == b"\x89PNG"
    assert c.get("/qr/zone/NOPE.png").status_code == 404

def test_driver_flow_and_double_register():
    c = client(); before = zone(c, "SIT001")["free"]
    r = c.post("/api/zones/SIT001/report", json={"type": "in"}); assert r.status_code == 200
    assert zone(c, "SIT001")["free"] == before - 1 and c.get("/api/me").get_json()["parked"] == "SIT001"
    assert c.post("/api/zones/SIT001/report", json={"type": "in"}).status_code == 409      # one active stay
    assert c.post("/api/zones/SIT002/report", json={"type": "out"}).status_code == 409     # wrong lane
    assert c.post("/api/zones/SIT001/report", json={"type": "out"}).status_code == 200
    assert zone(c, "SIT001")["free"] == before and c.get("/api/me").get_json()["parked"] is None

def test_full_lane_refused():
    c = client(); assert zone(c, "SAD002")["free"] == 0
    assert c.post("/api/zones/SAD002/report", json={"type": "in"}).status_code == 409

def test_reject_restores_once_and_frees_driver():
    d, s = client(), client(); s.post("/api/login", json={"pin": "1234"})
    before = zone(d, "DHA001")["free"]
    d.post("/api/zones/DHA001/report", json={"type": "in"})
    rid = [r for r in s.get("/api/reports").get_json() if r["zone_id"] == "DHA001"][-1]["id"]
    assert s.post(f"/api/reports/{rid}/review", json={"ok": False}).status_code == 200
    assert zone(d, "DHA001")["free"] == before                                   # restored
    assert d.get("/api/me").get_json()["parked"] is None                          # driver no longer stuck
    assert d.post("/api/zones/DHA001/report", json={"type": "out"}).status_code == 409   # cannot double-restore
    assert zone(d, "DHA001")["free"] == before

def test_reject_after_leave_no_double_count():
    d, s = client(), client(); s.post("/api/login", json={"pin": "1234"}); before = zone(d, "DHA003")["free"]
    d.post("/api/zones/DHA003/report", json={"type": "in"}); d.post("/api/zones/DHA003/report", json={"type": "out"})
    rid = [r for r in s.get("/api/reports").get_json() if r["zone_id"] == "DHA003" and r["kind"] == "in"][-1]["id"]
    s.post(f"/api/reports/{rid}/review", json={"ok": False})
    assert zone(d, "DHA003")["free"] == before

def test_staff_protected_and_bounds():
    c = client(); assert c.post("/api/zones/SIT001/count", json={"delta": 1}).status_code == 401
    assert c.get("/api/stats").status_code == 401 and c.get("/qr-sheet").status_code == 302
    c.post("/api/login", json={"pin": "1234"})
    cap = zone(c, "SIT003")["capacity"]
    for _ in range(cap + 3): c.post("/api/zones/SIT003/count", json={"delta": 1})
    assert zone(c, "SIT003")["free"] == cap                                       # never above capacity
    for _ in range(cap + 3): c.post("/api/zones/SIT003/count", json={"delta": -1})
    assert zone(c, "SIT003")["free"] == 0                                         # never below zero
    assert c.post("/api/zones/SIT003/count", json={"delta": 5}).status_code == 400
    st = c.get("/api/stats").get_json(); assert "diverted" in st and st["capacity"] > 0

def test_expiry_releases_space():
    from datetime import timedelta
    c = client(); before = zone(c, "SAD001")["free"]
    c.post("/api/zones/SAD001/report", json={"type": "in"})
    with A.app.app_context():
        st = A.Stay.query.filter_by(zone_id="SAD001", status="active").first(); st.created_at = A.utcnow() - timedelta(hours=9); A.db.session.commit()
    assert zone(c, "SAD001")["free"] == before                                    # released by lazy expiry
    assert c.get("/api/me").get_json()["parked"] is None

def test_pin_rate_limit_and_stale():
    c = client(); A._attempts.clear(); codes = [c.post("/api/login", json={"pin": "0000"}).status_code for _ in range(7)]
    assert codes[:5] == [401] * 5 and codes[5] == 429
    A._attempts.clear()
    z = zone(c, "SIT003"); assert z["stale"] is False or z["age_min"] >= 0 and "stale" in z

if __name__ == "__main__":
    n = 0
    for k, v in list(globals().items()):
        if k.startswith("test_"): v(); n += 1; print("ok", k)
    print(f"{n} backend tests passed")
