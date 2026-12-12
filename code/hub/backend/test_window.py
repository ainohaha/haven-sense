"""Window advice (outdoor.py, window_infer.py, window_advisor.py) on synthetic stored readings, and
the three outdoor-data parsers on sample answers.

Each advice scenario writes 40 minutes of readings (every 10 s) into a temporary history database,
gives the advisor a fixed set of outdoor observations, and checks the advice.
"""
import gzip
import json
import os
import random

import pytest

import outdoor
import store
import window_advisor as wa

NOW = 1_800_000_000.0
BASE = dict(co2=600.0, temp=21.0, rh=40.0, pm25=5.0, pm10=8.0, nox=1.0, voc=100.0)


def ob(value, unit="", source="AirNow (EPA)", site="Boston - Kenmore Sq", km=2.9):
    return dict(value=value, unit=unit, source=source, method="test", site=site, agency="MassDEP",
                id="25-025-0002", distance_km=km, observed=NOW - 1800)


def rain_ob(rate, age_s=60):
    return dict(value=rate, unit="mm/h", source="NOAA MRMS", method="test", site="radar cell 42.365, -71.125",
                agency="NOAA/NSSL", id="cell 42.365,-71.125", distance_km=0.24, observed=NOW - age_s)


CLEAN = {"pm25": ob(6.0, "µg/m³"), "no2": ob(15.0, "ppb"), "temp": ob(10.0, "°C", "Synoptic", "Allston", 1.1),
         "rh": ob(60.0, "%", "Synoptic", "Allston", 1.1), "rain": rain_ob(0.0)}


def fill(st, room, fn, minutes=40):
    """fn(minute) -> metric overrides; minute 0 is `minutes` ago, `minutes` is now."""
    random.seed(sum(map(ord, room)))      # the same noise every run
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


class Log:
    def __init__(self):
        self.events = []

    def __call__(self, kind, **data):
        self.events.append((kind, data))


def advisor(st, rooms, obs=CLEAN, state=None, log=None):
    o = outdoor.Outdoor(fetch_fn=lambda now: None)
    o.latest = None if obs is None else {"at": NOW, "obs": dict(obs), "errors": []}
    return wa.WindowAdvisor(st, lambda: rooms, lambda: state or {"rooms": []}, outdoor=o, emit=log)


def run(adv, hold=wa.HOLD_S):
    """Two passes `hold` apart (advice must hold before it shows)."""
    adv.evaluate(NOW - hold)
    return adv.evaluate(NOW)["rooms"]


def opening(m, at=15):
    """A window opening at minute `at`: CO2 drops fast."""
    if m < at:
        return dict(co2=1400.0)
    return dict(co2=420 + 980 * 0.35 ** ((m - at) / 3))


@pytest.fixture
def st(tmp_path):
    return store.Store(str(tmp_path / "h.sqlite"))


# ---------------------------------------------------------------- advice
def test_stuffy_inside_clean_outside_says_open(st):
    fill(st, "bedroom", lambda m: dict(co2=1300.0))
    log = Log()
    adv = advisor(st, ["bedroom"], log=log)
    first = adv.evaluate(NOW - wa.HOLD_S)["rooms"]["bedroom"]
    assert first["advice"] == "none" and first["pending"] == "open"
    r = adv.evaluate(NOW)["rooms"]["bedroom"]
    assert r["advice"] == "open" and r["text"] == "Open a window"
    assert any("stuffy" in x for x in r["reasons"])
    assert any("Kenmore" in x and "km" in x for x in r["reasons"])          # where the outdoor value is from
    kinds = [k for k, _ in log.events]
    assert kinds == ["window_advice"] and log.events[0][1]["outdoor"]["pm25"]["site"] == "Boston - Kenmore Sq"


def test_cold_outside_says_open_briefly(st):
    fill(st, "bedroom", lambda m: dict(co2=1300.0))
    r = run(advisor(st, ["bedroom"], obs={**CLEAN, "temp": ob(-3.0, "°C", "Synoptic", "Allston", 1.1)}))["bedroom"]
    assert r["advice"] == "open_brief" and r["text"] == "Open a window for 10 min"
    # -3 °C as measured, shown in °F on the hub: 26.6 -> "27 °F"
    assert any(x.startswith("cold outside: 27 °F (Allston, 1.1 km") for x in r["reasons"]), r["reasons"]


