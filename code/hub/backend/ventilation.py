"""How air moves through the home, worked out from the readings the birds already take.

1. Fresh-air rate per room (air changes per hour). People breathe out CO2; when they leave a
   room, its CO2 falls back towards outdoor air at a rate set by how fast fresh air replaces the
   room's air. Fitting that fall (C - C_out = (C0 - C_out) e^(-ACH t)) gives the air changes per
   hour: the CO2 tracer-gas decay method (the idea behind ASTM E741), with the household's own
   breath as the tracer. If someone stayed in the room the fall is slower, so the figure is then
   a lower bound.

2. Which way air moves between rooms. When CO2, fine particles or chemical fumes rise in one
   room and the same rise shows up in another a few minutes later, air is carrying it from the
   first to the second. For each pair of rooms this finds the delay at which their changes match
   best (cross-correlation of minute-by-minute changes).

Only measured data: a room without a clear CO2 fall, or a pair without a clear match, gets no
figure. Outdoor CO2 is not measured, so the lowest CO2 any room reached in the last 7 days
(kept between 380 and 480 ppm) stands in for it.
"""

import json
import logging
import math
import threading
import time

import numpy as np

log = logging.getLogger("ventilation")

WINDOW_H = 24              # look at the last 24 hours
OUTDOOR_DAYS = 7
OUTDOOR_RANGE = (380.0, 480.0)
DECAY_MIN_RISE = 150.0     # ppm above outdoor at the start of a fall
DECAY_END_RISE = 40.0      # stop the fit when this close to outdoor
DECAY_MIN_MIN = 20         # a fall must last at least this many minutes
DECAY_MIN_R2 = 0.9         # and fit the exponential this well
ACH_RANGE = (0.05, 20.0)   # outside this it is not a believable fresh-air rate
LAG_METRICS = ("co2", "pm25", "voc")
LAG_MAX_MIN = 30
LAG_MIN_MIN = 2            # changes within 2 minutes of each other: no direction
LAG_MIN_R = 0.6
LAG_MIN_OVERLAP_MIN = 6 * 60
REFRESH_S = 300


