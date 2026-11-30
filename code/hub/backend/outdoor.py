"""Outdoor air and weather near the site, MEASURED only and within RADIUS_KM, for the window advice.

  AirNow (EPA regulatory monitors), "Hourly Observations by Monitoring Site" (/aq/data/):
      PM2.5 (NowCast), PM10, ozone, NO2 from monitors within the radius.  Key: AIRNOW_API_KEY (free).
  PurpleAir (community sensors), API v1 /sensors:
      PM2.5 only, outdoor sensors within the radius, corrected with EPA's US-wide equation
      (Barkjohn et al. 2021, AMT 14, 4617, Eq. 10: 0.524 x PA_cf1 - 0.0862 x RH + 5.75, PA = mean of
      channels A and B), and only when channels A and B agree (difference < 5 ug/m3 or < 61 %, the
      paper's cleaning rule). Used for PM2.5 only when no AirNow monitor is in range. PM10 from
      PurpleAir is not used (no EPA correction).  Key: PURPLEAIR_API_KEY.
  Synoptic (MesoWest station networks), /v2/stations/latest:
      air temperature and relative humidity from the nearest station within the radius that
      reports each (Synoptic's own range check removes implausible values).
      Token: SYNOPTIC_TOKEN (generated from a Synoptic API key).
  NOAA MRMS (Multi-Radar Multi-Sensor), PrecipRate, from NOAA's open data on AWS (noaa-mrms-pds):
      radar precipitation rate at the surface in mm/h, a new national file every 2 minutes on a
      0.01 degree grid (about 1.1 x 0.8 km here). Rain = any rate above 0 in the site's cell or the 8
      cells around it (about 3.3 x 2.5 km, inside the radius). Units and the missing (-1) and
      no-coverage (-3) codes from NSSL's MRMS GRIB2 table. Snow counts too. No key. Each file is
      about 1.3 MB, so it is only fetched while rain could change the advice (Rain.want), every
      RAIN_EVERY_S. Needs the eccodes package (pip install eccodes) to read the GRIB2 files.

Keys go in the environment or in ~/.haven/outdoor.env (KEY=value lines). A source without a key is
skipped and said so in `errors`. Nothing older than MAX_AGE_S and nothing farther than RADIUS_KM is
used: with no recent nearby measurement the value is unknown, and the advisor never says "open a
window" without measured outdoor air.

Site: Harvard SEAS, Science and Engineering Complex, 150 Western Ave, Allston, MA
(42.3631, -71.1263, OpenStreetMap); HAVEN_LAT / HAVEN_LON override it. The site location is sent
to AirNow, PurpleAir and Synoptic with each request (not to AWS: the whole national file is read).
"""

import datetime as dt
import email.utils
import gzip
import json
import logging
import math
import os
import re
import threading
import time
import urllib.parse
import urllib.request

log = logging.getLogger("outdoor")

LAT = float(os.environ.get("HAVEN_LAT", 42.3631))
LON = float(os.environ.get("HAVEN_LON", -71.1263))
RADIUS_MI = 2.0
RADIUS_KM = RADIUS_MI * 1.609344
REFRESH_S = 15 * 60
MAX_AGE_S = 3 * 3600        # AirNow posts each hour within about an hour; older readings are not used
TIMEOUT_S = 20
CLOCK_MAX_SKEW_S = 5 * 60   # this computer's clock vs the server's: beyond this, outdoor data is refused
ENV_FILE = os.path.expanduser(os.environ.get("HAVEN_OUTDOOR_ENV", "~/.haven/outdoor.env"))
USER_AGENT = "HavenHub/2.5 (home air-quality monitor; window advice)"

AIRNOW_URL = "https://www.airnowapi.org/aq/data/"
PURPLEAIR_URL = "https://api.purpleair.com/v1/sensors"
SYNOPTIC_URL = "https://api.synopticdata.com/v2/stations/latest"
MRMS_URL = "https://noaa-mrms-pds.s3.amazonaws.com"
MRMS_PRODUCT = "PrecipRate_00.00"
RAIN_EVERY_S = 2 * 60       # MRMS makes a file every 2 minutes
RAIN_MAX_AGE_S = 10 * 60    # older radar is "rain unknown"
RAIN_WANT_S = 5 * 60        # keep checking this long after the advice last needed to know
MRMS_CELLS = 1              # the site's cell and this many cells around it (1 = 3 x 3)