def test_poor_outdoor_air_says_keep_closed(st):
    fill(st, "bedroom", lambda m: dict(co2=1300.0))
    r = run(advisor(st, ["bedroom"], obs={**CLEAN, "o3": ob(82.0, "ppb")}))["bedroom"]
    assert r["advice"] == "keep_closed"
    assert any("ozone" in x and "ppb" in x for x in r["reasons"])


def test_no_outdoor_measurement_never_says_open(st):
    fill(st, "bedroom", lambda m: dict(co2=1300.0))
    r = run(advisor(st, ["bedroom"], obs=None))["bedroom"]
    assert r["advice"] == "none" and "not measured" in r["reasons"][0]


def test_weather_only_is_not_enough_to_open(st):
    fill(st, "bedroom", lambda m: dict(co2=1300.0))
    weather = {k: v for k, v in CLEAN.items() if k in ("temp", "rh", "rain")}
    r = run(advisor(st, ["bedroom"], obs=weather))["bedroom"]
    assert r["advice"] == "none"


def test_raining_no_open(st):
    fill(st, "bedroom", lambda m: dict(co2=1300.0))
    r = run(advisor(st, ["bedroom"], obs={**CLEAN, "rain": rain_ob(1.2)}))["bedroom"]
    assert r["advice"] == "none" and r["reasons"][0].startswith("raining outside: 1.2 mm/h (radar cell")


def test_rain_unknown_no_open(st):
    """No radar reading, or one older than 10 minutes: err towards a closed window."""
    fill(st, "bedroom", lambda m: dict(co2=1300.0))
    no_rain = {k: v for k, v in CLEAN.items() if k != "rain"}
    for obs in (no_rain, {**CLEAN, "rain": rain_ob(0.0, age_s=outdoor.RAIN_MAX_AGE_S + 60)}):
        r = run(advisor(st, ["bedroom"], obs=obs))["bedroom"]
        assert r["advice"] == "none" and r["reasons"] == ["rain not known (no radar reading in the last 10 min)"]


def test_marked_open_and_raining_says_close(st):
    fill(st, "bedroom", lambda m: {})
    adv = advisor(st, ["bedroom"], obs={**CLEAN, "rain": rain_ob(0.4)})
    adv.set_manual("bedroom", True, now=NOW - 20 * 60)
    r = run(adv, hold=wa.SHORT_HOLD_S)["bedroom"]
    assert r["advice"] == "close" and r["reasons"][0].startswith("raining outside: 0.4 mm/h")


def test_danger_inside_opens_despite_rain(st):
    fill(st, "bedroom", lambda m: dict(co2=5600.0))
    r = run(advisor(st, ["bedroom"], obs={**CLEAN, "rain": rain_ob(3.0)}))["bedroom"]
    assert r["advice"] == "open"
    assert any(x.startswith("raining outside") and "danger level" in x for x in r["reasons"])


def test_marked_open_raining_but_danger_inside_keeps_it_open(st):
    fill(st, "bedroom", lambda m: dict(pm25=70.0))
    adv = advisor(st, ["bedroom"], obs={**CLEAN, "rain": rain_ob(2.0)})
    adv.set_manual("bedroom", True, now=NOW - 20 * 60)
    r = run(adv, hold=wa.SHORT_HOLD_S)["bedroom"]
    assert r["advice"] == "none" and "keep it open" in r["reasons"][0] and "PM2.5 70" in r["reasons"][0]


def test_radar_only_requested_when_rain_matters(st):
    fill(st, "quiet", lambda m: {})
    adv = advisor(st, ["quiet"])
    adv.evaluate(NOW)
    assert adv.outdoor.rain.wanted_until == 0            # nothing depends on rain: no 1.3 MB downloads
    fill(st, "stuffy", lambda m: dict(co2=1300.0))
    adv = advisor(st, ["stuffy"])
    adv.evaluate(NOW)
    assert adv.outdoor.rain.wanted_until > NOW


def test_airflow_change_only_asks_to_check(st):
    fill(st, "living", lambda m: opening(m, at=28))      # 12 minutes ago
    r = run(advisor(st, ["living"]), hold=wa.SHORT_HOLD_S)["living"]
    assert r["advice"] == "check_window"
    assert r["text"] == "Airflow change: check for an open window"
    assert r["window"]["open"] is False and r["possible_opening"]["confirmed"] is False


