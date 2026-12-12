"""Window advice per room, from measured data only, with the reasons and an audit trail.

Combines the outdoor air measured within 2 miles (outdoor.py) with the indoor sensors
(window_infer.py):

  | Advice       | Message                                   | When                                         |
  |--------------|-------------------------------------------|----------------------------------------------|
  | open         | Open a window                             | indoor stuffy/fumes/humid/smoky, outdoor air |
  |              |                                           | measured and cleaner, radar shows no rain    |
  | open_brief   | Open a window for 10 min                  | same, below 5 C or above 32 C outside        |
  | keep_closed  | Keep windows closed                       | indoor needs air, outdoor air measured poor  |
  | check_window | Airflow change: check for an open window  | the sensors show air changing as if a window |
  |              |                                           | opened (not confirmed)                       |
  | close        | Close the window                          | a window someone marked open, and outdoor    |
  |              |                                           | air is poor, pollution is coming in, or the  |
  |              |                                           | radar shows rain                             |
  | none         |                                           | anything else, a gas alarm, or no outdoor air|

- A window counts as open only when someone says so (POST /api/window/<room>; a contact sensor
  could later). The sensors' guess only ever gives "check for an open window".
- A new conclusion must hold HOLD_S (10 min) before the advice changes; "close" and
  "check_window" need SHORT_HOLD_S (2 min). During any gas alarm the advice steps aside at once.
- Rain (NOAA MRMS radar, outdoor.py) errs towards a closed window: rain, or rain not known, means
  no "open"; rain with a window marked open means "close". Exception: when the room's air is at
  the danger level (CO2, VOC or PM2.5 at the hub's Danger limit), fresh air wins over rain.
- Every change of advice is logged (event "window_advice", with the reasons and where each
  outdoor value came from); every "open"/"closed" from a person is logged (event "window").
"""

import logging
import math
import threading
import time

import outdoor as outdoor_mod
import window_infer as wi

log = logging.getLogger("window")

REFRESH_S = 60
HOLD_S = 10 * 60
SHORT_HOLD_S = 2 * 60
SHORT = ("close", "check_window")
CHECK_MAX_S = 30 * 60           # "check for an open window" is shown for at most this long per sign
MANUAL_MAX_S = 6 * 3600         # "I opened / closed it" holds this long

# Indoor needs: the Elevated levels of the hub's METRICS (passed in by haven_hub; these are only
# the fallback for tests and must match docs/air_quality_thresholds.md)
NEED_DEFAULT = {"co2": 1000.0, "voc": 250.0, "rh": 60.0, "pm25": 35.0}
# Danger inside: fresh air wins over rain (the hub's Danger levels; fallback for tests)
DANGER_DEFAULT = {"co2": 5000.0, "voc": 400.0, "pm25": 55.5}
NEED_TEXT = {"co2": "stuffy (CO₂ {v:.0f} ppm)", "voc": "chemical fumes (VOC index {v:.0f})",
             "rh": "humid ({v:.0f} %)", "pm25": "smoky (PM2.5 {v:.0f} µg/m³)"}
GAS_METRICS = ("co", "ch4_lel", "plume")
TEXT = {
    "open": "Open a window",
    "open_brief": "Open a window for 10 min",
    "keep_closed": "Keep windows closed",
    "check_window": "Airflow change: check for an open window",
    "close": "Close the window",
    "none": "",
}


def abs_humidity(t_c, rh):
    """Water in the air, g/m3 (Magnus formula)."""
    return 6.112 * math.exp(17.67 * t_c / (t_c + 243.5)) * rh * 2.1674 / (273.15 + t_c)


def gas_alarm(state):
    """True while any room is alarming because of gas (CO, methane or a plume)."""
    for r in (state or {}).get("rooms", []):
        if r.get("alarm", 0) >= 2 or (r.get("alarm", 0) >= 1 and r.get("worst_metric") in GAS_METRICS):
            return True
    return False


def indoor_needs(s, out, sources, need):
    """[(metric, value)] that call for fresh air in this room right now."""
    needs = []
    for m, lim in need.items():
        v = wi._med(s[m][-5:])
        if v is None or v < lim:
            continue
        if m == "rh":
            t, t_out, rh_out = wi._med(s["temp"][-5:]), outdoor_mod.value(out, "temp"), outdoor_mod.value(out, "rh")
            if None in (t, t_out, rh_out) or abs_humidity(t_out, rh_out) >= abs_humidity(t, v):
                continue                    # outdoor air not measured, or no drier: opening won't help
        if m == "pm25" and sources.get("pm25", {}).get("verdict") == "outside":
            continue
        needs.append((m, v))
    return needs


def indoor_danger(s, danger):
    """[(metric, value)] at the hub's Danger level in this room right now."""
    out = []
    for m, lim in (danger or {}).items():
        v = wi._med(s[m][-5:]) if m in s else None
        if lim is not None and v is not None and v >= lim:
            out.append((m, v))
    return out


def rain_text(out):
    return f"raining outside: {outdoor_mod.describe(out, 'rain')}"