# AirNow parameter -> (our key, expected unit)
AIRNOW_PARAMS = {"PM25": ("pm25", "UG/M3"), "PM10": ("pm10", "UG/M3"), "OZONE": ("o3", "PPB"), "NO2": ("no2", "PPB")}
UNIT_TEXT = {"pm25": "µg/m³", "pm10": "µg/m³", "o3": "ppb", "no2": "ppb", "temp": "°C", "rh": "%", "rain": "mm/h"}

# Poor outside: don't let that air in (AirNow / corrected units).
#   PM2.5 35 ug/m3 (EPA 24-h standard), PM10 155 ug/m3 (AQI "unhealthy for sensitive groups"),
#   ozone 70 ppb (EPA 8-h standard), NO2 100 ppb (EPA 1-h standard).
BAD = {"pm25": 35.0, "pm10": 155.0, "o3": 70.0, "no2": 100.0}
LABEL = {"pm25": "fine particles", "pm10": "dust", "o3": "ozone", "no2": "NO₂", "rain": "rain"}
# Too cold or hot to leave a window open long: open it briefly instead
BRIEF_BELOW_C, BRIEF_ABOVE_C = 5.0, 32.0

# PurpleAir channel agreement (Barkjohn et al. 2021): valid if |A-B| < 5 ug/m3 or < 61 %
PA_MAX_DIFF_UG, PA_MAX_DIFF_PCT = 5.0, 61.0


# ---------------------------------------------------------------- helpers
def keys():
    """{name: value} from the environment, then ~/.haven/outdoor.env."""
    names = ("AIRNOW_API_KEY", "PURPLEAIR_API_KEY", "SYNOPTIC_TOKEN")
    out = {n: os.environ.get(n, "").strip() for n in names}
    try:
        with open(ENV_FILE) as f:
            for line in f:
                k, _, v = line.strip().partition("=")
                if k in names and not out.get(k):
                    out[k] = v.strip().strip('"')
    except OSError:
        pass
    return {k: v for k, v in out.items() if v}


def check_clock(date_header, now=None):
    """Refuse to go on when this computer's clock disagrees with the server's (its HTTP Date header) by
    more than CLOCK_MAX_SKEW_S: every "how old is this reading" check depends on the clock. A Pi
    without internet keeps an old saved time, so this is not hypothetical."""
    if not date_header:
        return
    server = email.utils.parsedate_to_datetime(date_header).timestamp()
    skew = (now or time.time()) - server
    if abs(skew) > CLOCK_MAX_SKEW_S:
        h = abs(skew) / 3600
        size = f"{h / 24:.1f} days" if h >= 48 else f"{h:.1f} hours" if h >= 1 else f"{abs(skew) / 60:.0f} min"
        raise ValueError(f"this computer's clock is {size} {'fast' if skew > 0 else 'slow'} "
                         "(compared with the server); outdoor data not used until it is right")


def _open(url, headers, timeout):
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, **(headers or {})})
    r = urllib.request.urlopen(req, timeout=timeout)
    try:
        check_clock(r.headers.get("Date"))
        return r.read()
    finally:
        r.close()


def _get_json(url, headers=None):
    return json.loads(_open(url, {"Accept": "application/json", **(headers or {})}, TIMEOUT_S))


def distance_km(lat1, lon1, lat2, lon2):
    p = math.pi / 180
    a = (math.sin((lat2 - lat1) * p / 2) ** 2
         + math.cos(lat1 * p) * math.cos(lat2 * p) * math.sin((lon2 - lon1) * p / 2) ** 2)
    return 12742 * math.asin(math.sqrt(a))


def bbox(lat=LAT, lon=LON, km=RADIUS_KM):
    """(west, south, east, north) just around the radius."""
    dlat = km / 111.0
    dlon = km / (111.0 * math.cos(lat * math.pi / 180))
    return lon - dlon, lat - dlat, lon + dlon, lat + dlat