def test_heating_setback_never_says_close(st):
    fill(st, "bedroom", lambda m: dict(temp=21 - min(1.5, 0.1 * max(0, m - 20))))
    r = run(advisor(st, ["bedroom"], obs={**CLEAN, "temp": ob(0.0, "°C", "Synoptic", "Allston", 1.1)}))["bedroom"]
    assert r["advice"] in ("none", "check_window") and r["window"]["open"] is False


def test_manual_mark_shows_at_once(st):
    fill(st, "bedroom", lambda m: {})
    adv = advisor(st, ["bedroom"])
    adv.evaluate(NOW)
    adv.set_manual("bedroom", True, by="test", now=NOW + 5)
    assert adv.result(NOW + 5)["rooms"]["bedroom"]["window"] == {"open": True, "source": "manual", "since": NOW + 5}
    assert adv.room("bedroom")["window_open"] is True
    adv.set_manual("bedroom", None, by="test", now=NOW + 9)
    assert adv.result(NOW + 9)["rooms"]["bedroom"]["window"]["source"] is None


def test_guessed_opening_with_pollution_rising_never_claims_outside(st):
    def living(m):
        d = opening(m)
        if m >= 15:
            d["pm25"] = 5 + min(25.0, 1.2 * (m - 15))
        return d

    fill(st, "living", living)
    r = run(advisor(st, ["living"], obs={**CLEAN, "pm25": ob(60.0, "µg/m³")}), hold=wa.SHORT_HOLD_S)["living"]
    assert r["advice"] != "close"
    assert all(d["verdict"] != "outside" for d in r["sources"].values())


def test_marked_open_and_smoke_coming_in_says_close(st):
    def living(m):
        if m < 15:
            return {}
        return dict(pm25=5 + min(25.0, 1.2 * (m - 15)))

    def bedroom(m):    # the same smoke arrives 6 minutes later
        return dict(pm25=5 + min(20.0, 1.0 * max(0.0, m - 21)))

    fill(st, "living", living)
    fill(st, "bedroom", bedroom)
    log = Log()
    adv = advisor(st, ["living", "bedroom"], obs={**CLEAN, "pm25": ob(60.0, "µg/m³")}, log=log)
    adv.set_manual("living", True, by="phone", now=NOW - 25 * 60)
    r = run(adv, hold=wa.SHORT_HOLD_S)["living"]
    assert r["window"] == {"open": True, "source": "manual", "since": NOW - 25 * 60}
    assert r["sources"]["pm25"]["verdict"] == "outside"
    assert r["advice"] == "close"
    assert any("coming in from outside" in x and "µg/m³" in x for x in r["reasons"])
    assert any("bedroom" in x for x in r["reasons"])
    assert log.events[0] == ("window", {"room": "living", "open": True, "by": "phone"})


def test_marked_open_outdoor_poor_says_close(st):
    fill(st, "bedroom", lambda m: {})
    adv = advisor(st, ["bedroom"], obs={**CLEAN, "pm25": ob(48.0, "µg/m³")})
    adv.set_manual("bedroom", True, now=NOW - 20 * 60)
    r = run(adv, hold=wa.SHORT_HOLD_S)["bedroom"]
    assert r["advice"] == "close" and any("fine particles high outside" in x for x in r["reasons"])


def test_marked_open_outdoor_unknown_never_claims_outside(st):
    def living(m):
        return {} if m < 15 else dict(pm25=5 + min(25.0, 1.2 * (m - 15)))

    fill(st, "living", living)
    adv = advisor(st, ["living"], obs=None)
    adv.set_manual("living", True, now=NOW - 25 * 60)
    r = run(adv, hold=wa.SHORT_HOLD_S)["living"]
    assert r["advice"] == "none"
    assert all(d["verdict"] != "outside" for d in r["sources"].values())


def test_nox_index_is_never_compared_with_outdoor_no2(st):
    fill(st, "living", lambda m: {} if m < 15 else dict(nox=1 + min(40.0, 1.5 * (m - 15))))
    adv = advisor(st, ["living"], obs={**CLEAN, "no2": ob(120.0, "ppb")})
    adv.set_manual("living", True, now=NOW - 25 * 60)
    r = run(adv, hold=wa.SHORT_HOLD_S)["living"]
    assert "nox" not in r["sources"]
    assert not any("coming in" in x for x in r["reasons"])


