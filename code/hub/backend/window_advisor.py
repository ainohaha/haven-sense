"""Window advice per room: open a window, keep them closed, or close it, with the reasons.

Combines the outdoor air (outdoor.py) with what the indoor sensors show (window_infer.py):

  | Condition                                              | Advice       |
  |--------------------------------------------------------|--------------|
  | Indoor stuffy, fumy, humid or smoky, outdoor cleaner   | open         |
  | Outdoor bad (high PM, ozone, NO2, smoke)               | keep_closed  |
  | Window open and pollution is coming in from outside    | close        |
  | Anything else                                          | none         |

- A new conclusion must hold for HOLD_S (10 min) before the advice changes, so it doesn't
  flip back and forth.
- During any gas alarm (CO, methane or a plume, in any room) the advice steps aside at once.
- Outdoor air unknown (no internet): never "open"; "close" can still come from the indoor data.
- Whether a window is open is a guess from the sensors (window_infer.detect_opening). Someone
  can also say so (POST /api/window/<room>), which a window contact sensor could do later.
"""

import logging
import math
import threading
import time

import numpy as np

import outdoor as outdoor_mod
import window_infer as wi

log = logging.getLogger("window")

REFRESH_S = 60
HOLD_S = 10 * 60
OPEN_GUESS_MAX_S = 2 * 3600     # a guessed opening is forgotten after this
CLOSE_TEMP_BACK = 0.5           # deg C back away from outdoor since the open extreme = closed again
MANUAL_MAX_S = 6 * 3600         # "I opened / closed it" holds this long

# Indoor needs. Keep in sync with the "attention" (Elevated) levels of METRICS in haven_hub.py.
NEED = {"co2": 1000.0, "voc": 250.0, "rh": 60.0, "pm25": 35.0}
NEED_TEXT = {"co2": "stuffy (CO2 {v:.0f} ppm)", "voc": "chemical fumes (VOC index {v:.0f})",
             "rh": "humid ({v:.0f} %)", "pm25": "smoky (PM2.5 {v:.0f} ug/m3)"}
