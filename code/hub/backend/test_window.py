"""Window advice (outdoor.py, window_infer.py, window_advisor.py) on synthetic stored readings.

Each scenario writes 40 minutes of readings (every 10 s) into a temporary history database,
gives the advisor a fixed outdoor reading, and checks the advice.
"""
import json
import random

import pytest

import outdoor
import store
import window_advisor as wa

NOW = 1_800_000_000.0
CLEAN = dict(pm25=6.0, pm10=12.0, o3=60.0, no2=15.0, us_aqi=25, temp=10.0, rh=60.0, rain_mm=0.0)
BASE = dict(co2=600.0, temp=21.0, rh=40.0, pm25=5.0, pm10=8.0, nox=1.0, voc=100.0)


def fill(st, room, fn, minutes=40):
    """fn(minute) -> metric overrides; minute 0 is `minutes` ago, `minutes` is now."""
    random.seed(hash(room) & 0xFFFF)
    rows, t = [], NOW - minutes * 60
    while t <= NOW:
        m = (t - (NOW - minutes * 60)) / 60
        d = {**BASE, **fn(m)}
        d = {k: v + random.gauss(0, 0.02 * abs(v) if k != "temp" else 0.03) for k, v in d.items()}
        rows.append((t, room, room, json.dumps(d)))
        t += 10
    with st.lock:
        st.db.executemany("insert into readings values (?,?,?,?)", rows)
        st.db.commit()


def advisor(st, rooms, out=CLEAN, state=None):
    o = outdoor.Outdoor(fetch_fn=lambda now: None)
    o.latest = None if out is None else {**out, "at": NOW}
    return wa.WindowAdvisor(st, lambda: rooms, lambda: state or {"rooms": []}, outdoor=o)


def run(adv, holds=True):
    """Two passes HOLD_S apart (the advice must hold 10 minutes before it shows)."""
    adv.evaluate(NOW - (wa.HOLD_S if holds else 0))
    return adv.evaluate(NOW)["rooms"]


@pytest.fixture
def st(tmp_path):
    return store.Store(str(tmp_path / "h.sqlite"))


def test_stuffy_inside_clean_outside_says_open(st):
    fill(st, "bedroom", lambda m: dict(co2=1300.0))
    adv = advisor(st, ["bedroom"])
    first = adv.evaluate(NOW - wa.HOLD_S)["rooms"]["bedroom"]
    assert first["advice"] == "none" and first["pending"] == "open"   # waits out the 10-minute hold
    r = adv.evaluate(NOW)["rooms"]["bedroom"]
    assert r["advice"] == "open"
    assert any("stuffy" in x for x in r["reasons"])


def test_cold_outside_says_open_briefly(st):
    fill(st, "bedroom", lambda m: dict(co2=1300.0))
    r = run(advisor(st, ["bedroom"], out={**CLEAN, "temp": -3.0}))["bedroom"]
    assert r["advice"] == "open_brief"


def test_bad_outdoor_air_says_keep_closed(st):
    fill(st, "bedroom", lambda m: dict(co2=1300.0))
    r = run(advisor(st, ["bedroom"], out={**CLEAN, "o3": 160.0}))["bedroom"]
    assert r["advice"] == "keep_closed"
    assert any("ozone" in x for x in r["reasons"])


def test_outdoor_unknown_never_says_open(st):
    fill(st, "bedroom", lambda m: dict(co2=1300.0))
    r = run(advisor(st, ["bedroom"], out=None))["bedroom"]
    assert r["advice"] == "none"


def test_window_opened_smoke_coming_in_says_close(st):
    smoky = {**CLEAN, "pm25": 60.0, "temp": 2.0}

    def living(m):     # window opens at minute 15: CO2 drops fast, room cools, PM2.5 drifts up
        if m < 15:
            return dict(co2=1400.0)
        k = m - 15
        return dict(co2=420 + 980 * 0.35 ** (k / 3), temp=21 - min(3.0, 0.3 * k), pm25=5 + min(25.0, 1.2 * k))

    def bedroom(m):    # the same smoke arrives 6 minutes later
        k = max(0.0, m - 21)
        return dict(pm25=5 + min(20.0, 1.0 * k))

    fill(st, "living", living)
    fill(st, "bedroom", bedroom)
    adv = advisor(st, ["living", "bedroom"], out=smoky)
    r = run(adv)["living"]
    assert r["window"]["open"] and "co2_fall" in r["window"]["how"]
    assert r["sources"]["pm25"]["verdict"] == "outside"
    assert r["advice"] == "close"
    assert any("coming in from outside" in x for x in r["reasons"])
    assert any("bedroom" in x for x in r["reasons"])


def test_cooking_is_inside_not_outside(st):
    def kitchen(m):    # sudden smoke with fumes and warmth at minute 30, windows shut
        if m < 30:
            return {}
        return dict(pm25=80.0, voc=260.0, temp=22.5)

    fill(st, "kitchen", kitchen)
    r = run(advisor(st, ["kitchen"]))["kitchen"]
    assert not r["window"]["open"]
    assert r["sources"]["pm25"]["verdict"] == "inside"
    # smoke made inside, clean air outside: "open" is coming (it started 10 min ago: still on hold)
    assert r["pending"] == "open"


def test_gas_alarm_hides_advice_at_once(st):
    fill(st, "bedroom", lambda m: dict(co2=1300.0))
    state = {"rooms": [{"id": "kitchen", "alarm": 1, "worst_metric": "ch4_lel"}]}
    adv = advisor(st, ["bedroom"])
    run(adv)
    assert adv.shown["bedroom"]["advice"] == "open"
    adv.state_fn = lambda: state
    r = adv.evaluate(NOW + 60)["rooms"]["bedroom"]     # no 10-minute wait
    assert r["advice"] == "none" and "gas alarm" in r["reasons"][0]


def test_manual_window_flag(st):
    fill(st, "bedroom", lambda m: dict(co2=1300.0))
    adv = advisor(st, ["bedroom"])
    adv.set_manual("bedroom", True, now=NOW - 700)
    r = run(adv)["bedroom"]
    assert r["window"]["open"] and r["window"]["source"] == "manual"
    assert r["advice"] == "none"          # already open, nothing coming in


def test_open_meteo_parse():
    aq = {"current": {"time": "2026-11-29T14:00", "interval": 3600, "pm2_5": 7.4, "pm10": 11.0,
                      "ozone": 52.0, "nitrogen_dioxide": 18.5, "us_aqi": 31}}
    wx = {"current": {"time": "2026-11-29T14:00", "temperature_2m": 4.2, "relative_humidity_2m": 71,
                      "precipitation": 0.0}}
    o = outdoor.parse(aq, wx, NOW)
    assert o["pm25"] == 7.4 and o["o3"] == 52.0 and o["no2"] == 18.5 and o["temp"] == 4.2 and o["rh"] == 71
    assert outdoor.bad_reasons(o) == []
    assert outdoor.parse({}, None, NOW)["pm25"] is None


def test_outdoor_goes_stale_when_offline():
    calls = []

    def boom(now):
        calls.append(now)
        raise OSError("no internet")

    o = outdoor.Outdoor(fetch_fn=boom)
    o.latest = {**CLEAN, "at": NOW - outdoor.STALE_S - 1}
    o.refresh(NOW)
    assert calls and o.error and o.get(NOW) is None