def test_cooking_is_inside_not_outside(st):
    fill(st, "kitchen", lambda m: {} if m < 30 else dict(pm25=80.0, voc=260.0, temp=22.5))
    r = run(advisor(st, ["kitchen"]))["kitchen"]
    assert r["sources"]["pm25"]["verdict"] == "inside"
    assert r["pending"] == "open"          # smoke made inside, clean air outside: open is on its way


def test_gas_alarm_hides_advice_at_once(st):
    fill(st, "bedroom", lambda m: dict(co2=1300.0))
    adv = advisor(st, ["bedroom"])
    run(adv)
    assert adv.shown["bedroom"]["advice"] == "open"
    adv.state_fn = lambda: {"rooms": [{"id": "kitchen", "alarm": 1, "worst_metric": "ch4_lel"}]}
    r = adv.evaluate(NOW + 60)["rooms"]["bedroom"]
    assert r["advice"] == "none" and "gas alarm" in r["reasons"][0]


def test_unknown_room_is_refused(tmp_path, monkeypatch):
    monkeypatch.setenv("HAVEN_SETTINGS", str(tmp_path / "s.json"))
    monkeypatch.setenv("HAVEN_HISTORY", str(tmp_path / "h.sqlite"))
    import haven_hub
    c = haven_hub.app.test_client()
    assert c.post("/api/window/not_a_room", json={"open": True}).status_code == 404
    assert c.post("/api/window/kitchen", json={"open": "yes"}).status_code == 400


# ---------------------------------------------------------------- outdoor sources
def airnow_rec(param, value, lat, lon, hour="2027-01-15T07:00", site="Boston - Kenmore Sq", unit="UG/M3"):
    return {"Latitude": lat, "Longitude": lon, "UTC": hour, "Parameter": param, "Unit": unit, "Value": value,
            "RawConcentration": value, "AQI": 30, "Category": 1, "SiteName": site,
            "AgencyName": "Massachusetts DEP", "FullAQSCode": "250250002", "IntlAQSCode": "840250250002"}


T = outdoor._utc_epoch("2027-01-15T08:10")


def test_airnow_radius_nearest_and_no_data():
    recs = [airnow_rec("PM2.5", 7.0, 42.3489, -71.0972),                                  # Kenmore, ~2.9 km
            airnow_rec("PM2.5", 5.0, 42.3295, -71.0826, site="Roxbury"),                 # ~5 km: out of range
            airnow_rec("NO2", -999, 42.3489, -71.0972, unit="PPB"),                     # no data
            airnow_rec("PM2.5", 9.0, 42.3489, -71.0972, hour="2027-01-15T03:00")]       # too old
    obs = outdoor.parse_airnow(recs, T)
    assert set(obs) == {"pm25"}
    assert obs["pm25"]["value"] == 7.0 and obs["pm25"]["site"] == "Boston - Kenmore Sq"
    assert obs["pm25"]["distance_km"] < outdoor.RADIUS_KM and obs["pm25"]["method"] == "NowCast"


def test_purpleair_epa_correction_and_channel_check():
    js = {"fields": ["sensor_index"] + list(outdoor.PA_FIELDS),
          "data": [
              [1, "Allston A", 42.3640, -71.1280, 0, T - 300, 50, 10.0, 11.0],    # good, ~0.2 km
              [2, "Bad channels", 42.3635, -71.1270, 0, T - 300, 50, 10.0, 40.0], # A/B disagree
              [3, "Indoor", 42.3632, -71.1264, 1, T - 300, 50, 10.0, 10.0],       # inside
              [4, "Far", 42.4000, -71.2000, 0, T - 300, 50, 10.0, 10.0]]}         # out of range
    obs = outdoor.parse_purpleair(js, T)
    expect = round(0.524 * 10.5 - 0.0862 * 50 + 5.75, 1)
    assert obs["pm25"]["value"] == expect and obs["pm25"]["id"] == "purpleair:1"
    assert outdoor.epa_correct(10.0, 40.0, 50) is None