def minute_series(store, room, metric, since, until):
    """Minute medians of one metric in one room: (minute index array, values) with gaps as NaN."""
    with store.lock:
        rows = store.db.execute("select ts, metrics from readings where room = ? and ts >= ? and ts <= ? order by ts",
                                (room, since, until)).fetchall()
    n = int((until - since) // 60) + 1
    buckets = [[] for _ in range(n)]
    for ts, m in rows:
        v = json.loads(m).get(metric)
        if isinstance(v, (int, float)) and math.isfinite(v):
            buckets[min(n - 1, int((ts - since) // 60))].append(v)
    return np.array([float(np.median(b)) if b else np.nan for b in buckets])


def outdoor_co2(store, rooms, now):
    lows = []
    since = now - OUTDOOR_DAYS * 86400
    for r in rooms:
        s = minute_series(store, r, "co2", since, now)
        s = s[np.isfinite(s)]
        if s.size:
            lows.append(float(np.percentile(s, 2)))
    if not lows:
        return None
    return float(min(max(min(lows), OUTDOOR_RANGE[0]), OUTDOOR_RANGE[1]))


def latest_decay(series, since, c_out):
    """The most recent clear CO2 fall: dict(ach, r2, start, end, peak) or None."""
    s = series
    n = len(s)
    best = None
    i = n - 1
    while i > DECAY_MIN_MIN:
        # walk back to the end of a falling stretch, then to its start (a local peak)
        if not np.isfinite(s[i]):
            i -= 1
            continue
        end = i
        j = i
        while j > 0 and np.isfinite(s[j - 1]) and s[j - 1] >= s[j] - 8:   # allow 8 ppm of noise
            j -= 1
        start = int(np.nanargmax(s[j:end + 1])) + j
        if end - start >= DECAY_MIN_MIN and s[start] - c_out >= DECAY_MIN_RISE:
            seg = np.arange(start, end + 1)
            y = s[seg] - c_out
            ok = np.isfinite(y) & (y > DECAY_END_RISE)
            if ok.sum() >= DECAY_MIN_MIN:
                t = (seg[ok] - start) / 60.0           # hours
                ly = np.log(y[ok])
                slope, icpt = np.polyfit(t, ly, 1)
                pred = icpt + slope * t
                ss = float(((ly - ly.mean()) ** 2).sum())
                r2 = 1 - float(((ly - pred) ** 2).sum()) / ss if ss > 0 else 0.0
                ach = -slope
                if r2 >= DECAY_MIN_R2 and ACH_RANGE[0] <= ach <= ACH_RANGE[1]:
                    best = dict(ach=round(float(ach), 2), r2=round(r2, 3), start=since + start * 60,
                                end=since + end * 60, peak=round(float(s[start])), outdoor=round(c_out))
                    break
        i = j - 1
    return best


def lagged_link(a, b):
    """(lag minutes, r) at which b's changes best follow a's (positive lag: a leads), or None."""
    da, db = np.diff(a), np.diff(b)
    ok = np.isfinite(da) & np.isfinite(db)
    if ok.sum() < LAG_MIN_OVERLAP_MIN or np.nanstd(da[ok]) == 0 or np.nanstd(db[ok]) == 0:
        return None
    best = (0, 0.0)
    for lag in range(-LAG_MAX_MIN, LAG_MAX_MIN + 1):
        if lag >= 0:
            x, y = da[: len(da) - lag], db[lag:]
        else:
            x, y = da[-lag:], db[: len(db) + lag]
        m = np.isfinite(x) & np.isfinite(y)
        if m.sum() < LAG_MIN_OVERLAP_MIN:
            continue
        xs, ys = x[m], y[m]
        if xs.std() == 0 or ys.std() == 0:
            continue
        r = float(np.corrcoef(xs, ys)[0, 1])
        if r > best[1]:
            best = (lag, r)
    return best if best[1] >= LAG_MIN_R else None


def analyse(store, rooms, now=None):
    """{room: {"ach": {...} or None, "from": [{"room", "lag_min", "r", "metric"}]}} plus outdoor."""
    now = now or time.time()
    since = now - WINDOW_H * 3600
    c_out = outdoor_co2(store, rooms, now)
    out = {r: {"ach": None, "from": []} for r in rooms}
    series = {}
    for r in rooms:
        for m in LAG_METRICS:
            series[(r, m)] = minute_series(store, r, m, since, now)
        if c_out is not None:
            out[r]["ach"] = latest_decay(series[(r, "co2")], since, c_out)
    for i, a in enumerate(rooms):
        for b in rooms[i + 1:]:
            found = None
            for m in LAG_METRICS:
                link = lagged_link(series[(a, m)], series[(b, m)])
                if link and abs(link[0]) >= LAG_MIN_MIN and (found is None or link[1] > found[2]):
                    found = (m, link[0], link[1])
            if found:
                m, lag, r = found
                src, dst = (a, b) if lag > 0 else (b, a)
                out[dst]["from"].append(dict(room=src, lag_min=abs(lag), r=round(r, 2), metric=m))
    return dict(rooms=out, outdoor_co2=c_out, at=now)


class Ventilation:
    """Keeps the analysis fresh in the background (every REFRESH_S)."""

    def __init__(self, store, rooms_fn):
        self.store, self.rooms_fn = store, rooms_fn
        self.result = {"rooms": {}, "outdoor_co2": None, "at": None}
        self._started = False

    def start(self):
        if self._started:
            return
        self._started = True
        threading.Thread(target=self._loop, daemon=True, name="ventilation").start()

    def _loop(self):
        while True:
            try:
                self.result = analyse(self.store, list(self.rooms_fn()))
            except Exception:
                log.exception("ventilation analysis failed")
            time.sleep(REFRESH_S)

    def room(self, room_id):
        r = self.result["rooms"].get(room_id)
        if not r:
            return None
        return dict(ach=r["ach"], air_from=r["from"], outdoor_co2=self.result["outdoor_co2"], at=self.result["at"])