def _num(v):
    try:
        return float(v)
    except (TypeError, ValueError):
        return None


def _field(rec, name):
    """A field whatever its capitalisation."""
    for k, v in rec.items():
        if k.lower() == name.lower():
            return v
    return None


def _utc_epoch(s):
    """'2026-11-30T14:00' (AirNow, UTC) or ISO with offset or Z -> unix seconds."""
    if not s:
        return None
    try:
        d = dt.datetime.fromisoformat(str(s).replace("Z", "+00:00"))
    except ValueError:
        return None
    if d.tzinfo is None:
        d = d.replace(tzinfo=dt.timezone.utc)
    return d.timestamp()


def _better(cur, new):
    """Nearest first; for the same place, the latest."""
    if cur is None:
        return True
    if new["distance_km"] < cur["distance_km"] - 0.05:
        return True
    return abs(new["distance_km"] - cur["distance_km"]) <= 0.05 and new["observed"] > cur["observed"]


# ---------------------------------------------------------------- AirNow
def airnow_url(key, now, lat=LAT, lon=LON):
    end = dt.datetime.fromtimestamp(now, dt.timezone.utc)
    start = end - dt.timedelta(seconds=MAX_AGE_S)
    w, s, e, n = bbox(lat, lon)
    q = {
        "startDate": start.strftime("%Y-%m-%dT%H"), "endDate": end.strftime("%Y-%m-%dT%H"),
        "parameters": ",".join(AIRNOW_PARAMS), "BBOX": f"{w:.4f},{s:.4f},{e:.4f},{n:.4f}",
        "dataType": "B", "format": "application/json", "verbose": "1", "monitorType": "0",
        "includerawconcentrations": "1", "API_KEY": key,
    }
    return f"{AIRNOW_URL}?{urllib.parse.urlencode(q)}"


def parse_airnow(records, now, lat=LAT, lon=LON):
    """AirNow /aq/data/ records -> {key: observation} from the nearest monitor within the radius."""
    best = {}
    for rec in records or []:
        param = str(_field(rec, "Parameter") or "").upper().replace(".", "")
        if param not in AIRNOW_PARAMS:
            continue
        key, unit = AIRNOW_PARAMS[param]
        value = _num(_field(rec, "Value"))
        if value is None or value < 0:                          # -999 = no data
            continue
        observed = _utc_epoch(_field(rec, "UTC"))
        if observed is None or now - observed > MAX_AGE_S:
            continue
        slat, slon = _num(_field(rec, "Latitude")), _num(_field(rec, "Longitude"))
        if slat is None or slon is None:
            continue
        d = distance_km(lat, lon, slat, slon)
        if d > RADIUS_KM:
            continue
        raw = _num(_field(rec, "RawConcentration"))
        obs = dict(value=round(value, 1), unit=UNIT_TEXT[key], source="AirNow (EPA)",
                   method="NowCast" if key in ("pm25", "pm10") else "hourly",
                   raw_1h=raw if raw is not None and raw >= 0 else None, aqi=_field(rec, "AQI"),
                   site=_field(rec, "SiteName"), agency=_field(rec, "AgencyName"),
                   id=_field(rec, "FullAQSCode") or _field(rec, "IntlAQSCode"),
                   distance_km=round(d, 2), observed=observed)
        if _better(best.get(key), obs):
            best[key] = obs
    return best


# ---------------------------------------------------------------- PurpleAir
PA_FIELDS = ("name", "latitude", "longitude", "location_type", "last_seen", "humidity",
             "pm2.5_cf_1_a", "pm2.5_cf_1_b")


def purpleair_url(lat=LAT, lon=LON):
    w, s, e, n = bbox(lat, lon)
    q = {"fields": ",".join(PA_FIELDS), "location_type": "0", "max_age": "3600",
         "nwlng": f"{w:.4f}", "nwlat": f"{n:.4f}", "selng": f"{e:.4f}", "selat": f"{s:.4f}"}
    return f"{PURPLEAIR_URL}?{urllib.parse.urlencode(q)}"