GAS_METRICS = ("co", "ch4_lel", "plume")
TEXT = {
    "open": "Open a window",
    "open_brief": "Open a window for about 10 minutes",
    "keep_closed": "Keep the windows closed",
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


def indoor_needs(s, out, sources):
    """[(metric, value)] that call for fresh air in this room right now."""
    needs = []
    for m, lim in NEED.items():
        v = wi._med(s[m][-5:])
        if v is None or v < lim:
            continue
        if m == "rh":
            t = wi._med(s["temp"][-5:])
            if not out or None in (t, out.get("temp"), out.get("rh")):
                continue
            if abs_humidity(out["temp"], out["rh"]) >= abs_humidity(t, v):
                continue                    # outdoor air is no drier: opening won't help
        if m == "pm25" and sources.get("pm25", {}).get("verdict") == "outside":
            continue                        # the smoke is from outside: fresh air won't help
        needs.append((m, v))
    return needs


def decide(s, out, window, sources, spread_info=None):
    """The advice for one room right now (before the 10-minute hold): (advice, [reasons])."""
    reasons = []
    outside = {m: d for m, d in sources.items() if d["verdict"] == "outside"}
    if window and outside:
        for m, d in outside.items():
            name = outdoor_mod.LABEL.get(wi.OUTDOOR_KEY[m], m)
            reasons.append(f"{name} coming in from outside ({d['base']:g} -> {d['now']:g} since it opened)")
        if spread_info:
            reasons.append(spread_info)
        return "close", reasons
    needs = indoor_needs(s, out, sources)
    if not needs or window:
        return "none", []
    if out is None:
        return "none", ["outdoor air unknown"]
    bad = outdoor_mod.bad_reasons(out)
    if bad:
        for k, v, _ in bad:
            reasons.append(f"{outdoor_mod.LABEL[k]} high outside ({v:.0f} ug/m3)")
        reasons.append("use a fan or air purifier instead")
        return "keep_closed", reasons
    pm_in = wi._med(s["pm25"][-5:])
    if out.get("pm25") is not None and pm_in is not None and any(m == "pm25" for m, _ in needs) \
            and out["pm25"] >= pm_in:
        return "keep_closed", [f"fine particles are no lower outside ({out['pm25']:.0f} ug/m3)"]
    reasons = [NEED_TEXT[m].format(v=v) for m, v in needs] + ["the air outside is clean"]
    t = out.get("temp")
    brief = t is not None and (t < outdoor_mod.BRIEF_BELOW_C or t > outdoor_mod.BRIEF_ABOVE_C)
    if brief:
        reasons.append(f"it's {t:.0f} C outside")
    if (out.get("rain_mm") or 0) > 0:
        reasons.append("it's raining: keep the rain out")
    return ("open_brief" if brief else "open"), reasons


class WindowAdvisor:
    """Works out every room's advice each minute in the background.

    store: store.Store; rooms_fn() -> room ids; state_fn() -> the /api/state dict (for alarms);
    outdoor: outdoor.Outdoor; outdoor_co2_fn() -> ventilation.py's outdoor CO2 figure or None."""

    def __init__(self, store, rooms_fn, state_fn, outdoor=None, outdoor_co2_fn=lambda: None):
        self.store, self.rooms_fn, self.state_fn = store, rooms_fn, state_fn
        self.outdoor = outdoor or outdoor_mod.Outdoor()
        self.outdoor_co2_fn = outdoor_co2_fn
        self.windows = {}       # room -> {"opened_at", "how", "dir", "ext"} (a guessed opening)
        self.closed = {}        # room -> when a guessed opening was judged closed again
        self.manual = {}        # room -> {"open": bool, "at": t}
        self.shown = {}         # room -> advice dict on screen
        self.pending = {}       # room -> (advice, since) waiting out HOLD_S
        self.hold_s = HOLD_S
        self.lock = threading.Lock()
        self._started = False

    # ---- whether a window is open ----
    def set_manual(self, room, is_open, now=None):
        with self.lock:
            if is_open is None:
                self.manual.pop(room, None)
            else:
                self.manual[room] = {"open": bool(is_open), "at": now or time.time()}
                if not is_open:
                    self.windows.pop(room, None)
                    self.closed[room] = now or time.time()

    def _window(self, room, s, out, now):
        """(is open, info) from a manual flag, or else from the sensors."""
        man = self.manual.get(room)
        if man and now - man["at"] < MANUAL_MAX_S:
            return man["open"], {"source": "manual", "opened_at": man["at"] if man["open"] else None}
        w = self.windows.get(room)
        found = wi.detect_opening(s, out, self.outdoor_co2_fn())
        if found:
            t_open = now - (len(s["co2"]) - 1 - found["index"]) * 60
            new = not w or t_open - w["opened_at"] > wi.WINDOW_MIN * 60
            if new and t_open > self.closed.get(room, 0):      # not the opening we already saw close
                w = self.windows[room] = {"opened_at": t_open, "how": found["how"], "dir": None, "ext": None}
        if not w:
            return False, None
        # Closed again? Too long ago, or the room warms (cools) back away from the outdoor temperature
        t_in, t_out = wi._med(s["temp"][-3:]), (out or {}).get("temp")
        if t_in is not None and t_out is not None:
            if w["dir"] is None:
                w["dir"], w["ext"] = (-1 if t_out < t_in else 1), t_in
            if w["dir"] < 0:
                w["ext"] = min(w["ext"], t_in)
                back = t_in - w["ext"]
            else:
                w["ext"] = max(w["ext"], t_in)
                back = w["ext"] - t_in
            if back >= CLOSE_TEMP_BACK:
                self.windows.pop(room, None)
                self.closed[room] = now
                return False, None
        if now - w["opened_at"] > OPEN_GUESS_MAX_S:
            self.windows.pop(room, None)
            self.closed[room] = now
            return False, None
        return True, {"source": "sensors", "opened_at": w["opened_at"], "how": w["how"]}

    # ---- one pass ----
    def evaluate(self, now=None):
        now = now or time.time()
        out = self.outdoor.get(now)
        rooms = list(self.rooms_fn())
        series = {r: wi.recent(self.store, r, now) for r in rooms}
        state = self.state_fn()
        alarm = gas_alarm(state)
        with self.lock:
            for r in rooms:
                s = series[r]
                is_open, winfo = self._window(r, s, out, now)
                idx = None
                if is_open and winfo.get("opened_at"):
                    idx = max(0, len(s["co2"]) - 1 - int((now - winfo["opened_at"]) // 60))
                sources = wi.attribute(s, idx if is_open else None, out)
                spread_info = None
                for m, d in sources.items():
                    if d["verdict"] == "outside":
                        order = wi.spread(series, m)
                        if len(order) > 1 and order[0][0] == r:
                            later = ", ".join(f"{o} {i - order[0][1]} min later" for o, i in order[1:]
                                              if i - order[0][1] >= 2)
                            if later:
                                spread_info = f"came in here first, then reached {later}"
                        break
                advice, reasons = decide(s, out, is_open, sources, spread_info)
                if alarm:
                    advice, reasons = "none", ["gas alarm: follow the alarm instead"]
                self._hold(r, advice, reasons, now, immediate=alarm)
                self.shown[r].update(window={"open": is_open, **(winfo or {})}, sources=sources)
        return self.result(now)

    def _hold(self, room, advice, reasons, now, immediate=False):
        cur = self.shown.get(room)
        if cur is None:
            cur = self.shown[room] = dict(advice="none", text="", reasons=[], since=now)
        if advice == cur["advice"] or immediate:
            self.pending.pop(room, None)
            if advice != cur["advice"]:
                cur.update(advice=advice, since=now)
            cur.update(text=TEXT[advice], reasons=reasons)
            return
        p = self.pending.get(room)
        if not p or p[0] != advice:
            self.pending[room] = (advice, now)
        elif now - p[1] >= self.hold_s:
            self.pending.pop(room, None)
            cur.update(advice=advice, text=TEXT[advice], reasons=reasons, since=now)

    # ---- reading ----
    def result(self, now=None):
        now = now or time.time()
        out = self.outdoor.get(now)
        return dict(rooms={r: dict(v, pending=(self.pending[r][0] if r in self.pending else None))
                           for r, v in self.shown.items()},
                    outdoor=out, outdoor_error=self.outdoor.error if out is None else None,
                    site=dict(lat=outdoor_mod.LAT, lon=outdoor_mod.LON), at=now)

    def room(self, room_id):
        r = self.shown.get(room_id)
        return None if r is None else dict(advice=r["advice"], text=r["text"], reasons=r["reasons"],
                                           window_open=r.get("window", {}).get("open"))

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