def decide(s, out, confirmed_open, possible, sources, need, spread_info=None, danger=None):
    """The advice for one room right now (before the hold): (advice, [reasons])."""
    toxic = indoor_danger(s, danger if danger is not None else DANGER_DEFAULT)
    toxic_text = ", ".join(NEED_TEXT[m].format(v=v) for m, v in toxic if m in NEED_TEXT) + " inside, at the danger level"
    rain = outdoor_mod.raining(out)
    if confirmed_open:
        reasons = []
        for k, v, _ in outdoor_mod.bad_reasons(out):
            reasons.append(f"{outdoor_mod.LABEL[k]} high outside: {outdoor_mod.describe(out, k)}")
        for m, d in sources.items():
            if d["verdict"] == "outside":
                reasons.append(f"{outdoor_mod.LABEL[m]} coming in from outside ({d['base']:g} to {d['now']:g} {d['unit']}; {d['why']})")
        if rain and not toxic:
            reasons.append(rain_text(out))
        if reasons:
            if spread_info:
                reasons.append(spread_info)
            return "close", reasons
        if rain and toxic:
            return "none", [rain_text(out) + "; " + toxic_text + ", so keep it open"]
        return "none", []
    needs = indoor_needs(s, out, sources, need)
    if needs and out is not None and outdoor_mod.has_air(out):
        bad = outdoor_mod.bad_reasons(out)
        if bad:
            return "keep_closed", [f"{outdoor_mod.LABEL[k]} high outside: {outdoor_mod.describe(out, k)}" for k, _, _ in bad] \
                + ["use a fan or air purifier instead"]
        pm_in, pm_out = wi._med(s["pm25"][-5:]), outdoor_mod.value(out, "pm25")
        if any(m == "pm25" for m, _ in needs) and pm_out is not None and pm_in is not None and pm_out >= pm_in:
            return "keep_closed", [f"fine particles no lower outside: {outdoor_mod.describe(out, 'pm25')}"]
        rain_note = []
        if rain is not False:
            if not toxic:
                return "none", [rain_text(out) if rain else "rain not known (no radar reading in the last 10 min)"]
            rain_note = [(rain_text(out) if rain else "rain not known") + "; " + toxic_text]
        reasons = [NEED_TEXT[m].format(v=v) for m, v in needs]
        reasons += [f"{outdoor_mod.LABEL[k]} outside: {outdoor_mod.describe(out, k)}"
                    for k in ("pm25", "o3", "no2", "pm10") if outdoor_mod.value(out, k) is not None]
        t = outdoor_mod.value(out, "temp")
        if t is not None and (t < outdoor_mod.BRIEF_BELOW_C or t > outdoor_mod.BRIEF_ABOVE_C):
            hot_cold = "cold" if t < outdoor_mod.BRIEF_BELOW_C else "hot"
            return "open_brief", reasons + [f"{hot_cold} outside: {outdoor_mod.describe(out, 'temp')}"] + rain_note
        return "open", reasons + rain_note
    if possible:
        how = {"co2_fall": "CO₂ fell fast", "temp_toward_outside": "temperature moved towards outside"}
        return "check_window", [" and ".join(how.get(h, h) for h in possible["how"]) + " (not confirmed)"]
    if needs:
        return "none", ["outdoor air not measured within 2 miles"]
    return "none", []