def epa_correct(cf1_a, cf1_b, rh):
    """EPA US-wide correction (Barkjohn et al. 2021, Eq. 10), or None when the channels disagree."""
    if None in (cf1_a, cf1_b, rh) or cf1_a < 0 or cf1_b < 0:
        return None
    diff = abs(cf1_a - cf1_b)
    pct = 200.0 * diff / (cf1_a + cf1_b) if cf1_a + cf1_b > 0 else 0.0
    if not (diff < PA_MAX_DIFF_UG or pct < PA_MAX_DIFF_PCT):
        return None
    pa = (cf1_a + cf1_b) / 2
    return max(0.0, 0.524 * pa - 0.0862 * rh + 5.75)


def parse_purpleair(js, now, lat=LAT, lon=LON):
    """PurpleAir /sensors answer -> {"pm25": observation} from the nearest valid outdoor sensor."""
    fields = (js or {}).get("fields") or []
    idx = {f: i for i, f in enumerate(fields)}
    best = None
    for row in (js or {}).get("data") or []:
        g = lambda f: row[idx[f]] if f in idx and idx[f] < len(row) else None
        if g("location_type") not in (0, None):                 # 0 = outside
            continue
        seen = _num(g("last_seen"))
        if seen is None or now - seen > MAX_AGE_S:
            continue
        slat, slon = _num(g("latitude")), _num(g("longitude"))
        if slat is None or slon is None:
            continue
        d = distance_km(lat, lon, slat, slon)
        if d > RADIUS_KM:
            continue
        v = epa_correct(_num(g("pm2.5_cf_1_a")), _num(g("pm2.5_cf_1_b")), _num(g("humidity")))
        if v is None:
            continue
        obs = dict(value=round(v, 1), unit=UNIT_TEXT["pm25"], source="PurpleAir",
                   method="EPA-corrected (Barkjohn 2021)", site=g("name"), agency="PurpleAir community sensor",
                   id=f"purpleair:{g('sensor_index')}", distance_km=round(d, 2), observed=seen)
        if _better(best, obs):
            best = obs
    return {"pm25": best} if best else {}


# ---------------------------------------------------------------- Synoptic
SYN_VARS = {"air_temp": "temp", "relative_humidity": "rh"}     # rain comes from radar (MRMS)


def synoptic_url(token, lat=LAT, lon=LON):
    q = {"token": token, "radius": f"{lat:.4f},{lon:.4f},{RADIUS_MI:g}", "limit": "10",
         "within": str(int(MAX_AGE_S / 60)), "vars": ",".join(SYN_VARS), "units": "metric",
         "obtimezone": "UTC"}
    return f"{SYNOPTIC_URL}?{urllib.parse.urlencode(q)}"


def parse_synoptic(js, now, lat=LAT, lon=LON):
    """Synoptic latest -> {temp, rh} from the nearest station reporting each, within the radius."""
    best = {}
    for st in (js or {}).get("STATION") or []:
        slat, slon = _num(st.get("LATITUDE")), _num(st.get("LONGITUDE"))
        if slat is None or slon is None:
            continue
        d = distance_km(lat, lon, slat, slon)
        if d > RADIUS_KM:
            continue
        for name, ob in (st.get("OBSERVATIONS") or {}).items():
            var = name.rsplit("_value_", 1)[0]
            key = SYN_VARS.get(var)
            v = _num((ob or {}).get("value"))
            observed = _utc_epoch((ob or {}).get("date_time"))
            if key is None or v is None or observed is None or now - observed > MAX_AGE_S:
                continue
            obs = dict(value=round(v, 1), unit=UNIT_TEXT[key], source="Synoptic", method="station observation",
                       site=st.get("NAME"), agency=f"network {st.get('MNET_ID')}" if st.get("MNET_ID") else None,
                       id=st.get("STID"), distance_km=round(d, 2), observed=observed)
            if _better(best.get(key), obs):
                best[key] = obs
    return best


