"""Pairing a phone without an account: the hub makes one-time codes (cloud.py, POST /api/pair).
The database side (haven_pair in code/cloud/schema.sql) stores and compares only SHA-256 hashes."""
import hashlib
import re

import cloud


class FakeRest:
    def __init__(self):
        self.calls = []

    def call(self, method, path, body=None, prefer="return=minimal"):
        self.calls.append((method, path, body))


def make_cloud(tmp_path, phone_url="https://haven.example/"):
    cfg = {"SUPABASE_URL": "https://x.supabase.co", "SUPABASE_SERVICE_KEY": "k", "HAVEN_HOME_ID": "home-1"}
    if phone_url:
        cfg["HAVEN_PHONE_URL"] = phone_url
    c = cloud.Cloud(cfg, lambda: ({}, {}), lambda *a, **k: (True, {}), outbox_path=str(tmp_path / "o.sqlite"), clock=lambda: 1000.0)
    c.rest = FakeRest()
    return c


def test_code_is_typed_any_way_and_hashed_like_the_database():
    assert cloud.normalize_code(" abcd-2345 ") == "ABCD2345"
    # the same hash Postgres makes: encode(digest('ABCD2345', 'sha256'), 'hex')
    assert cloud.code_hash("abcd-2345") == hashlib.sha256(b"ABCD2345").hexdigest()


def test_only_the_hash_leaves_the_hub(tmp_path):
    c = make_cloud(tmp_path)
    p = c.create_pair_code()
    assert re.fullmatch(r"[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}", p["code"])     # no 0/O/1/I
    raw = p["code"].replace("-", "")
    (method, path, body), = c.rest.calls
    assert (method, path) == ("POST", "home_pair_codes")
    assert body["code_hash"] == hashlib.sha256(raw.encode()).hexdigest() and raw not in str(body)
    assert body["home_id"] == "home-1" and "expires_at" not in body      # the database's clock sets it
    assert p["url"] == f"https://haven.example/#pair={raw}" and p["expires"] == 1600.0


def test_codes_differ_and_work_without_a_phone_url(tmp_path):
    c = make_cloud(tmp_path, phone_url=None)
    codes = {c.create_pair_code()["code"] for _ in range(50)}
    assert len(codes) == 50
    assert c.create_pair_code()["url"] is None          # the hub then shows the code only


def test_only_the_hub_screen_can_make_codes(tmp_path, monkeypatch):
    monkeypatch.setenv("HAVEN_SETTINGS", str(tmp_path / "s.json"))
    monkeypatch.setenv("HAVEN_HISTORY", str(tmp_path / "h.sqlite"))
    import haven_hub
    client = haven_hub.app.test_client()
    monkeypatch.setattr(haven_hub, "CLOUD", None)
    r = client.post("/api/pair", environ_base={"REMOTE_ADDR": "10.42.0.55"})      # a phone on the hotspot
    assert r.status_code == 403
    r = client.post("/api/pair", environ_base={"REMOTE_ADDR": "127.0.0.1"})
    assert r.status_code == 409                                                   # not linked to the cloud
    monkeypatch.setattr(haven_hub, "CLOUD", make_cloud(tmp_path))
    r = client.post("/api/pair", environ_base={"REMOTE_ADDR": "127.0.0.1"})
    j = r.get_json()
    assert r.status_code == 200 and re.fullmatch(r"\w{4}-\w{4}", j["code"]) and j["url"].startswith("https://haven.example/#pair=")


def test_a_refusal_says_why(tmp_path, monkeypatch):
    """Supabase's reason (e.g. a column the old schema still requires) goes to the log and the screen."""
    import io
    import urllib.error
    monkeypatch.setenv("HAVEN_SETTINGS", str(tmp_path / "s.json"))
    monkeypatch.setenv("HAVEN_HISTORY", str(tmp_path / "h.sqlite"))
    import haven_hub
    c = make_cloud(tmp_path)

    def refuse(*a, **k):
        raise urllib.error.HTTPError("u", 400, "Bad Request", {}, io.BytesIO(b'{"code":"23502","message":"null value in column \\"expires_at\\""}'))
    c.rest.call = refuse
    monkeypatch.setattr(haven_hub, "CLOUD", c)
    r = haven_hub.app.test_client().post("/api/pair", environ_base={"REMOTE_ADDR": "127.0.0.1"})
    assert r.status_code == 502 and "schema.sql" in r.get_json()["error"]


def test_moving_the_kit_to_the_kitchen(tmp_path, monkeypatch):
    """Boards renamed node-kitchen / aqi-kitchen join the kitchen on their first post; the old names,
    once retired (removed) in settings, no longer count for the kid's bedroom."""
    import time
    monkeypatch.setenv("HAVEN_SETTINGS", str(tmp_path / "s.json"))
    monkeypatch.setenv("HAVEN_HISTORY", str(tmp_path / "h.sqlite"))
    import haven_hub
    c = haven_hub.app.test_client()
    post = lambda dev, room, kind, m: c.post("/api/ingest", json={"device": dev, "room": room, "kind": kind, "metrics": m})
    post("aqi-kids", "kids_bedroom", "aqi", {"co2": 600})
    haven_hub.SETTINGS["devices"]["aqi-kids"]["removed"] = time.time()      # what the Pi step does
    haven_hub.DEVICES.pop("aqi-kids", None)                                   # as after the restart
    post("aqi-kitchen", "kitchen", "aqi", {"co2": 700})
    assert haven_hub.SETTINGS["devices"]["aqi-kitchen"]["room"] == "kitchen"
    now = time.time()
    assert haven_hub.room_state("kitchen", now)["level"] != "no_device"
    assert haven_hub.room_state("kids_bedroom", now)["level"] == "no_device"
