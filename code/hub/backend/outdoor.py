"""Outdoor air at the site, from Open-Meteo (free, no API key), for the window advice.

Every REFRESH_S the hub asks Open-Meteo for the current outdoor PM2.5, PM10, ozone, NO2 and
US AQI (air-quality API) and the temperature, humidity and rain (weather API). The Pi gets
internet through its USB Wi-Fi uplink (wlan1). With no answer for STALE_S the outdoor air
counts as unknown, and the advisor then never says "open the window".

Site: Harvard University, Cambridge, MA. HAVEN_LAT / HAVEN_LON override it.
Open-Meteo's air quality is a model (CAMS), about 10-25 km grid: a neighbourhood figure, not
the street outside the window.
"""

import json
import logging
import os
import threading
import time
import urllib.parse
import urllib.request

log = logging.getLogger("outdoor")

LAT = float(os.environ.get("HAVEN_LAT", 42.374))
LON = float(os.environ.get("HAVEN_LON", -71.118))
REFRESH_S = 15 * 60
STALE_S = 60 * 60          # older than this = unknown
TIMEOUT_S = 15

AQ_URL = "https://air-quality-api.open-meteo.com/v1/air-quality"
WX_URL = "https://api.open-meteo.com/v1/forecast"
AQ_FIELDS = {"pm2_5": "pm25", "pm10": "pm10", "ozone": "o3", "nitrogen_dioxide": "no2", "us_aqi": "us_aqi"}
WX_FIELDS = {"temperature_2m": "temp", "relative_humidity_2m": "rh", "precipitation": "rain_mm"}

# "Bad outside": don't let that air in. Units as Open-Meteo gives them (ug/m3).
#   PM2.5 35 (EPA 24-h standard; wildfire smoke shows up here), PM10 155 (AQI "unhealthy for
#   sensitive groups"), ozone 137 ug/m3 = 70 ppb (EPA 8-h standard), NO2 188 ug/m3 = 100 ppb
#   (EPA 1-h standard).
BAD = {"pm25": 35.0, "pm10": 155.0, "o3": 137.0, "no2": 188.0}
LABEL = {"pm25": "fine particles", "pm10": "dust", "o3": "ozone", "no2": "traffic fumes (NO2)"}
# Too cold or hot to leave a window open long: open it briefly instead
BRIEF_BELOW_C, BRIEF_ABOVE_C = 5.0, 32.0


def _get(url, fields):
    q = urllib.parse.urlencode({"latitude": LAT, "longitude": LON, "current": ",".join(fields),
                                "timezone": "auto"})
    with urllib.request.urlopen(f"{url}?{q}", timeout=TIMEOUT_S) as r:
        return json.loads(r.read())


def parse(aq_json, wx_json, now):
    """Open-Meteo's two answers -> {pm25, pm10, o3, no2, us_aqi, temp, rh, rain_mm, at}."""
    out = {"at": now}
    for js, fields in ((aq_json, AQ_FIELDS), (wx_json, WX_FIELDS)):
        cur = (js or {}).get("current") or {}
        for src, key in fields.items():
            v = cur.get(src)
            out[key] = float(v) if isinstance(v, (int, float)) else None
    return out


def fetch(now=None):
    now = now or time.time()
    return parse(_get(AQ_URL, AQ_FIELDS), _get(WX_URL, WX_FIELDS), now)


def bad_reasons(o):
    """Which outdoor pollutants are too high right now: [(key, value, limit)]."""
    return [(k, o[k], lim) for k, lim in BAD.items() if isinstance(o.get(k), (int, float)) and o[k] >= lim]


class Outdoor:
    """Keeps the latest outdoor reading fresh in the background."""

    def __init__(self, fetch_fn=fetch):
        self.fetch_fn = fetch_fn
        self.latest = None
        self.error = None
        self._started = False

    def refresh(self, now=None):
        try:
            self.latest = self.fetch_fn(now or time.time())
            self.error = None
        except Exception as e:     # no internet, Open-Meteo down ...
            self.error = str(e)
            log.warning("outdoor air: %s", e)

    def get(self, now=None):
        """The latest reading, or None when there is none or it is older than STALE_S."""
        now = now or time.time()
        if not self.latest or now - self.latest["at"] > STALE_S:
            return None
        return self.latest

    def start(self):
        if self._started:
            return
        self._started = True

        def loop():
            while True:
                self.refresh()
                time.sleep(REFRESH_S)

        threading.Thread(target=loop, daemon=True, name="outdoor").start()