# ---------------------------------------------------------------- NOAA MRMS radar rain
MRMS_KEY_TIME = re.compile(r"_(\d{8})-(\d{6})\.grib2\.gz$")


def mrms_key_time(key):
    """'..._20261130-035600.grib2.gz' -> UTC epoch, or None."""
    m = MRMS_KEY_TIME.search(key or "")
    if not m:
        return None
    return dt.datetime.strptime(m.group(1) + m.group(2), "%Y%m%d%H%M%S").replace(tzinfo=dt.timezone.utc).timestamp()


def mrms_list_url(now):
    """The bucket listing of files newer than RAIN_MAX_AGE_S, from the day folder of that moment."""
    since = dt.datetime.fromtimestamp(now - RAIN_MAX_AGE_S, dt.timezone.utc)
    day = since.strftime("%Y%m%d")
    prefix = f"CONUS/{MRMS_PRODUCT}/{day}/"
    after = f"{prefix}MRMS_{MRMS_PRODUCT}_{since:%Y%m%d-%H%M%S}"
    return f"{MRMS_URL}/?{urllib.parse.urlencode({'list-type': '2', 'prefix': prefix, 'start-after': after})}"


def mrms_latest_key(listing_xml, now):
    """The newest file in a bucket listing that is no older than RAIN_MAX_AGE_S, or None."""
    keys = [k for k in re.findall(r"<Key>([^<]+)</Key>", listing_xml or "")
            if (mrms_key_time(k) or 0) >= now - RAIN_MAX_AGE_S]
    return max(keys, key=mrms_key_time) if keys else None


def read_mrms(grib, lat=LAT, lon=LON, cells=MRMS_CELLS):
    """GRIB2 bytes -> {"center", "around": [[...]], "cell_lat", "cell_lon", "valid"}: the site's cell and its
    neighbours. Needs eccodes."""
    import eccodes   # only needed here; the rest of Haven runs without it
    h = eccodes.codes_new_from_message(grib)
    try:
        g = lambda k: eccodes.codes_get(h, k)
        ni, nj = g("Ni"), g("Nj")
        lat0, lon0 = g("latitudeOfFirstGridPointInDegrees"), g("longitudeOfFirstGridPointInDegrees")
        di, dj = g("iDirectionIncrementInDegrees"), g("jDirectionIncrementInDegrees")
        valid = dt.datetime.strptime(f"{g('dataDate'):08d}{g('dataTime'):04d}", "%Y%m%d%H%M") \
            .replace(tzinfo=dt.timezone.utc).timestamp()
        values = eccodes.codes_get_values(h)
    finally:
        eccodes.codes_release(h)
    j, i = round((lat0 - lat) / dj), round((lon % 360 - lon0) / di)      # rows run north to south
    if not (cells <= j < nj - cells and cells <= i < ni - cells):
        raise ValueError("site outside the MRMS grid")
    around = [[float(values[(j + dj_) * ni + i + di_]) for di_ in range(-cells, cells + 1)]
              for dj_ in range(-cells, cells + 1)]
    return dict(center=around[cells][cells], around=around, cell_lat=lat0 - j * dj,
                cell_lon=(lon0 + i * di + 180) % 360 - 180, valid=valid)


def parse_mrms(cell, key, now, lat=LAT, lon=LON):
    """read_mrms() result -> {"rain": observation}; the value is the highest rate around the site in mm/h.
    -1 (missing) or -3 (no radar coverage) at the site itself is an error, not "dry"."""
    if cell["center"] < 0:
        raise ValueError("no radar coverage at the site" if cell["center"] <= -3 else "radar value missing at the site")
    if now - cell["valid"] > RAIN_MAX_AGE_S:
        raise ValueError("radar file too old")
    rates = [v for row in cell["around"] for v in row if v >= 0]
    top = max(rates)
    return {"rain": dict(value=round(top, 1), unit="mm/h", source="NOAA MRMS", method="radar precipitation rate (2-min)",
                         detail=f"site cell {cell['center']:g} mm/h, highest of the {len(rates)} cells around it {top:g} mm/h",
                         site=f"radar cell {cell['cell_lat']:.3f}, {cell['cell_lon']:.3f} and neighbours",
                         agency="NOAA/NSSL", id=f"cell {cell['cell_lat']:.3f},{cell['cell_lon']:.3f}",
                         file=key.rsplit("/", 1)[-1],
                         distance_km=round(distance_km(lat, lon, cell["cell_lat"], cell["cell_lon"]), 2),
                         observed=cell["valid"])}