def test_airnow_pm25_takes_precedence_over_purpleair():
    calls = []

    def get(url, headers=None):
        calls.append(url)
        if "airnowapi" in url:
            return [airnow_rec("PM2.5", 7.0, 42.3489, -71.0972)]
        if "synopticdata" in url:
            return {"STATION": []}
        raise AssertionError("PurpleAir should not be asked when AirNow has PM2.5 in range")

    r = outdoor.fetch(T, key_map={"AIRNOW_API_KEY": "a", "PURPLEAIR_API_KEY": "p", "SYNOPTIC_TOKEN": "s"}, get=get)
    assert r["obs"]["pm25"]["source"] == "AirNow (EPA)"
    assert not any("purpleair" in u for u in calls)


def test_synoptic_nearest_station_and_stale():
    js = {"STATION": [
        {"STID": "FAR", "NAME": "Far", "LATITUDE": "42.40", "LONGITUDE": "-71.20",
         "OBSERVATIONS": {"air_temp_value_1": {"value": 1.0, "date_time": "2027-01-15T08:00:00Z"}}},
        {"STID": "E1234", "NAME": "Allston CWOP", "LATITUDE": "42.3600", "LONGITUDE": "-71.1300", "MNET_ID": "65",
         "OBSERVATIONS": {"air_temp_value_1": {"value": 3.2, "date_time": "2027-01-15T08:00:00Z"},
                          "relative_humidity_value_1": {"value": 70.0, "date_time": "2027-01-15T08:00:00Z"},
                          "precip_accum_one_hour_value_1": {"value": 0.0, "date_time": "2027-01-15T03:00:00Z"}}}]}
    obs = outdoor.parse_synoptic(js, T)
    assert obs["temp"]["value"] == 3.2 and obs["temp"]["id"] == "E1234" and obs["rh"]["value"] == 70.0
    assert "rain" not in obs                                       # 5 h old: not used


def test_missing_keys_are_reported_not_guessed():
    r = outdoor.fetch(T, key_map={}, get=lambda *a, **k: (_ for _ in ()).throw(AssertionError("no calls")))
    assert r["obs"] == {}
    assert any("AIRNOW_API_KEY" in e for e in r["errors"]) and any("SYNOPTIC_TOKEN" in e for e in r["errors"])
    assert not any("o3" in e or "pm10" in e for e in r["errors"])          # not needed: not reported as missing


def test_outdoor_goes_stale():
    o = outdoor.Outdoor(fetch_fn=lambda now: None)
    o.latest = {"at": NOW, "obs": {"pm25": dict(ob(6.0), observed=NOW - outdoor.MAX_AGE_S - 1)}, "errors": []}
    assert o.get(NOW) is None


def test_live_answer_shapes_2026_11_30():
    """Trimmed real answers for SEAS (fetched 2026-11-30 03:44 UTC), so a format change shows up here."""
    now = outdoor._utc_epoch("2026-11-30T03:44:51")
    kenmore = dict(Latitude=42.3489, Longitude=-71.097702, AQI=41, Category=1, SiteName="Boston - Kenmore Sq",
                   AgencyName="Massachusetts Dept. of Environmental Protection",
                   FullAQSCode="250250002", IntlAQSCode="840250250002")
    airnow = [dict(kenmore, UTC="2026-11-30T02:00", Parameter="NO2", Unit="PPB", Value=13.0, RawConcentration=13.0),
              dict(kenmore, UTC="2026-11-30T03:00", Parameter="PM2.5", Unit="UG/M3", Value=7.3,
                   RawConcentration=-999.0)]                    # newest hour: NowCast posted, raw hour not yet
    obs = outdoor.parse_airnow(airnow, now)
    assert obs["pm25"]["value"] == 7.3 and obs["pm25"]["raw_1h"] is None
    assert obs["no2"]["value"] == 13.0 and obs["no2"]["observed"] == outdoor._utc_epoch("2026-11-30T02:00")
    assert 2.8 < obs["pm25"]["distance_km"] < 2.9

    # PurpleAir returns sensor_index first although it is not asked for; humidity can be null
    purpleair = {"fields": ["sensor_index", "last_seen", "name", "location_type", "latitude", "longitude",
                            "humidity", "pm2.5_cf_1_a", "pm2.5_cf_1_b"],
                 "data": [[301975, 1796010222, "O23", 0, 42.35936, -71.12449, 61, 8.8, 15.2],
                          [302013, 1796010233, "O18", 0, 42.359196, -71.12438, 62, 12.0, 13.8],
                          [177905, 1796010236, "Gibbens St", 0, 42.388203, -71.10518, None, 12.1, 12.3]]}
    pa = outdoor.parse_purpleair(purpleair, 1796010292)["pm25"]
    assert pa["id"] == "purpleair:302013" and pa["value"] == 7.2   # O23 is 0.02 km nearer; O18 is newer

    synoptic = {"UNITS": {"air_temp": "Celsius", "relative_humidity": "%"}, "STATION": [
        {"STID": "D7355", "NAME": "DW7355 Watertown", "LATITUDE": "42.37367", "LONGITUDE": "-71.1505",
         "MNET_ID": "65", "DISTANCE": 1.44,                         # DISTANCE is in miles; not used
         "OBSERVATIONS": {"air_temp_value_1": {"value": 7.222, "date_time": "2026-11-30T03:30:00Z"},
                          "relative_humidity_value_1": {"value": 84.0, "date_time": "2026-11-30T03:30:00Z"}}}]}
    sy = outdoor.parse_synoptic(synoptic, now)
    assert sy["temp"]["value"] == 7.2 and sy["rh"]["value"] == 84.0 and sy["temp"]["id"] == "D7355"
    assert 2.3 < sy["temp"]["distance_km"] < 2.35 and "rain" not in sy