class WindowAdvisor:
    """Works out every room's advice each minute in the background.

    store: store.Store; rooms_fn() -> room ids; state_fn() -> the /api/state dict (for alarms);
    outdoor: outdoor.Outdoor; outdoor_co2_fn() -> ventilation.py's outdoor CO2 figure or None;
    need: indoor Elevated levels; danger: indoor Danger levels (fresh air wins over rain);
    emit(kind, **data): the hub's event log."""

    def __init__(self, store, rooms_fn, state_fn, outdoor=None, outdoor_co2_fn=lambda: None,
                 need=None, emit=None, danger=None):
        self.store, self.rooms_fn, self.state_fn = store, rooms_fn, state_fn
        self.outdoor = outdoor or outdoor_mod.Outdoor()
        self.outdoor_co2_fn = outdoor_co2_fn
        self.need = dict(need or NEED_DEFAULT)
        self.danger = dict(danger or DANGER_DEFAULT)
        self.emit = emit or (lambda kind, **data: None)
        self.manual = {}        # room -> {"open": bool, "at": t}
        self.signs = {}         # room -> {"at", "how", "ach"}: the latest airflow change (unconfirmed)
        self.shown = {}         # room -> advice dict on screen
        self.pending = {}       # room -> (advice, since) waiting out the hold
        self.lock = threading.Lock()
        self._started = False

    # ---- whether a window is open ----
    def set_manual(self, room, is_open, by="hub", now=None):
        now = now or time.time()
        with self.lock:
            if is_open is None:
                self.manual.pop(room, None)
            else:
                self.manual[room] = {"open": bool(is_open), "at": now}
                self.signs.pop(room, None)
            if room in self.shown:      # show the mark at once; the advice follows on the next pass
                self.shown[room]["window"] = (
                    {"open": bool(is_open), "source": "manual", "since": now} if is_open is not None
                    else {"open": False, "source": None, "since": None})
                if is_open is not None:
                    self.shown[room]["possible_opening"] = None
        self.emit("window", room=room, open=is_open, by=by)

    def _confirmed(self, room, now):
        m = self.manual.get(room)
        if m and now - m["at"] < MANUAL_MAX_S:
            return m
        return None

    def _sign(self, room, s, out, now):
        """The latest airflow change that looks like an opening (unconfirmed), or None."""
        found = wi.detect_opening(s, out, self.outdoor_co2_fn())
        if found:
            at = now - (len(s["co2"]) - 1 - found["index"]) * 60
            cur = self.signs.get(room)
            if not cur or at - cur["at"] > wi.WINDOW_MIN * 60:
                self.signs[room] = {"at": at, "how": found["how"], "ach": found.get("ach")}
        sign = self.signs.get(room)
        if sign and now - sign["at"] > CHECK_MAX_S:
            return None
        return sign

    # ---- one pass ----
    def evaluate(self, now=None):
        now = now or time.time()
        out = self.outdoor.get(now)
        rooms = list(self.rooms_fn())
        series = {r: wi.recent(self.store, r, now) for r in rooms}
        alarm = gas_alarm(self.state_fn())
        with self.lock:
            for r in rooms:
                s = series[r]
                man = self._confirmed(r, now)
                confirmed_open = bool(man and man["open"])
                sign = None if man else self._sign(r, s, out, now)
                idx = None
                if confirmed_open:
                    idx = max(0, len(s["co2"]) - 1 - int((now - man["at"]) // 60))
                sources = wi.attribute(s, idx, out, confirmed=confirmed_open)
                spread_info = None
                for m, d in sources.items():
                    if d["verdict"] == "outside":
                        order = wi.spread(series, m)
                        if len(order) > 1 and order[0][0] == r:
                            later = ", ".join(f"{o} {i - order[0][1]} min later" for o, i in order[1:] if i - order[0][1] >= 2)
                            if later:
                                spread_info = f"came in here first, then reached {later}"
                        break
                if confirmed_open or indoor_needs(s, out, sources, self.need):
                    self.outdoor.want_rain(now)       # rain could change this room's advice: keep the radar fresh
                advice, reasons = decide(s, out, confirmed_open, sign, sources, self.need, spread_info, self.danger)
                if alarm:
                    advice, reasons = "none", ["gas alarm: follow the alarm instead"]
                self._hold(r, advice, reasons, now, out, immediate=alarm)
                self.shown[r].update(
                    window={"open": confirmed_open, "source": "manual" if man else None,
                            "since": man["at"] if man else None},
                    possible_opening=({**sign, "confirmed": False} if sign else None),
                    sources=sources)
        return self.result(now)

    def _hold(self, room, advice, reasons, now, out, immediate=False):
        cur = self.shown.get(room)
        if cur is None:
            cur = self.shown[room] = dict(advice="none", text="", reasons=[], since=now)
        changed = False
        if advice == cur["advice"] or immediate:
            self.pending.pop(room, None)
            changed = advice != cur["advice"]
            if changed:
                cur.update(advice=advice, since=now)
            cur.update(text=TEXT[advice], reasons=reasons)
        else:
            p = self.pending.get(room)
            hold = SHORT_HOLD_S if advice in SHORT else HOLD_S
            if not p or p[0] != advice:
                self.pending[room] = (advice, now)
            elif now - p[1] >= hold:
                self.pending.pop(room, None)
                cur.update(advice=advice, text=TEXT[advice], reasons=reasons, since=now)
                changed = True
        if changed:
            self.emit("window_advice", room=room, advice=cur["advice"], text=cur["text"], reasons=cur["reasons"],
                      outdoor=outdoor_mod.sources(out))

    # ---- reading ----
    def result(self, now=None):
        now = now or time.time()
        out = self.outdoor.get(now)
        return dict(rooms={r: dict(v, pending=(self.pending[r][0] if r in self.pending else None))
                           for r, v in self.shown.items()},
                    outdoor=out, outdoor_error=self.outdoor.error,
                    site=dict(lat=outdoor_mod.LAT, lon=outdoor_mod.LON, radius_km=round(outdoor_mod.RADIUS_KM, 2)),
                    at=now)

    def room(self, room_id):
        r = self.shown.get(room_id)
        if r is None:
            return None
        return dict(advice=r["advice"], text=r["text"], reasons=r["reasons"],
                    window_open=r.get("window", {}).get("open"),
                    possible_opening=r.get("possible_opening") is not None)

    def start(self):
        if self._started:
            return
        self._started = True
        self.outdoor.start()

        def loop():
            while True:
                try:
                    self.evaluate()
                except Exception:
                    log.exception("window advice failed")
                time.sleep(REFRESH_S)

        threading.Thread(target=loop, daemon=True, name="window").start()