def _get_text(url):
    return _open(url, None, TIMEOUT_S).decode()


def _get_bytes(url):
    return _open(url, None, 60)


def fetch_rain(now=None, get_text=_get_text, get_bytes=_get_bytes, read=read_mrms):
    """The latest MRMS rain rate around the site -> {"at", "obs": {"rain": ...}, "errors": [...]}."""
    now = now or time.time()
    try:
        key = mrms_latest_key(get_text(mrms_list_url(now)), now)
        if key is None:
            raise ValueError("no radar file in the last 10 minutes")
        cell = read(gzip.decompress(get_bytes(f"{MRMS_URL}/{key}")))
        return {"at": now, "obs": parse_mrms(cell, key, now), "errors": []}
    except ImportError:
        return {"at": now, "obs": {}, "errors": ["MRMS rain: eccodes not installed (pip install eccodes)"]}
    except Exception as e:
        return {"at": now, "obs": {}, "errors": [f"MRMS rain: {e}"]}


def raining(o):
    """True / False from the radar, or None when rain is not known."""
    v = value(o, "rain")
    return None if v is None else v > 0


# ---------------------------------------------------------------- all together
def fetch(now=None, key_map=None, get=None):
    """All sources -> {"at", "obs": {key: observation}, "errors": [...]}. `get` is for tests."""
    now = now or time.time()
    get = get or _get_json
    k = keys() if key_map is None else key_map
    obs, errors = {}, []
    if k.get("AIRNOW_API_KEY"):
        try:
            obs.update(parse_airnow(get(airnow_url(k["AIRNOW_API_KEY"], now)), now))
        except Exception as e:
            errors.append(f"AirNow: {e}")
    else:
        errors.append("AirNow: no AIRNOW_API_KEY")
    if "pm25" not in obs:                     # regulatory monitor first; community sensor fills the gap
        if k.get("PURPLEAIR_API_KEY"):
            try:
                obs.update(parse_purpleair(get(purpleair_url(), headers={"X-API-Key": k["PURPLEAIR_API_KEY"]}), now))
            except Exception as e:
                errors.append(f"PurpleAir: {e}")
        else:
            errors.append("PurpleAir: no PURPLEAIR_API_KEY")
    if k.get("SYNOPTIC_TOKEN"):
        try:
            obs.update(parse_synoptic(get(synoptic_url(k["SYNOPTIC_TOKEN"])), now))
        except Exception as e:
            errors.append(f"Synoptic: {e}")
    else:
        errors.append("Synoptic: no SYNOPTIC_TOKEN")
    for key in ("pm25", "no2", "temp", "rh"):      # ozone and PM10: used if a monitor in range has them, not needed
        if key not in obs:
            errors.append(f"no {key} measured within {RADIUS_MI:g} miles")
    return {"at": now, "obs": obs, "errors": errors}


def value(o, key):
    """A plain number from an outdoor reading, or None."""
    ob = ((o or {}).get("obs") or {}).get(key)
    return None if ob is None else ob["value"]


def has_air(o):
    """True when at least one measured outdoor pollutant is available."""
    return any(value(o, k) is not None for k in ("pm25", "pm10", "o3", "no2"))


def bad_reasons(o):
    """Which outdoor pollutants are poor right now: [(key, value, limit)]."""
    return [(k, value(o, k), lim) for k, lim in BAD.items() if isinstance(value(o, k), (int, float)) and value(o, k) >= lim]