# ---------------------------------------------------------------- radar rain (NOAA MRMS)
MRMS_KEY = "CONUS/PrecipRate_00.00/20261130/MRMS_PrecipRate_00.00_20261130-035600.grib2.gz"
MRMS_T = outdoor._utc_epoch("2026-11-30T03:56:00")
FIXTURE = os.path.join(os.path.dirname(__file__), "testdata", "mrms_preciprate_seas_20261130-035600.grib2")


def cell(center=0.0, around=None, valid=MRMS_T):
    around = around or [[0.0, 0.0, 0.0], [0.0, center, 0.0], [0.0, 0.0, 0.0]]
    return dict(center=center, around=around, cell_lat=42.365, cell_lon=-71.125, valid=valid)


def test_mrms_listing_newest_recent_file():
    assert outdoor.mrms_key_time(MRMS_KEY) == MRMS_T
    url = outdoor.mrms_list_url(MRMS_T + 60)
    assert "prefix=CONUS%2FPrecipRate_00.00%2F20261130%2F" in url and "start-after=" in url and "20261130-034700" in url
    xml = "".join(f"<Key>CONUS/PrecipRate_00.00/20261130/MRMS_PrecipRate_00.00_20261130-{t}.grib2.gz</Key>"
                  for t in ("033000", "035400", "035600"))
    assert outdoor.mrms_latest_key(xml, MRMS_T + 60) == MRMS_KEY
    assert outdoor.mrms_latest_key(xml, MRMS_T + 11 * 60) is None          # newest is 11 min old


def test_mrms_rain_in_a_neighbouring_cell_counts():
    obs = outdoor.parse_mrms(cell(around=[[0.0, 0.0, 0.0], [0.0, 0.0, 0.0], [0.0, 0.0, 2.4]]), MRMS_KEY, MRMS_T + 60)
    rain = obs["rain"]
    assert rain["value"] == 2.4 and outdoor.raining({"obs": obs}) is True
    assert rain["id"] == "cell 42.365,-71.125" and rain["file"].endswith("035600.grib2.gz") and rain["observed"] == MRMS_T
    assert 0.2 < rain["distance_km"] < 0.3
    dry = outdoor.parse_mrms(cell(around=[[-3.0, 0.0, 0.0], [0.0, 0.0, 0.0], [0.0, 0.0, 0.0]]), MRMS_KEY, MRMS_T + 60)
    assert dry["rain"]["value"] == 0.0 and outdoor.raining({"obs": dry}) is False   # no coverage next door is ignored


def test_mrms_no_coverage_or_old_is_unknown_not_dry():
    for c, why in ((cell(center=-3.0), "no radar coverage"), (cell(center=-1.0), "missing"),
                   (cell(valid=MRMS_T - outdoor.RAIN_MAX_AGE_S - 60), "too old")):
        with pytest.raises(ValueError, match=why):
            outdoor.parse_mrms(c, MRMS_KEY, MRMS_T + 60)
    assert outdoor.raining(None) is None


