"""Reading the window from the indoor sensors: did air change as if a window opened, and is the
pollution coming in from outside or made inside?  Measured data only; nothing here is simulated.

The opening found here is a sign, not a fact: the screens say "Airflow change: check for an open
window". Only a person (or later a contact sensor) confirms a window is open.

1. A window opening. Fresh air pushes CO2 down towards outdoor air much faster than it falls
   with the windows shut (a closed room changes its air ~0.2-1 times an hour, an open window
   ~3-20). The same CO2 tracer-gas decay as ventilation.py, over the last few minutes. And the
   room's temperature heads towards the outdoor temperature (from outdoor.py).

2. Where the pollution comes from:
   - from outside: ONLY when a window is confirmed open, a measured outdoor value (outdoor.py,
     within 2 miles) is higher than indoors, and PM2.5 or PM10 rose GRADUALLY since it opened, with
     no jump in chemical fumes (VOC) and no warming;
   - made inside: a sudden jump, or one that comes with VOC or warmth (cooking, sprays);
   - otherwise unknown. The NOx sensor gives a relative index, not NO2, so it is not compared
     with outdoor NO2.

3. Across rooms: the room with the open window rises first, the others a few minutes later.
   ventilation.lagged_link needs 6 h of overlap, too long here, so this compares the minute
   each room's rise began (its onset) over the last WINDOW_MIN minutes.
"""

import math

import numpy as np

import outdoor as outdoor_mod
from ventilation import minute_series

WINDOW_MIN = 30                 # look at the last 30 minutes
METRICS = ("co2", "temp", "rh", "pm25", "pm10", "nox", "voc")

# 1. Opening
OPEN_SPAN_MIN = 10              # judge the CO2 fall over 10 minutes
OPEN_ACH = 3.0                  # faster than this (air changes / hour) = a window, not leakage
OPEN_MIN_EXCESS = 100.0         # CO2 must start at least this far above outdoor to judge the fall
OUTDOOR_CO2 = 420.0             # used when ventilation.py has no figure yet
TEMP_GAP_MIN = 5.0              # inside and outside must differ this much (deg C) ...
TEMP_TOWARD = 0.8               # ... and the room moves this much towards outside in OPEN_SPAN_MIN

# 2. Source. A rise smaller than this is noise (ug/m3).
RISE_MIN = {"pm25": 5.0, "pm10": 10.0}
SPIKE_SHARE = 0.5               # one minute holds more than half the rise = a jump, not drift
VOC_JUMP = 60.0                 # VOC index points: fumes made inside came with it
WARM_UP = 1.0                   # deg C warmer since the opening: cooking, not outside air
OUTDOOR_KEY = {"pm25": "pm25", "pm10": "pm10"}
UNIT = "µg/m³"


def recent(store, room, now, minutes=WINDOW_MIN):
    """{metric: per-minute medians over the last `minutes` (NaN where missing)}."""
    since = now - minutes * 60
    return {m: minute_series(store, room, m, since, now) for m in METRICS}


def _med(a):
    a = a[np.isfinite(a)]
    return float(np.median(a)) if a.size else None


def detect_opening(s, outdoor, outdoor_co2=None, span=OPEN_SPAN_MIN):
    """An opening in this stretch: dict(index, how=[...], ach) or None. `index` is the minute it
    began (the CO2 peak before the fast fall, or the start of the temperature swing)."""
    c_out = outdoor_co2 or OUTDOOR_CO2
    co2, temp = s["co2"], s["temp"]
    n = len(co2)
    found = None
    for i in range(span, n):
        a, b = co2[i - span], co2[i]
        if np.isfinite(a) and np.isfinite(b) and a - c_out >= OPEN_MIN_EXCESS and b - c_out > 0:
            ach = math.log((a - c_out) / (b - c_out)) / (span / 60.0)
            if ach >= OPEN_ACH:
                # the peak just before this fall (not the highest point of the whole stretch: on a
                # flat, noisy plateau that can be half an hour earlier)
                lo = max(0, i - span - 5)
                seg = co2[lo: i + 1]
                if np.isfinite(seg).any():
                    top = float(np.nanmax(seg))
                    near = np.where(np.isfinite(seg) & (seg >= top - max(20.0, 0.03 * (top - c_out))))[0]
                    start = lo + int(near[-1])      # the last point of the plateau: where the fall began
                else:
                    start = i - span
                found = dict(index=start, how=["co2_fall"], ach=round(ach, 1))
                break
    t_out = outdoor_mod.value(outdoor, "temp")
    if t_out is not None:
        for i in range(span, n):
            a, b = temp[i - span], temp[i]
            if not (np.isfinite(a) and np.isfinite(b)) or abs(a - t_out) < TEMP_GAP_MIN:
                continue
            toward = (a - b) if a > t_out else (b - a)
            if toward >= TEMP_TOWARD:
                if found:
                    found["how"].append("temp_toward_outside")
                else:
                    found = dict(index=i - span, how=["temp_toward_outside"], ach=None)
                break
    return found


def attribute(s, opened_index, outdoor, confirmed=False):
    """{metric: dict(verdict="outside"|"inside"|"unknown", base, now, rise, unit, why)} for each
    pollutant that rose since `opened_index` (None = judge from the start of the stretch).
    "outside" needs `confirmed` (a window someone marked open) and a measured outdoor value."""
    i0 = opened_index if opened_index is not None else 0
    out = {}
    voc_rise = _rise(s["voc"], i0)
    temp_rise = _rise(s["temp"], i0)
    for m, min_rise in RISE_MIN.items():
        a = s[m]
        base = _med(a[max(0, i0 - 3): i0 + 1])
        now = _med(a[-3:])
        if base is None or now is None or now - base < min_rise:
            continue
        rise = now - base
        steps = np.diff(a[i0:])
        steps = steps[np.isfinite(steps)]
        spike = bool(steps.size) and float(steps.max()) > SPIKE_SHARE * rise
        o = outdoor_mod.value(outdoor, OUTDOOR_KEY[m])
        if spike or (voc_rise or 0) >= VOC_JUMP or (temp_rise or 0) >= WARM_UP:
            verdict = "inside"
            why = "sudden jump" if spike else ("came with chemical fumes" if (voc_rise or 0) >= VOC_JUMP
                                                 else "came with warmth")
        elif confirmed and opened_index is not None and o is not None and o > base:
            verdict = "outside"
            why = f"rose gradually after the window was opened; {outdoor_mod.describe(outdoor, OUTDOOR_KEY[m])} outside"
        else:
            verdict, why = "unknown", "no clear source"
        out[m] = dict(verdict=verdict, base=round(base, 1), now=round(now, 1), rise=round(rise, 1), unit=UNIT, why=why)
    return out


def _rise(a, i0):
    base, now = _med(a[max(0, i0 - 3): i0 + 1]), _med(a[-3:])
    return None if base is None or now is None else now - base


def onset(a, min_rise):
    """Minute index where this series' latest rise began (crossed half-way), or None."""
    base, top = _med(a[:3]), _med(a[-3:])
    if base is None or top is None or top - base < min_rise:
        return None
    half = base + (top - base) / 2
    idx = np.where(np.isfinite(a) & (a >= half))[0]
    return int(idx[0]) if idx.size else None


def spread(series_by_room, metric):
    """[(room, onset minute)] earliest first, for rooms where `metric` rose. The first room is
    where it came in; the others are minutes behind it."""
    found = [(r, onset(s[metric], RISE_MIN[metric])) for r, s in series_by_room.items()]
    found = [(r, i) for r, i in found if i is not None]
    return sorted(found, key=lambda x: x[1])