def describe(o, key):
    """'48 µg/m³ (Boston - Kenmore Sq, 2.9 km, 2 PM)': a value with where and when it was measured."""
    ob = ((o or {}).get("obs") or {}).get(key)
    if ob is None:
        return None
    when = time.strftime("%I %p", time.localtime(ob["observed"])).lstrip("0") if ob.get("observed") else "?"
    if key == "temp":   # stored and compared in °C (as measured); shown in °F on the hub
        shown = f"{c_to_f(ob['value']):.0f} °F"
    else:
        shown = f"{ob['value']:g} {UNIT_TEXT.get(key, ob.get('unit', ''))}"
    return f"{shown} ({ob.get('site') or ob.get('source')}, {ob.get('distance_km')} km, {when})"


def c_to_f(c):
    return c * 9 / 5 + 32


def sources(o):
    """Where each outdoor value came from (stored with every advice change, for the audit trail)."""
    keep = ("value", "unit", "source", "method", "site", "agency", "id", "distance_km", "observed", "file", "detail")
    return {k: {f: ob.get(f) for f in keep} for k, ob in ((o or {}).get("obs") or {}).items()}


class Rain:
    """Keeps the radar rain rate fresh, but only downloads while someone needs it (want())."""

    def __init__(self, fetch_fn=fetch_rain, on_reading=None):
        self.fetch_fn = fetch_fn
        self.on_reading = on_reading
        self.latest = None
        self.error = None
        self.wanted_until = 0.0
        self.last_try = 0.0
        self._started = False

    def want(self, now=None):
        self.wanted_until = (now or time.time()) + RAIN_WANT_S

    def refresh(self, now=None):
        now = now or time.time()
        self.last_try = now
        r = self.fetch_fn(now)
        if r.get("obs"):
            self.latest = r
            if self.on_reading:
                self.on_reading(r)
        self.error = "; ".join(r.get("errors") or []) or None

    def get(self, now=None):
        """{"rain": observation} if the radar reading is recent, else {}."""
        now = now or time.time()
        ob = ((self.latest or {}).get("obs") or {}).get("rain")
        return {"rain": ob} if ob and now - ob["observed"] <= RAIN_MAX_AGE_S else {}

    def start(self):
        if self._started:
            return
        self._started = True

        def loop():
            while True:
                now = time.time()
                if now < self.wanted_until and now - self.last_try >= RAIN_EVERY_S:
                    try:
                        self.refresh(now)
                    except Exception as e:
                        self.error = f"MRMS rain: {e}"
                time.sleep(10)

        threading.Thread(target=loop, daemon=True, name="rain").start()


class Outdoor:
    """Keeps the latest outdoor reading fresh in the background (and the radar rain, on demand)."""

    def __init__(self, fetch_fn=fetch, on_reading=None, rain=None):
        self.fetch_fn = fetch_fn
        self.on_reading = on_reading      # called with each new reading (the hub stores it in history)
        self.rain = rain or Rain(on_reading=on_reading)
        self.latest = None
        self.air_error = None
        self._started = False

    @property
    def error(self):
        return "; ".join(e for e in (self.air_error, self.rain.error) if e) or None

    def want_rain(self, now=None):
        self.rain.want(now)

    def refresh(self, now=None):
        try:
            r = self.fetch_fn(now or time.time())
            self.latest = r
            self.air_error = "; ".join(r.get("errors") or []) or None
            if self.on_reading and r.get("obs"):
                self.on_reading(r)
        except Exception as e:     # no internet ...
            self.air_error = str(e)
            log.warning("outdoor: %s", e)

    def get(self, now=None):
        """The latest reading with only observations younger than MAX_AGE_S, or None if none are."""
        now = now or time.time()
        fresh = {k: ob for k, ob in ((self.latest or {}).get("obs") or {}).items()
                 if ob.get("observed") and now - ob["observed"] <= (RAIN_MAX_AGE_S if k == "rain" else MAX_AGE_S)}
        fresh.update(self.rain.get(now))
        return {**(self.latest or {"at": now}), "obs": fresh} if fresh else None

    def start(self):
        if self._started:
            return
        self._started = True
        self.rain.start()

        def loop():
            while True:
                self.refresh()
                time.sleep(REFRESH_S)

        threading.Thread(target=loop, daemon=True, name="outdoor").start()