def test_fetch_rain_end_to_end_and_errors():
    xml = f"<Key>{MRMS_KEY}</Key>"
    got = outdoor.fetch_rain(MRMS_T + 60, get_text=lambda u: xml, get_bytes=lambda u: gzip.compress(b"grib"),
                             read=lambda b: cell(center=0.8) if b == b"grib" else None)
    assert got["obs"]["rain"]["value"] == 0.8 and got["errors"] == []

    def no_eccodes(b):
        raise ImportError("eccodes")
    got = outdoor.fetch_rain(MRMS_T + 60, get_text=lambda u: xml, get_bytes=lambda u: gzip.compress(b"x"), read=no_eccodes)
    assert got["obs"] == {} and "eccodes not installed" in got["errors"][0]
    got = outdoor.fetch_rain(MRMS_T + 60, get_text=lambda u: "", get_bytes=None)
    assert got["obs"] == {} and "no radar file" in got["errors"][0]


def test_rain_checker_freshness_and_errors():
    r = outdoor.Rain(fetch_fn=lambda now: {"at": now, "obs": outdoor.parse_mrms(cell(center=0.0), MRMS_KEY, now), "errors": []})
    r.refresh(MRMS_T + 60)
    o = outdoor.Outdoor(fetch_fn=lambda now: None, rain=r)
    assert outdoor.raining(o.get(MRMS_T + 120)) is False
    assert o.get(MRMS_T + outdoor.RAIN_MAX_AGE_S + 1) is None             # old radar: rain unknown
    r.fetch_fn = lambda now: {"at": now, "obs": {}, "errors": ["MRMS rain: no radar file in the last 10 minutes"]}
    r.refresh(MRMS_T + 180)
    assert "MRMS rain" in o.error and outdoor.raining(o.get(MRMS_T + 200)) is False   # last good reading kept until it ages


def test_mrms_real_file_decodes():
    """A real MRMS PrecipRate file (2026-11-30 03:56 UTC), cropped to the 11 x 11 cells around SEAS."""
    pytest.importorskip("eccodes")
    c = outdoor.read_mrms(open(FIXTURE, "rb").read())
    assert (c["cell_lat"], c["cell_lon"]) == pytest.approx((42.365, -71.125)) and c["valid"] == MRMS_T
    assert len(c["around"]) == 3 and c["center"] == 0.0
    assert outdoor.parse_mrms(c, MRMS_KEY, MRMS_T + 60)["rain"]["value"] == 0.0


def test_rain_endpoints_log_what_people_see(tmp_path, monkeypatch):
    monkeypatch.setenv("HAVEN_SETTINGS", str(tmp_path / "s.json"))
    monkeypatch.setenv("HAVEN_HISTORY", str(tmp_path / "h.sqlite"))
    import haven_hub
    events = []
    haven_hub.EVENT_LISTENERS.append(events.append)
    rain = haven_hub.WINDOW.outdoor.rain
    calls = []

    def fake(now):
        calls.append(now)
        return {"at": now, "obs": outdoor.parse_mrms(cell(center=1.6, valid=now - 60), MRMS_KEY, now), "errors": []}

    monkeypatch.setattr(rain, "fetch_fn", fake)
    monkeypatch.setattr(rain, "last_try", 0.0)
    c = haven_hub.app.test_client()
    r = c.get("/api/rain").get_json()
    assert r["raining"] is True and r["reading"]["value"] == 1.6 and r["reading"]["source"] == "NOAA MRMS"
    c.get("/api/rain")
    assert len(calls) == 1                                  # a second ask within 2 minutes reuses the reading
    r = c.post("/api/rain/check", json={"raining": False, "by": "Tester"}).get_json()
    assert r["agree"] is False and r["seen"] is False
    ev = [e for e in events if e.get("kind") == "rain_check"][-1]
    assert ev["seen"] is False and ev["radar"] is True and ev["rate"] == 1.6 and ev["agree"] is False
    assert ev["file"].endswith("035600.grib2.gz") and ev["by"] == "Tester"
    assert c.post("/api/rain/check", json={"raining": "yes"}).status_code == 400
    haven_hub.EVENT_LISTENERS.remove(events.append)


def test_wrong_clock_refuses_outdoor_data():
    """A Pi with no internet keeps an old time; its "fresh" would then be weeks old."""
    server = "Mon, 30 Nov 2026 04:33:00 GMT"
    t = outdoor._utc_epoch("2026-11-30T04:33:00")
    outdoor.check_clock(server, t + 60)                                     # a minute out: fine
    with pytest.raises(ValueError, match="19.9 days slow"):
        outdoor.check_clock(server, t - 1_723_312)                          # the Pi on 2026-11-30
    with pytest.raises(ValueError, match="2.0 hours fast"):
        outdoor.check_clock(server, t + 7200)
    outdoor.check_clock(None, t)                                            # no Date header: nothing to compare
    got = outdoor.fetch_rain(t, get_text=lambda u: outdoor.check_clock(server, t - 1_723_312))
    assert got["obs"] == {} and "clock is 19.9 days slow" in got["errors"][0]


def test_gas_node_led_gets_the_window_advice(tmp_path, monkeypatch):
    """The hub's reply to a gas node carries "win": 1 open (blue LED), 2 close (purple), 0 neither."""
    monkeypatch.setenv("HAVEN_SETTINGS", str(tmp_path / "s.json"))
    monkeypatch.setenv("HAVEN_HISTORY", str(tmp_path / "h.sqlite"))
    import haven_hub
    for advice, win in (("open", 1), ("open_brief", 1), ("close", 2), ("keep_closed", 0),
                        ("check_window", 0), ("none", 0)):
        monkeypatch.setattr(haven_hub.WINDOW, "room", lambda r, a=advice: {"advice": a})
        assert haven_hub.window_led("kitchen") == win
    monkeypatch.setattr(haven_hub.WINDOW, "room", lambda r: None)
    assert haven_hub.window_led("kitchen") == 0                       # before the first pass
    c = haven_hub.app.test_client()
    r = c.post("/api/ingest", json={"device": "node-new", "room": "kitchen", "kind": "gas", "metrics": {}}).get_json()
    assert r["win"] == 0                                              # a bird not added yet: no advice
    # The room light is on the nest (the air-quality unit): its reply carries the same advice
    monkeypatch.setattr(haven_hub.WINDOW, "room", lambda r: {"advice": "close"})
    r = c.post("/api/ingest", json={"device": "aqi-kids", "room": "kids_bedroom", "kind": "aqi",
                                    "metrics": {"co2": 600}}).get_json()
    assert r["win"] == 2 and r["alarm"] in (0, 1, 2)


def test_sen6x_no_value_codes_are_missing_not_readings(tmp_path, monkeypatch):
    """The SEN6x's first answer after a start is all "no value yet" codes; none may reach the history
    or the window inference (a 163.8 degree room would look like a heat event)."""
    monkeypatch.setenv("HAVEN_SETTINGS", str(tmp_path / "s.json"))
    monkeypatch.setenv("HAVEN_HISTORY", str(tmp_path / "h.sqlite"))
    import haven_hub
    first = {"pm1": 6553.5, "pm25": 6553.5, "pm4": 6553.5, "pm10": 6553.5, "rh": 327.7,
             "temp": 163.8, "voc": 3277, "nox": 3277, "co2": None}
    assert all(v is None for v in haven_hub.clean_metrics(first).values())
    real = {"pm1": 3.1, "pm25": 4.2, "pm4": 4.5, "pm10": 4.6, "rh": 34.2, "temp": 27.1,
            "voc": 100, "nox": 1, "co2": 646}
    assert haven_hub.clean_metrics(real) == real


def test_room_light_is_red_at_any_danger_reading(tmp_path, monkeypatch):
    """A single AQI reading at its danger level turns the room light red ("light": 2), while the
    room's alarm stays at attention (one signal on its own is never GET OUT for the siren)."""
    monkeypatch.setenv("HAVEN_SETTINGS", str(tmp_path / "s.json"))
    monkeypatch.setenv("HAVEN_HISTORY", str(tmp_path / "h.sqlite"))
    import haven_hub
    c = haven_hub.app.test_client()
    post = lambda m: c.post("/api/ingest", json={"device": "aqi-kids", "room": "kids_bedroom", "kind": "aqi",
                                                 "metrics": m}).get_json()
    d = haven_hub.METRICS["co2"]["danger"]
    r = post({"co2": d + 100})
    assert r["light"] == 2 and r["alarm"] == 1
    r = post({"co2": haven_hub.METRICS["co2"]["attention"] + 50})
    assert r["light"] == 1 and r["alarm"] == 1
    r = post({"co2": 450})
    assert r["light"] == 0 and r["alarm"] == 0
    r = post({"pm25": 60.0})          # PM2.5 danger 55.5 µg/m³ (smoothed from the first reading)
    assert r["light"] == 2
