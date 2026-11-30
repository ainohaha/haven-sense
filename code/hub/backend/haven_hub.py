#!/usr/bin/env python3
"""
Haven hub (Raspberry Pi 5)

  POST /api/ingest        devices send readings; reply is {"alarm": 0|1|2, "light": 0|1|2, ...} for that
                          device's room (light: worst sensor, uncapped, for the nest's room light)
  GET  /api/state         everything the dashboard home screen needs (overall + every room)
  GET  /api/room/<id>     one room: metric cards + live stream URL for the room page
  GET  /api/devices       raw per-device data (+ camera / BOS status for gas nodes)
  GET  /video/<device>.mjpg  the gas node's camera with the plume overlay (room page);
                             add ?raw=1 for the plain camera
  POST /api/reref/<device>   re-learn the still scene for that camera
  POST /api/hush/<room>      dismiss: the room's speaker stays quiet for HUSH_S (DELETE = undo)
  GET|POST /api/privacy/<device>  privacy mode: no picture anywhere, detection keeps running
  POST /api/record/<device>  record a clip for tuning (see the recording section)

Gas plume detection (BOS, bos.py): for every gas node the hub keeps the node's camera
stream (http://<node>:81/stream) open all the time and runs the BOS detector on it. A
plume plus a high CO or methane reading puts that room at "danger", which also goes back
to the node as {"alarm": 2}; either one alone is "attention" ({"alarm": 1}). If the hub is down, the node runs the same detector itself.

The one exception is sustained CO: CO is rarely visible to BOS, so a CO exposure score
(concentration x time, scaled to UL 2034's alarm points, see CO_DOSE_POINTS) can reach
"danger" without a plume.

Setup (pi/setup.sh does this):
  sudo apt install python3-opencv python3-numpy
  python3 -m venv --system-site-packages ~/haven && source ~/haven/bin/activate
  pip install flask
  python haven_hub.py

The dashboard (../dist, built with `pnpm build`) is served at http://<pi>:5000/ and
polls /api/state every 1-2 s. The room page shows <img src="{stream_url}">, which is
the hub's relay of the camera with the plume overlay.
"""
import json
import logging
import math
import os
import queue
import re
import secrets
import subprocess
import threading
import time
import urllib.error
import urllib.request

import cv2
import numpy as np
from flask import Flask, Response, jsonify, request, send_from_directory

from bos import BOSDetector
import registry
import store
import outdoor
import ventilation
import window_advisor

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s", datefmt="%H:%M:%S")
log = logging.getLogger("haven")

DIST = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "dist")
app = Flask(__name__, static_folder=DIST, static_url_path="")
LOCK = threading.Lock()
DEVICES = {}            # device_id -> dict
STALE_S = 15            # a device silent this long is treated as offline

# Hush ("dismiss" on the phone or the hub screen): the room's speaker stays quiet for HUSH_S;
# the screens and LEDs keep showing the real level. It ends early if the level rises above
# the level it was hushed at, or when the room clears (so the next alarm isn't pre-hushed).
HUSH_S = 300
HUSH = {}               # room_id -> {"until": t, "level": alarm level when hushed, "by": who}

# Events (level changes, plume, hush, privacy) go to every listener, e.g. the cloud uploader.
EVENT_LISTENERS = []
LAST_ROOM = {}          # room_id -> (level, plume) last seen, to spot changes
STORE = store.Store()   # local history (charts, History log); works with no internet
EVENT_LISTENERS.append(STORE.add_event)
# fresh-air rate per room and room-to-room air movement, from the stored readings (ventilation.py)
VENT = ventilation.Ventilation(STORE, lambda: list(room_names()))

CLOUD = None            # the cloud link, when ~/.haven/cloud.env exists


def emit_event(kind, **data):
    ev = dict(kind=kind, time=time.time(), **data)
    log.info("event: %s %s", kind, {k: v for k, v in data.items() if k != "state"})
    for fn in EVENT_LISTENERS:
        try:
            fn(ev)
        except Exception as e:  # a listener must never break the hub
            log.warning("event listener failed: %s", e)

def room_names():
    """Rooms come from settings (editable on the hub): id -> name, in display order."""
    return {r["id"]: r["name"] for r in SETTINGS["rooms"]}


def room_cfg(room_id):
    return next((r for r in SETTINGS["rooms"] if r["id"] == room_id), None)

SEVERITY = ["clear", "fair", "attention", "danger"]
LABELS = {                  # a room's level
    "clear": "Clear", "fair": "Fair", "attention": "Needs attention", "danger": "Danger",
    "offline": "Offline", "warming": "Warming up", "no_device": "No sensor",
}
METRIC_LABELS = {**LABELS, "attention": "Elevated"}   # one sensor's level (the design's scale)
ALARM_FROM_LEVEL = {"clear": 0, "fair": 0, "attention": 1, "danger": 2}

# ---------------------------------------------------------------------------
# Thresholds: value >= threshold moves the metric into that level.
# "scale" sets how full the bar is drawn (low, high). "alarms" decides whether
# this metric can trigger the node's LED and speaker.
# Sources and status of each line are in the chat notes; PLACEHOLDER lines
# are not from a standard and need your calibration or a cited source.
# ---------------------------------------------------------------------------
# The gas node reports methane as a ratio to the sensor's clean-air baseline (ch4_ratio). The
# screens show % LEL, as the product will with a calibrated sensor. Until then this maps the ratio
# onto % LEL through the points below (the alarm thresholds), linear in between and beyond.
CH4_LEL_POINTS = [(1.0, 0.0), (1.2, 1.0), (1.5, 5.0), (2.0, 10.0), (3.0, 20.0)]


def ch4_lel_from_ratio(ratio):
    pts = CH4_LEL_POINTS
    if ratio <= pts[0][0]:
        return 0.0
    for (r0, l0), (r1, l1) in zip(pts, pts[1:]):
        if ratio <= r1:
            return round(l0 + (ratio - r0) * (l1 - l0) / (r1 - r0), 1)
    (r0, l0), (r1, l1) = pts[-2], pts[-1]
    return round(min(100.0, l1 + (ratio - r1) * (l1 - l0) / (r1 - r0)), 1)


METRICS = {
    # Thresholds from the Harvard air-quality researcher's list (2026-11-26), with sources in
    # docs/air_quality_thresholds.md. "attention" is the screens' Elevated level.
    #
    # Methane, % of the lower explosive limit (LEL = 5 % by volume). Elevated at 5 % LEL
    # (2,500 ppm), Danger at 10 % LEL (5,000 ppm, the OSHA reference). ESTIMATED from the
    # SEN0565's ratio to its clean-air baseline (ch4_lel_from_ratio) until a calibrated sensor
    # reports % LEL; the estimate keeps the old ratio alarm points 1.2 / 1.5 / 2.0.
    "ch4_lel": dict(label="Natural gas", short="gas", sub="Methane, % of the lower explosive limit",
                    unit="% LEL", fair=1, attention=5, danger=10,
                    scale=(0, 20), alarms=True),
    # The design system's one four-level scale (Clear / Fair / Elevated / Danger; "attention"
    # here = Elevated). Sources as listed there.
    "co": dict(label="Carbon monoxide", short="CO", sub="CO", unit="ppm",
               fair=9, attention=35, danger=70,  # EPA NAAQS 8-h 9 / 1-h 35; UL 2034 earliest alarm 70
               scale=(0, 150), alarms=True),
    "co2": dict(label="Stuffiness", short="CO2", sub="CO2", unit="ppm",
                fair=800, attention=1000, danger=5000,  # 1,000 ventilation reference; 5,000 8-h occupational limit
                scale=(400, 5000), alarms=True),
    "voc": dict(label="Chemical fumes", short="chemical fume", sub="VOC index, 100 = your home's usual",
                unit="", fair=150, attention=250, danger=400,  # Sensirion index: 100 = usual; bands chosen by us
                scale=(0, 500), alarms=True),
    "nox": dict(label="Combustion fumes", short="combustion fume", sub="NOx index", unit="",
                fair=20, attention=150, danger=300,  # Sensirion index: 1 = usual; bands chosen by us
                scale=(0, 350), alarms=True),
    "pm25": dict(label="Fine particles", short="particle", sub="PM2.5", unit="ug/m3",
                 fair=9, attention=35, danger=55.5,  # EPA annual 9, 24-h 35; AQI Unhealthy from 55.5
                 scale=(0, 75), alarms=True),
    "pm10": dict(label="Coarse particles", short="dust", sub="PM10", unit="ug/m3",
                 fair=55, attention=155, danger=255,  # AQI Good ends 54; Sensitive groups 155; Unhealthy 255
                 scale=(0, 300), alarms=True),
    # Humidity has no Danger level and never sounds an alarm. Above 60 % is Elevated (EPA:
    # keep below 60 %), 50-60 % and below 30 % are Fair (EPA: ideally 30-50 %).
    "rh": dict(label="Humidity", short="humidity", sub="Relative humidity", unit="%",
               fair=50, attention=60, danger=None, low_fair=30,
               scale=(0, 100), alarms=False),
}

# Values the SEN6x uses to mean "not available yet"
# The SEN6x's "no value yet" codes (0xFFFF / 0x7FFF scaled), e.g. its first answer after a start:
# never a measurement, so stored and shown as missing
INVALID_AT_OR_ABOVE = {"pm1": 6553.0, "pm25": 6553.0, "pm4": 6553.0, "pm10": 6553.0, "voc": 3276.0,
                       "nox": 3276.0, "co2": 65535, "rh": 327.0, "temp": 163.0}
PM_SMOOTHING = 0.2      # exponential smoothing on PM2.5 and PM10 (the AQI itself is a 24 h average)


def _store_outdoor(reading):
    """Keep every outdoor observation in the history (room "outdoor"), one row per source, so each
    piece of window advice can be traced to the measurements behind it."""
    by_src = {}
    for key, ob in (reading.get("obs") or {}).items():
        if isinstance(ob.get("value"), bool):
            continue
        src = f"outdoor:{ob.get('source')}:{ob.get('id')}"
        by_src.setdefault(src, ({}, ob["observed"]))[0][key] = ob["value"]
    for src, (metrics, observed) in by_src.items():
        STORE.add_reading(src, "outdoor", metrics, observed)


# window advice per room, from outdoor air measured within 2 miles (outdoor.py) and the indoor readings
WINDOW = window_advisor.WindowAdvisor(
    STORE, lambda: list(room_names()), lambda: snapshot()[0],
    outdoor=outdoor.Outdoor(on_reading=_store_outdoor),
    outdoor_co2_fn=lambda: VENT.result.get("outdoor_co2"),
    need={"co2": METRICS["co2"]["attention"], "voc": METRICS["voc"]["attention"],
          "rh": METRICS["rh"]["attention"], "pm25": METRICS["pm25"]["attention"]},
    danger={"co2": METRICS["co2"]["danger"], "voc": METRICS["voc"]["danger"], "pm25": METRICS["pm25"]["danger"]},
    emit=lambda kind, **data: emit_event(kind, **data))

# ---------------------------------------------------------------------------
# Gas plume detection (BOS) on each gas node's camera
# ---------------------------------------------------------------------------
# GET OUT (danger, node alarm 2) needs BOTH: gas seen on the camera (BOS) AND one of the
# confirming sensors at CONFIRM_AT or worse. Either alone = attention (one chirp, yellow).
# No reading (warming up / offline) from the confirming sensors does not confirm.
CONFIRM_METRICS = ("co", "ch4_lel")
CONFIRM_AT = "attention"

# Exception: sustained CO reaches GET OUT on its own, scaled by concentration and time.
# The plume+gas gate exists because BOS misreads; the CO sensor does not need the camera,
# and diffuse CO at room temperature bends light too little for BOS to see.
# Every reading adds (seconds since the last reading) / T(ppm) to an exposure score, and
# GET OUT fires at 1.0 while CO is still at attention or above. T(ppm) passes through the
# EARLIEST alarm time UL 2034 allows at each of its test points (70 ppm: 60-240 min,
# 150 ppm: 10-50 min, 400 ppm: 4-15 min), interpolated on log-log axes and held at the
# last point above 400 ppm. Below 70 ppm the score decays with the room-air half-life of
# carboxyhemoglobin (published values: about 3-6 h), so a repeat exposure re-escalates sooner.
# Methane stays gated: the SEN0565 is qualitative only (DFRobot wiki).
# Keep in sync with CO_DOSE_* in haven_gas_node.ino.
CO_DOSE_POINTS = ((70, 60.0), (150, 10.0), (400, 4.0))   # (ppm, minutes to GET OUT at that level)
CO_DOSE_HALF_LIFE_MIN = 240.0
CO_DOSE_MAX_STEP_S = 10.0   # a gap in readings never counts as more exposure than this
BOS_PARAMS = {}         # overrides for bos.DEFAULTS, e.g. {"k_sigma": 6.0}
STREAM_STALE_S = 5      # no frame this long = camera stream down
CAMERA_GRACE_S = 15     # time to open a new camera stream before it counts as a fault
OVERLAY_FPS = 10
CAMERAS = {}            # device_id -> Camera


def placeholder_jpeg(text):
    """Grey 480x480 frame with centred text; '\\n' starts a new line."""
    img = np.full((480, 480, 3), 40, np.uint8)
    lines = text.split("\n")
    y = 250 - 18 * (len(lines) - 1)
    for line in lines:
        (w, _), _ = cv2.getTextSize(line, cv2.FONT_HERSHEY_SIMPLEX, 0.65, 2)
        cv2.putText(img, line, (max(8, (480 - w) // 2), y), cv2.FONT_HERSHEY_SIMPLEX, 0.65,
                    (220, 220, 220), 2, cv2.LINE_AA)
        y += 36
    return cv2.imencode(".jpg", img)[1].tobytes()


# ---------------------------------------------------------------------------
# Settings that survive a restart (privacy mode per camera, ...)
# ---------------------------------------------------------------------------
SETTINGS_PATH = os.path.expanduser(os.environ.get("HAVEN_SETTINGS", "~/.haven/settings.json"))
SETTINGS = registry.merged(registry.DEFAULTS, {})


def load_settings():
    raw = {}
    try:
        with open(SETTINGS_PATH) as f:
            raw = json.load(f)
    except FileNotFoundError:
        pass
    except Exception as e:
        log.warning("settings: could not read %s (%s), using defaults", SETTINGS_PATH, e)
    SETTINGS.clear()
    SETTINGS.update(registry.merged(registry.DEFAULTS, raw))
    for r in SETTINGS["rooms"]:
        r.setdefault("code", registry.bird_code(r["name"], [x for x in SETTINGS["rooms"] if "code" in x]))
    registry.set_backlight(SETTINGS["display"].get("brightness", 70))


def save_settings():
    try:
        os.makedirs(os.path.dirname(SETTINGS_PATH), exist_ok=True)
        tmp = SETTINGS_PATH + ".tmp"
        with open(tmp, "w") as f:
            json.dump(SETTINGS, f, indent=2)
        os.replace(tmp, SETTINGS_PATH)
    except Exception as e:
        log.warning("settings: could not save %s (%s)", SETTINGS_PATH, e)


load_settings()

# Privacy mode: the camera picture is never shown or relayed (kiosk, phone, recordings),
# but the hub keeps running BOS on the stream, so gas detection stays on.
PRIVACY_JPEG = placeholder_jpeg("Privacy mode\nGas detection is still on")


# ---------------------------------------------------------------------------
# Clip recording, for tuning BOS on real scenes (bos_replay.py replays them)
#   POST /api/record/<device>?label=lighter&seconds=60   start (max 180 s)
#   POST /api/record/<device>/mark?event=gas_on|gas_off  mark when gas really starts/stops
#   POST /api/record/<device>/stop                       stop early
#   GET  /api/record/<device>                            status
# Clips are raw JPEGs exactly as the node sent them, plus meta.jsonl (detector status and the
# room's sensor readings per frame) and truth.json (the gas marks). They stay on the Pi.
# ---------------------------------------------------------------------------
CLIPS_DIR = os.path.expanduser(os.environ.get("HAVEN_CLIPS", "~/haven_clips"))
RECORD_MAX_S = 180
REC_QUEUE = queue.Queue(maxsize=600)


def recorder_worker():
    """Writes queued frames. A (rec, None, truth) item closes the clip after its frames."""
    while True:
        rec, jpg, meta = REC_QUEUE.get()
        try:
            if jpg is None:
                rec["meta"].close()
                with open(os.path.join(rec["dir"], "truth.json"), "w") as f:
                    json.dump(meta, f, indent=1)
                continue
            with open(os.path.join(rec["dir"], f"{meta['i']:06d}.jpg"), "wb") as f:
                f.write(jpg)
            rec["meta"].write(json.dumps(meta) + "\n")
        except Exception as e:
            log.warning("recorder: %s", e)


threading.Thread(target=recorder_worker, daemon=True, name="recorder").start()


def finish_recording(cam, reason):
    rec, cam.recording = cam.recording, None
    if not rec:
        return None
    marks, gas, on = rec["marks"], [], None
    for t, ev in marks:
        if ev == "gas_on" and on is None:
            on = t
        elif ev == "gas_off" and on is not None:
            gas.append([on, t])
            on = None
    if on is not None:
        gas.append([on, time.time()])
    truth = {"gas": gas, "label": rec["label"], "marks": marks, "stopped": reason}
    REC_QUEUE.put((rec, None, truth))   # after the clip's last frame, so nothing is lost
    log.info("%s: recording %s finished (%s): %d frames", cam.id, rec["dir"], reason, rec["n"])
    return rec


def set_privacy(device_id, on):
    with LOCK:
        SETTINGS["privacy"][device_id] = bool(on)
        save_settings()
        cam = CAMERAS.get(device_id)
        if cam:
            cam.privacy = bool(on)
            if on and cam.recording:
                finish_recording(cam, "privacy mode")
    emit_event("privacy", device=device_id, on=bool(on))
    return bool(on)


class Camera:
    """One gas node's camera: a worker thread pulls its stream and runs BOS on it."""

    def __init__(self, device_id):
        self.id = device_id
        self.url = None
        self.detector = BOSDetector(BOS_PARAMS)
        self.status = self.detector.status()
        self.created = time.time()
        self.last_frame = 0.0
        self.fps = 0.0
        self.jpeg = placeholder_jpeg("Connecting to the camera...")
        self.jpeg_seq = 0
        self.viewers = 0
        self.raw_jpeg = self.jpeg   # the node's own frame, no overlay (dashboard "Plain camera")
        self.raw_seq = 0
        self.raw_viewers = 0
        self.reref = False
        self.privacy = bool(SETTINGS["privacy"].get(device_id, False))
        self.recording = None
        threading.Thread(target=camera_worker, args=(self,), daemon=True, name=f"cam-{device_id}").start()

    @property
    def streaming(self):
        return time.time() - self.last_frame < STREAM_STALE_S

    @property
    def plume(self):
        return self.streaming and self.status["alarm"]

    @property
    def faulty(self):
        return not self.streaming and time.time() - self.created > CAMERA_GRACE_S

    def summary(self):
        return dict(streaming=self.streaming, plume=self.plume, fps=round(self.fps, 1),
                    phase=self.status["phase"], usable=self.status["usable"], textured=self.status.get("textured", 0),
                    cluster=self.status["cluster"], max_ratio=round(self.status["max_ratio"], 2),
                    disturbed=self.status["disturbed"], moving=bool(self.status.get("moving")),
                    privacy=self.privacy, occluded=int(self.status.get("occluded", 0)),
                    recording=bool(self.recording),
                    # which way warm/cool air (or gas) moves in view; measured only (airflow.py)
                    airflow=self.status.get("airflow") or {"active": False})


def read_mjpeg(url):
    """Yield JPEG bytes from a multipart MJPEG stream (uses each part's Content-Length)."""
    with urllib.request.urlopen(url, timeout=5) as r:
        while True:
            line = r.readline()
            if not line:
                raise ConnectionError("stream closed")
            if line.lower().startswith(b"content-length:"):
                n = int(line.split(b":", 1)[1])
                while r.readline().strip():   # rest of the part headers
                    pass
                yield r.read(n)


def camera_worker(cam):
    det = cam.detector
    while True:
        url = cam.url
        if not url:
            time.sleep(1)
            continue
        try:
            log.info("%s: opening %s", cam.id, url)
            det.reset()   # new connection: the scene may have changed, re-learn it
            last_overlay = 0.0
            frames, fps_t0 = 0, time.time()
            for jpg in read_mjpeg(url):
                if cam.url != url:
                    break
                gray = cv2.imdecode(np.frombuffer(jpg, np.uint8), cv2.IMREAD_GRAYSCALE)
                if gray is None:
                    continue
                if cam.reref:
                    cam.reref = False
                    det.reset()
                was = cam.plume
                cam.status = det.process(gray)
                cam.last_frame = now = time.time()
                if cam.plume != was:
                    log.info("%s: %s", cam.id, ">>> PLUME" if cam.plume else "<<< plume clear")

                frames += 1
                if now - fps_t0 >= 2:
                    cam.fps, frames, fps_t0 = frames / (now - fps_t0), 0, now
                rec = cam.recording
                if rec:
                    if now >= rec["until"] or cam.privacy:
                        finish_recording(cam, "privacy mode" if cam.privacy else "time up")
                    else:
                        meta = dict(i=rec["n"], t=now, status={k: v for k, v in cam.status.items()
                                                               if isinstance(v, (int, float, bool, str))},
                                    sensors=room_sensor_snapshot(cam.id))
                        rec["n"] += 1
                        try:
                            REC_QUEUE.put_nowait((rec, jpg, meta))
                        except queue.Full:
                            log.warning("%s: recorder falling behind, frame dropped", cam.id)
                if cam.privacy:
                    continue   # detection above still ran; nothing visual is kept or encoded
                if cam.raw_viewers > 0:
                    cam.raw_jpeg = jpg
                    cam.raw_seq += 1
                if cam.viewers > 0 and now - last_overlay >= 1 / OVERLAY_FPS:
                    last_overlay = now
                    cam.jpeg = cv2.imencode(".jpg", det.overlay(gray), [cv2.IMWRITE_JPEG_QUALITY, 80])[1].tobytes()
                    cam.jpeg_seq += 1
        except Exception as e:  # node rebooting, Wi-Fi drop, timeout...
            log.info("%s: camera stream error: %s", cam.id, e)
        if det.alarm:
            # Can't see the scene any more; the node falls back to its own detection
            det.alarm = False
            cam.status = det.status()
        cam.jpeg = cam.raw_jpeg = placeholder_jpeg("Camera offline - reconnecting...")
        cam.jpeg_seq += 1
        cam.raw_seq += 1
        time.sleep(2)


def room_sensor_snapshot(device_id):
    """Latest readings of every device in the same room as this camera (for clip metadata)."""
    with LOCK:
        room = DEVICES.get(device_id, {}).get("room")
        return {dev: {k: v for k, v in d.get("metrics", {}).items()}
                for dev, d in DEVICES.items() if room and d.get("room") == room}


def classify(key, value):
    m = METRICS[key]
    level = "clear"
    for name in ("fair", "attention", "danger"):
        t = m[name]
        if t is not None and value >= t:
            level = name
    # two-sided metrics (humidity): too low is also worse than clear
    for name in ("low_fair", "low_attention"):
        t = m.get(name)
        lvl = name[4:]
        if t is not None and value < t and SEVERITY.index(lvl) > SEVERITY.index(level):
            level = lvl
    return level


def co_minutes_to_danger(ppm):
    """Minutes of steady exposure at this CO level before GET OUT; None below the first point."""
    pts = CO_DOSE_POINTS
    if ppm < pts[0][0]:
        return None
    if ppm >= pts[-1][0]:
        return pts[-1][1]
    for (c0, t0), (c1, t1) in zip(pts, pts[1:]):
        if ppm < c1:
            f = math.log(ppm / c0) / math.log(c1 / c0)
            return math.exp(math.log(t0) + f * (math.log(t1) - math.log(t0)))
    return pts[-1][1]


def update_co_dose(dev, co, now):
    """Advance a gas node's CO exposure score by the time since its last reading."""
    last = dev.get("co_dose_t")
    dev["co_dose_t"] = now
    dose = dev.get("co_dose", 0.0)
    if last is not None:
        dt = max(0.0, now - last)
        minutes = co_minutes_to_danger(co) if isinstance(co, (int, float)) else None
        if minutes:
            dose += min(dt, CO_DOSE_MAX_STEP_S) / (minutes * 60)
        else:   # below 70 ppm, warming up or no reading
            dose *= 0.5 ** (dt / (CO_DOSE_HALF_LIFE_MIN * 60))
    dev["co_dose"] = dose


def bar_fill(key, value):
    lo, hi = METRICS[key]["scale"]
    return round(max(0.0, min(1.0, (value - lo) / (hi - lo))), 3)


def clean_metrics(raw):
    out = {}
    for key, val in raw.items():
        if isinstance(val, (int, float)) and key in INVALID_AT_OR_ABOVE and val >= INVALID_AT_OR_ABOVE[key]:
            val = None
        out[key] = val
    return out


def room_state(room_id, now):
    devs = [(dev_id, d) for dev_id, d in DEVICES.items() if d.get("room") == room_id]
    cfg = room_cfg(room_id) or {}
    state = dict(id=room_id, name=cfg.get("name", room_id), icon=cfg.get("icon", "home"),
                 code=cfg.get("code"), level="no_device",
                 label=LABELS["no_device"], alarm=0, light=0, fill=0.0, degraded=False,
                 stream_url=None, streaming=False, camera=None, plume=False, metrics=[],
                 worst_metric=None, co_exposure=0.0, privacy=False, hush_s=0,
                 last_seen=max((d.get("last_seen", 0) for _, d in devs), default=None))
    if not devs:
        return state

    worst, alarm, fill, any_live = "clear", 0, 0.0, False
    worst_metric = None
    confirm_level, confirm_key = "clear", None
    co_exposure, co_sustained = 0.0, False
    for dev_id, dev in devs:
        live = (now - dev.get("last_seen", 0)) < STALE_S
        any_live = any_live or live
        if not live:
            state["degraded"] = True
        if live and "co_dose" in dev:
            co = dev.get("metrics", {}).get("co")
            co_exposure = max(co_exposure, dev["co_dose"])
            if dev["co_dose"] >= 1.0 and isinstance(co, (int, float)) and co >= METRICS["co"]["attention"]:
                co_sustained = True
        cam = CAMERAS.get(dev_id)
        if live and cam and cam.url:
            # The dashboard shows the hub's relay (camera + plume overlay), not the node itself
            state["stream_url"] = f"/video/{dev_id}.mjpg"
            state["streaming"] = cam.streaming
            state["camera"] = dict(device=dev_id, **cam.summary())
            state["privacy"] = cam.privacy
            if cam.faulty:
                state["degraded"] = True
            if cam.plume:
                state["plume"] = True

        for key, val in dev.get("metrics", {}).items():
            if key not in METRICS:
                continue
            m = METRICS[key]
            card = dict(key=key, label=m["label"], sub=m["sub"], unit=m["unit"],
                        value=None, level="offline", fill=0.0, device=dev_id)
            if not live or val is None:
                card["level"] = "offline"
                state["degraded"] = True
            elif val == "warming":
                card["level"] = "warming"
            elif isinstance(val, (int, float)):
                lvl = classify(key, val)
                card.update(value=round(val, 2), level=lvl, fill=bar_fill(key, val))
                if SEVERITY.index(lvl) > SEVERITY.index(worst):
                    worst, worst_metric = lvl, key
                if key in CONFIRM_METRICS and SEVERITY.index(lvl) > SEVERITY.index(confirm_level):
                    confirm_level, confirm_key = lvl, key
                if m["alarms"]:
                    alarm = max(alarm, ALARM_FROM_LEVEL[lvl])
                fill = max(fill, card["fill"])
            card["status_text"] = METRIC_LABELS[card["level"]]
            state["metrics"].append(card)

    # The room light (nest RGB) shows the worst sensor as it is: any reading at its danger level is
    # red. The room's alarm below keeps "one signal on its own is never GET OUT" for the siren.
    sensor_worst = alarm
    confirmed = SEVERITY.index(confirm_level) >= SEVERITY.index(CONFIRM_AT)
    if state["plume"] and confirmed:
        worst, worst_metric = "danger", "plume"
        alarm = 2
        state["confirmed_by"] = confirm_key
    elif co_sustained:
        # Sustained CO: GET OUT without a plume (see CO_DOSE_POINTS)
        worst, worst_metric = "danger", "co"
        alarm = 2
        state["confirmed_by"] = "co_exposure"
    else:
        # One signal on its own is never GET OUT
        if worst == "danger":
            worst = "attention"
        alarm = min(alarm, 1)
        if state["plume"]:
            if SEVERITY.index(worst) < SEVERITY.index("attention"):
                worst, worst_metric = "attention", "plume"
            alarm = 1
    state["level"] = worst if any_live else "offline"
    state["label"] = LABELS[state["level"]]
    state["alarm"] = alarm if any_live else 0
    state["light"] = max(sensor_worst, alarm) if any_live else 0
    state["fill"] = fill
    state["worst_metric"] = worst_metric
    state["co_exposure"] = round(co_exposure, 3)   # 1.0 = sustained-CO GET OUT
    state["ventilation"] = VENT.room(room_id)       # None until there is enough history
    state["window"] = WINDOW.room(room_id)          # window advice; None before the first pass
    hush = HUSH.get(room_id)
    if hush:
        if now >= hush["until"] or state["alarm"] == 0 or state["alarm"] > hush["level"]:
            HUSH.pop(room_id, None)
            why = "time up" if now >= hush["until"] else ("room clear" if state["alarm"] == 0 else "level rose")
            emit_event("hush_end", room=room_id, reason=why)
        else:
            state["hush_s"] = int(hush["until"] - now)
            state["hush_at"], state["hush_by"] = hush.get("at"), hush.get("by")
    state.setdefault("hush_s", 0)
    return state


def overall_state(rooms):
    ranked = [r for r in rooms if r["level"] in SEVERITY]
    worst = max(ranked, key=lambda r: SEVERITY.index(r["level"]), default=None)
    if worst and worst["level"] == "danger":
        return dict(level="danger", label="GET OUT", headline=f"Evacuate {worst['name']}")
    if worst and worst["level"] == "attention":
        if worst["worst_metric"] == "plume":
            return dict(level="attention", label="Attention", headline=f"Possible gas seen in {worst['name']}")
        short = METRICS[worst["worst_metric"]]["short"] if worst["worst_metric"] in METRICS else "gas"
        return dict(level="attention", label="Attention",
                    headline=f"Rising {short} levels in {worst['name']}")
    if any(r["degraded"] or r["level"] == "offline" for r in rooms if r["level"] != "no_device"):
        return dict(level="clear", label="All clear", headline="Some sensors are offline")
    return dict(level="clear", label="All clear", headline="Have a nice day!")


@app.after_request
def cors(resp):
    resp.headers["Access-Control-Allow-Origin"] = "*"
    resp.headers["Access-Control-Allow-Headers"] = "Content-Type"
    resp.headers["Access-Control-Allow-Methods"] = "GET, POST, PATCH, DELETE, OPTIONS"
    return resp


@app.post("/api/ingest")
def ingest():
    d = request.get_json(force=True, silent=True) or {}
    dev_id, room = d.get("device"), d.get("room")
    if not dev_id or not room:
        return jsonify(error="device and room are required"), 400
    now = time.time()
    with LOCK:
        dev = DEVICES.setdefault(dev_id, {"ema": {}})
        reg = SETTINGS["devices"].get(dev_id)
        if reg is None and room in room_names():
            # a bird already set up for a known room (flashed with that ROOM_ID): take it on
            reg = SETTINGS["devices"][dev_id] = {"room": room, "installed": now}
            save_settings()
        if reg is None or reg.get("removed"):
            # new bird waiting for Add bird, or one that was removed: seen, not monitored
            dev.update(kind=d.get("kind"), ip=d.get("ip") or request.remote_addr, room=None,
                       posted_room=room, rssi=d.get("rssi"), fw=d.get("fw"), last_seen=now,
                       unassigned=reg is None, removed=bool(reg and reg.get("removed")),
                       metrics=clean_metrics(d.get("metrics") or {}))
            return jsonify(alarm=0, hush_s=0, vol=SETTINGS["alerts"]["volume"], quiet=False, win=0, light=0)
        room = reg["room"]
        dev.pop("unassigned", None)
        dev.pop("removed", None)
        metrics = clean_metrics(d.get("metrics") or {})
        for pk in ("pm25", "pm10"):
            pm = metrics.get(pk)
            if isinstance(pm, (int, float)):
                prev = dev["ema"].get(pk)
                metrics[pk] = pm if prev is None else prev + PM_SMOOTHING * (pm - prev)
                dev["ema"][pk] = metrics[pk]
        if "co" in metrics:
            update_co_dose(dev, metrics["co"], now)
        if "ch4_ratio" in metrics:
            r = metrics["ch4_ratio"]
            # numbers become % LEL; "warming" and null (sensor not fitted) pass through
            metrics["ch4_lel"] = ch4_lel_from_ratio(r) if isinstance(r, (int, float)) else r
        dev.update(room=room, kind=d.get("kind"), ip=d.get("ip") or request.remote_addr,
                   stream=d.get("stream"), streaming=d.get("streaming"),
                   local_level=d.get("local_level"), sensor_ok=d.get("sensor_ok"),
                   mode=d.get("mode"), bos_usable=d.get("bos_usable"),
                   rssi=d.get("rssi"), fw=d.get("fw"), posted_room=d.get("room"),
                   metrics=metrics, last_seen=now)
        STORE.add_reading(dev_id, room, metrics, now)
        if d.get("stream"):
            cam = CAMERAS.get(dev_id) or CAMERAS.setdefault(dev_id, Camera(dev_id))
            cam.url = d["stream"]
        rs = room_state(room, now)
        track_room(rs)
    # Quiet hours: Elevated alerts wait until morning (speaker quiet, light still on);
    # Danger always sounds.
    quiet = registry.quiet_now(SETTINGS, now)
    hush_s = max(rs["hush_s"], quiet) if (quiet and rs["alarm"] == 1) else rs["hush_s"]
    return jsonify(alarm=rs["alarm"], hush_s=hush_s, vol=SETTINGS["alerts"]["volume"], quiet=bool(quiet),
                   win=window_led(room), light=rs["light"])


def window_led(room):
    """The window advice for a gas node's LED: 1 open a window (blue), 2 close it (purple), 0 neither.
    The node only shows it while the room is clear, so an alarm colour is never hidden."""
    a = (WINDOW.room(room) or {}).get("advice")
    return 1 if a in ("open", "open_brief") else 2 if a == "close" else 0


ALERT_SINCE = {}       # room -> when its current Elevated / Danger stretch began
LAST_WORST = {}        # room -> metric behind its last Elevated / Fair / Danger level (for "back to normal")


def worst_reading(rs):
    """(metric key, value) behind a room's level: the camera plume names the sensor that confirmed it."""
    key = rs.get("worst_metric")
    if key == "plume":
        key = rs.get("confirmed_by") or "plume"
    if key == "co_exposure":
        key = "co"
    if key is None:
        key = LAST_WORST.get(rs["id"])
    m = next((m for m in rs.get("metrics", []) if m.get("key") == key), None)
    return key, (m or {}).get("value")


def track_room(rs):
    """Emit an event when a room's level or plume state changes (caller holds LOCK)."""
    prev = LAST_ROOM.get(rs["id"])
    cur = (rs["level"], bool(rs["plume"]))
    if rs["level"] in ("attention", "danger"):
        ALERT_SINCE.setdefault(rs["id"], time.time())
    elif rs["level"] != "offline":
        ALERT_SINCE.pop(rs["id"], None)
    rs["alert_since"] = ALERT_SINCE.get(rs["id"])
    LAST_ROOM[rs["id"]] = cur
    if prev is None or prev == cur:
        return
    if prev[0] != cur[0]:
        metric, value = worst_reading(rs)
        if rs.get("worst_metric"):
            LAST_WORST[rs["id"]] = metric
        emit_event("level", room=rs["id"], room_name=rs["name"], level=rs["level"], previous=prev[0],
                   alarm=rs["alarm"], worst=rs.get("worst_metric"), confirmed_by=rs.get("confirmed_by"),
                   metric=metric, value=value)
    if prev[1] != cur[1]:
        emit_event("plume" if cur[1] else "plume_clear", room=rs["id"], room_name=rs["name"])


def hush_room(room_id, by="hub screen"):
    """Silence the room's speaker for HUSH_S. Returns (ok, message)."""
    with LOCK:
        rs = room_state(room_id, time.time())
        if rs["alarm"] == 0:
            return False, "nothing to hush: the room is not alarming"
        HUSH[room_id] = dict(until=time.time() + HUSH_S, level=rs["alarm"], by=by, at=time.time())
    emit_event("hush", room=room_id, room_name=rs["name"], level=rs["level"], seconds=HUSH_S, by=by)
    return True, f"hushed for {HUSH_S // 60} min"


def unhush_room(room_id, by="hub screen"):
    with LOCK:
        had = HUSH.pop(room_id, None)
    if had:
        emit_event("hush_end", room=room_id, reason=f"cancelled by {by}")
    return bool(had)


@app.route("/api/hush/<room_id>", methods=["POST", "DELETE"])
def hush(room_id):
    """POST: dismiss the room's alarm sound for HUSH_S. DELETE: sound again now."""
    if room_id not in room_names() and not any(d.get("room") == room_id for d in DEVICES.values()):
        return jsonify(error="unknown room"), 404
    if request.method == "DELETE":
        return jsonify(room=room_id, hushed=False, cancelled=unhush_room(room_id))
    ok, msg = hush_room(room_id, by=(request.get_json(silent=True) or {}).get("by", "hub screen"))
    return (jsonify(room=room_id, hushed=True, seconds=HUSH_S, message=msg) if ok
            else (jsonify(room=room_id, hushed=False, error=msg), 409))


def build_state(now):
    """Everything the dashboard home screen needs (caller holds LOCK)."""
    names = room_names()
    rooms = [room_state(rid, now) for rid in names]
    rooms += [room_state(r, now) for r in {d.get("room") for d in DEVICES.values() if d.get("room")} - set(names)]
    for r in rooms:
        if r["level"] != "no_device":
            track_room(r)    # also catches a room going offline (no posts to notice it)
    with_birds = [r for r in rooms if r["level"] != "no_device"]
    overall = overall_state(rooms)
    overall.update(total_birds=len(with_birds),
                   active_birds=sum(1 for r in with_birds if r["level"] != "offline"),
                   quiet_s=registry.quiet_now(SETTINGS, now))
    return dict(overall=overall, rooms=rooms, time=now)


def build_devices(now):
    """Raw per-device data (caller holds LOCK)."""
    return {k: {**{kk: vv for kk, vv in v.items() if kk != "ema"}, "age_s": round(now - v.get("last_seen", 0), 1),
                "camera": CAMERAS[k].summary() if k in CAMERAS else None}
            for k, v in DEVICES.items()}


def snapshot():
    """(state, devices) for the cloud uploader: the same JSON the dashboard gets."""
    now = time.time()
    with LOCK:
        return build_state(now), build_devices(now)


def apply_command(kind, target, args, by="phone"):
    """Run a command from the cloud (the phone). Returns (ok, result)."""
    if kind == "hush":
        ok, msg = hush_room(target, by=by)
        return ok, {"message": msg}
    if kind == "unhush":
        return True, {"cancelled": unhush_room(target, by=by)}
    if kind == "privacy":
        if "on" not in args:
            return False, {"error": "args.on missing"}
        return True, {"privacy": set_privacy(target, args["on"])}
    if kind == "reref":
        cam = CAMERAS.get(target)
        if not cam:
            return False, {"error": "no camera for that device"}
        cam.reref = True
        return True, {}
    # The phone app's bird and emergency actions run through the same endpoints as the hub screen
    routes = {"selftest": ("POST", f"/api/birds/{target}/selftest", {}),
              "rename": ("PATCH", f"/api/rooms/{target}", {"name": args.get("name"), "icon": args.get("icon")}),
              "emergency": ("POST", "/api/emergency", {"room": target or None, "by": by})}
    if kind in routes:
        method, path, body = routes[kind]
        r = app.test_client().open(path, method=method, json=body)
        out = r.get_json(silent=True) or {}
        return r.status_code < 400, out
    return False, {"error": f"unknown command {kind}"}


@app.get("/api/state")
def state():
    now = time.time()
    with LOCK:
        return jsonify(build_state(now))


@app.get("/api/room/<room_id>")
def room(room_id):
    with LOCK:
        return jsonify(room_state(room_id, time.time()))


@app.get("/api/devices")
def devices():
    now = time.time()
    with LOCK:
        return jsonify(build_devices(now))


@app.post("/api/reref/<device_id>")
def reref(device_id):
    cam = CAMERAS.get(device_id)
    if not cam:
        return jsonify(error="no camera for that device"), 404
    cam.reref = True
    return jsonify(ok=True)


@app.route("/api/privacy/<device_id>", methods=["GET", "POST"])
def privacy(device_id):
    """GET: is privacy mode on? POST {"on": true|false}: switch it (detection keeps running)."""
    if request.method == "POST":
        d = request.get_json(force=True, silent=True) or {}
        if "on" not in d:
            return jsonify(error='send {"on": true} or {"on": false}'), 400
        set_privacy(device_id, d["on"])
    return jsonify(device=device_id, privacy=bool(SETTINGS["privacy"].get(device_id, False)))


def record_status(cam):
    rec = cam.recording
    if not rec:
        return dict(device=cam.id, recording=False)
    return dict(device=cam.id, recording=True, label=rec["label"], dir=rec["dir"], frames=rec["n"],
                seconds_left=round(max(0.0, rec["until"] - time.time()), 1), marks=rec["marks"])


@app.route("/api/record/<device_id>", methods=["GET", "POST"])
def record(device_id):
    cam = CAMERAS.get(device_id)
    if not cam:
        return jsonify(error="no camera for that device"), 404
    if request.method == "GET":
        return jsonify(record_status(cam))
    if cam.privacy:
        return jsonify(error="privacy mode is on for this camera; recording is off"), 409
    if cam.recording:
        return jsonify(error="already recording", **record_status(cam)), 409
    label = "".join(c for c in request.args.get("label", "clip") if c.isalnum() or c in "-_")[:40] or "clip"
    try:
        seconds = min(RECORD_MAX_S, max(1.0, float(request.args.get("seconds", 60))))
    except ValueError:
        return jsonify(error="seconds must be a number"), 400
    path = os.path.join(CLIPS_DIR, device_id, time.strftime("%Y%m%d_%H%M%S") + "_" + label)
    os.makedirs(path, exist_ok=True)
    cam.recording = dict(dir=path, label=label, until=time.time() + seconds, n=0, marks=[],
                         meta=open(os.path.join(path, "meta.jsonl"), "w"))
    log.info("%s: recording %s for %.0f s", device_id, path, seconds)
    return jsonify(record_status(cam))


@app.post("/api/record/<device_id>/mark")
def record_mark(device_id):
    cam = CAMERAS.get(device_id)
    if not cam or not cam.recording:
        return jsonify(error="not recording"), 409
    ev = request.args.get("event")
    if ev not in ("gas_on", "gas_off"):
        return jsonify(error="event must be gas_on or gas_off"), 400
    cam.recording["marks"].append([time.time(), ev])
    return jsonify(record_status(cam))


@app.post("/api/record/<device_id>/stop")
def record_stop(device_id):
    cam = CAMERAS.get(device_id)
    if not cam or not cam.recording:
        return jsonify(error="not recording"), 409
    rec = finish_recording(cam, "stopped")
    return jsonify(device=device_id, recording=False, dir=rec["dir"], frames=rec["n"])


def _clip_dirs(device_id):
    root = os.path.join(CLIPS_DIR, device_id)
    if "/" in device_id or device_id.startswith(".") or not os.path.isdir(root):
        return root, []
    return root, sorted((d for d in os.listdir(root) if os.path.isdir(os.path.join(root, d))), reverse=True)


@app.get("/api/clips/<device_id>")
def clips(device_id):
    """Recorded clips for this camera, newest first (download each as /api/clips/<device>/<name>.zip)."""
    root, names = _clip_dirs(device_id)
    out = []
    for name in names[:20]:
        d = os.path.join(root, name)
        n = sum(1 for f in os.listdir(d) if f.endswith(".jpg"))
        out.append(dict(name=name, frames=n, finished=os.path.exists(os.path.join(d, "truth.json")),
                        url=f"/api/clips/{device_id}/{name}.zip"))
    return jsonify(device=device_id, clips=out)


@app.get("/api/clips/<device_id>/<name>.zip")
def clip_zip(device_id, name):
    """One clip as a zip (frames + meta.jsonl + truth.json), to send for tuning."""
    import io
    import zipfile
    root, names = _clip_dirs(device_id)
    if name == "latest" and names:
        name = names[0]
    if name not in names:
        return jsonify(error="no such clip"), 404
    d = os.path.join(root, name)
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_STORED) as z:   # JPEGs don't compress further
        for f in sorted(os.listdir(d)):
            z.write(os.path.join(d, f), f"{name}/{f}")
    return Response(buf.getvalue(), mimetype="application/zip",
                    headers={"Content-Disposition": f'attachment; filename="haven_{device_id}_{name}.zip"'})


# ---------------------------------------------------------------------------
# Hub screens: history, events, settings, rooms & birds, hub status
# ---------------------------------------------------------------------------
HUB_VERSION = "2.5.0"


@app.get("/api/hub")
def hub_info():
    return jsonify(version=HUB_VERSION, **SETTINGS["hub"], **registry.hub_status(CLOUD))


@app.post("/api/pair")
def pair_phone():
    """A one-time code (and QR link) that lets one phone join this home in the Haven app, no sign-in.
    Only the hub's own screen may ask: seeing it is the proof of access, so a phone on the hotspot
    cannot make codes for itself."""
    if request.remote_addr not in ("127.0.0.1", "::1"):
        return jsonify(error="codes are only shown on the hub's own screen"), 403
    if CLOUD is None:
        return jsonify(error="this hub is not linked to the Haven app (no cloud.env)"), 409
    try:
        p = CLOUD.create_pair_code()
    except urllib.error.HTTPError as e:   # Supabase answered but refused: say why (schema not updated?)
        detail = e.read().decode(errors="replace")[:300]
        log.warning("pair: Supabase refused the code (%s): %s", e.code, detail)
        return jsonify(error=f"the Haven app refused the code ({e.code}); run code/cloud/schema.sql again in Supabase"), 502
    except Exception as e:   # offline
        log.warning("pair: could not create a code: %s", e)
        return jsonify(error="could not reach the Haven app; check the hub's internet"), 503
    emit_event("phone_code", room=None, by="hub screen")
    return jsonify(code=p["code"], url=p["url"], expires_in=round(p["expires"] - time.time()))


@app.route("/api/settings", methods=["GET", "POST"])
def settings_api():
    """GET everything the Settings pages show; POST a partial update, e.g. {"alerts": {"volume": 60}}."""
    if request.method == "POST":
        with LOCK:
            changes = request.get_json(force=True, silent=True) or {}
            registry.patch(SETTINGS, changes)
            save_settings()
        if isinstance(changes.get("display"), dict) and "brightness" in changes["display"]:
            registry.set_backlight(SETTINGS["display"]["brightness"])
        emit_event("settings", sections=sorted((request.get_json(silent=True) or {}).keys()))
    keys = ("rooms", "alerts", "display", "sharing", "network", "software", "hub")
    return jsonify({k: SETTINGS[k] for k in keys})


def _span():
    now = time.time()
    try:
        until = float(request.args.get("until", now))
        since = float(request.args["since"]) if "since" in request.args else until - float(request.args.get("hours", 24)) * 3600
    except ValueError:
        since, until = now - 86400, now
    return since, until


@app.get("/api/history")
def history_api():
    """One metric in one room over time: ?room=kitchen&metric=co&hours=24 (bucketed, gaps marked)."""
    room, metric = request.args.get("room"), request.args.get("metric")
    if metric not in METRICS or not room:
        return jsonify(error="room and metric (one of %s) are required" % ", ".join(METRICS)), 400
    since, until = _span()
    out = STORE.history(room, metric, since, until, buckets=int(request.args.get("buckets", 180)))
    m = METRICS[metric]
    return jsonify(room=room, metric=metric, since=since, until=until, unit=m["unit"],
                   thresholds={"fair": m["fair"], "elevated": m["attention"], "danger": m["danger"]}, **out)


EXPORTS = {}           # token -> (expires, filename, bytes): files a phone can fetch by QR code
EXPORT_TTL_S = 900


@app.post("/api/exports")
def export_create():
    """Keep a file made on the hub screen (the History CSV) for 15 minutes, so a phone on the same
    Wi-Fi can download it from the QR code. Body: the file; ?name=haven-history.csv"""
    body = request.get_data(cache=False)
    if not body or len(body) > 5_000_000:
        return jsonify(error="send the file as the request body (5 MB max)"), 400
    now = time.time()
    for t in [t for t, e in EXPORTS.items() if e[0] < now]:
        EXPORTS.pop(t, None)
    name = re.sub(r"[^A-Za-z0-9._-]", "", request.args.get("name", "")) or "haven-history.csv"
    token = secrets.token_urlsafe(12)
    EXPORTS[token] = (now + EXPORT_TTL_S, name, body)
    return jsonify(url=f"/api/exports/{token}/{name}", expires=now + EXPORT_TTL_S)


@app.get("/api/exports/<token>/<name>")
def export_get(token, name):
    e = EXPORTS.get(token)
    if not e or e[0] < time.time():
        return Response("This link has expired. Make a new QR code on the hub.", 404, mimetype="text/plain")
    return Response(e[2], mimetype="text/csv",
                    headers={"Content-Disposition": f'attachment; filename="{e[1]}"', "Cache-Control": "no-store"})


@app.get("/api/events")
def events_api():
    """The History log: ?hours=168 (newest first)."""
    since, until = _span()
    return jsonify(events=STORE.events(since, until, limit=int(request.args.get("limit", 500))))


def _bird(room, now):
    """A room's bird for the Birds screens: its devices, health, sensors and maintenance."""
    regs = {d: r for d, r in SETTINGS["devices"].items() if r.get("room") == room["id"] and not r.get("removed")}
    devs = [(d, DEVICES.get(d, {})) for d in regs]
    live = [(d, v) for d, v in devs if now - v.get("last_seen", 0) < STALE_S]
    rssis = [v["rssi"] for _, v in live if isinstance(v.get("rssi"), (int, float))]
    rssi = min(rssis) if rssis else None
    bars = None if rssi is None else (4 if rssi > -60 else 3 if rssi > -67 else 2 if rssi > -75 else 1)
    installed = min((r.get("installed", now) for r in regs.values()), default=None)
    sensors, due = [], 0
    for key, label, chem in registry.SENSORS:
        owner = next((d for d, v in devs if key in v.get("metrics", {})), None)
        cal = max((r.get("calibrated", {}).get(key, 0) for r in regs.values()), default=0) or installed
        is_due = bool(cal and now - cal > registry.CALIBRATION_DAYS * 86400)
        due += is_due
        sensors.append(dict(key=key, label=label, chem=chem, device=owner, calibrated=cal, due=is_due))
    status = ("offline" if not live else "weak" if bars is not None and bars <= 1
              else "calibration_due" if due else "online")
    selftest = max((r.get("selftest") or {} for r in regs.values()), key=lambda x: x.get("ts", 0), default={})
    return dict(room=room["id"], name=room["name"], icon=room.get("icon", "home"), code=room.get("code"),
                status=status, devices=[dict(id=d, kind=v.get("kind"), online=(d, v) in live, ip=v.get("ip"),
                                             fw=v.get("fw"), rssi=v.get("rssi"), last_seen=v.get("last_seen"))
                                        for d, v in devs],
                rssi=rssi, bars=bars, battery=None, firmware=next((v.get("fw") for _, v in live if v.get("fw")), None),
                installed=installed, last_offline=STORE.last_offline(room["id"]), last_selftest=selftest.get("ts"),
                selftest=selftest, sensors=sensors)


@app.get("/api/birds")
def birds_api():
    now = time.time()
    with LOCK:
        birds = [_bird(r, now) for r in SETTINGS["rooms"]]
    return jsonify(birds=birds, icons=registry.ROOM_ICONS)


@app.get("/api/birds/discover")
def birds_discover():
    """New birds talking to the hub that aren't set up yet (Add bird, step 2)."""
    now = time.time()
    with LOCK:
        found = [dict(id=d, kind=v.get("kind"), rssi=v.get("rssi"), seen_s=round(now - v.get("last_seen", 0)),
                      posted_room=v.get("posted_room"))
                 for d, v in DEVICES.items() if v.get("unassigned") and now - v.get("last_seen", 0) < 60]
    return jsonify(found=found)


@app.post("/api/birds")
def bird_add():
    """Add bird, step 3: {devices: [ids], name, icon} puts those birds in a new room
    (or {room: id} for an existing one). Without devices, takes every bird found."""
    d = request.get_json(force=True, silent=True) or {}
    now = time.time()
    with LOCK:
        ids = d.get("devices") or [k for k, v in DEVICES.items() if v.get("unassigned")]
        if not ids:
            return jsonify(error="no new bird found"), 409
        room_id = d.get("room")
        if not room_id:
            name = (d.get("name") or "").strip()[:40]
            if not name:
                return jsonify(error="name the room"), 400
            room_id = registry.slug(name, set(room_names()))
            room = {"id": room_id, "name": name, "icon": d.get("icon") if d.get("icon") in registry.ROOM_ICONS else "home"}
            room["code"] = registry.bird_code(name, SETTINGS["rooms"])
            SETTINGS["rooms"].append(room)
        elif room_id not in room_names():
            return jsonify(error="unknown room"), 404
        for dev_id in ids:
            SETTINGS["devices"][dev_id] = {"room": room_id, "installed": now}
            DEVICES.get(dev_id, {}).pop("unassigned", None)
        save_settings()
    emit_event("bird_added", room=room_id, room_name=room_names()[room_id], devices=ids)
    return jsonify(room=room_id, devices=ids)


@app.route("/api/rooms/<room_id>", methods=["PATCH"])
def room_edit(room_id):
    """Rename a room or change its icon: {name, icon}."""
    d = request.get_json(force=True, silent=True) or {}
    with LOCK:
        room = room_cfg(room_id)
        if not room:
            return jsonify(error="unknown room"), 404
        if (d.get("name") or "").strip():
            room["name"] = d["name"].strip()[:40]
        if d.get("icon") in registry.ROOM_ICONS:
            room["icon"] = d["icon"]
        save_settings()
    emit_event("room_renamed", room=room_id, room_name=room["name"])
    return jsonify(room)


@app.delete("/api/birds/<room_id>")
def bird_remove(room_id):
    """Remove a room's bird: it stops being monitored; its readings stay in History."""
    with LOCK:
        room = room_cfg(room_id)
        if not room:
            return jsonify(error="unknown room"), 404
        for dev_id, reg in SETTINGS["devices"].items():
            if reg.get("room") == room_id:
                reg["removed"] = time.time()
                if dev_id in DEVICES:
                    DEVICES[dev_id]["room"] = None
                    DEVICES[dev_id]["removed"] = True
        SETTINGS["rooms"] = [r for r in SETTINGS["rooms"] if r["id"] != room_id]
        HUSH.pop(room_id, None)
        save_settings()
    emit_event("bird_removed", room=room_id, room_name=room["name"])
    return jsonify(removed=room_id)


def _chirp(ip):
    try:
        urllib.request.urlopen(f"http://{ip}/song?name=attention", timeout=1.5).read()
    except Exception:
        pass


@app.post("/api/birds/<room_id>/selftest")
def bird_selftest(room_id):
    """Check every sensor of the room's bird: reporting a live, valid reading, and calibration.
    The gas node also plays its Attention song once (the alarm may chirp)."""
    now = time.time()
    with LOCK:
        room = room_cfg(room_id)
        if not room:
            return jsonify(error="unknown room"), 404
        bird = _bird(room, now)
        results = []
        for s in bird["sensors"]:
            dev = DEVICES.get(s["device"] or "", {})
            val = dev.get("metrics", {}).get(s["key"])
            live = now - dev.get("last_seen", 0) < STALE_S
            if not live or val is None:
                res = "no_reading"
            elif val == "warming":
                res = "warming"
            elif s["due"]:
                res = "needs_calibration"
            else:
                res = "passed"
            results.append(dict(key=s["key"], label=s["label"], result=res))
        record = {"ts": now, "results": results,
                  "passed": sum(r["result"] == "passed" for r in results), "total": len(results)}
        for reg in SETTINGS["devices"].values():
            if reg.get("room") == room_id and not reg.get("removed"):
                reg["selftest"] = record
        save_settings()
        gas_ips = [d["ip"] for d in bird["devices"] if d["kind"] == "gas" and d["online"] and d["ip"]]
    for ip in gas_ips:
        threading.Thread(target=_chirp, args=(ip,), daemon=True).start()
    emit_event("selftest", room=room_id, room_name=room["name"], passed=record["passed"], total=record["total"])
    return jsonify(record)


@app.post("/api/birds/<room_id>/calibrate")
def bird_calibrate(room_id):
    """Record a calibration for the room's sensors: {metrics: [...]} (default: all)."""
    d = request.get_json(force=True, silent=True) or {}
    keys = d.get("metrics") or [k for k, _, _ in registry.SENSORS]
    now = time.time()
    with LOCK:
        if not room_cfg(room_id):
            return jsonify(error="unknown room"), 404
        for reg in SETTINGS["devices"].values():
            if reg.get("room") == room_id and not reg.get("removed"):
                reg.setdefault("calibrated", {}).update({k: now for k in keys})
        save_settings()
    emit_event("calibrated", room=room_id, room_name=room_names().get(room_id), metrics=keys)
    return jsonify(calibrated=keys, ts=now)


@app.post("/api/emergency")
def emergency():
    """"Alert emergency services" on the hub screen. The hub has no phone line: this records the
    request and pushes it to the household's phones (cloud), and the screen tells people to call."""
    d = request.get_json(force=True, silent=True) or {}
    emit_event("emergency", room=d.get("room"), by=d.get("by", "hub screen"),
               contact=SETTINGS.get("alerts", {}).get("emergency_contact") or None)
    return jsonify(ok=True, contact=SETTINGS.get("alerts", {}).get("emergency_contact") or None)


@app.get("/api/airflow")
def airflow_api():
    """How air moves: each room's fresh-air rate and where its air comes from (from CO2, particles
    and fumes in the stored readings), plus what each camera sees moving right now."""
    now = time.time()
    if VENT.result["at"] is None:
        VENT.result = ventilation.analyse(STORE, list(room_names()), now)
    with LOCK:
        cams = {dev: cam.summary().get("airflow") for dev, cam in CAMERAS.items()}
    return jsonify({**VENT.result, "cameras": cams})


@app.get("/api/window")
def window_api():
    """Window advice for every room (open / open_brief / keep_closed / check_window / close /
    none, with the reasons), whether a window was marked open, any unconfirmed airflow change,
    where rising pollution comes from, and the outdoor measurements (with their sources) it was
    judged against."""
    if not WINDOW.shown:
        WINDOW.evaluate()
    return jsonify(WINDOW.result())


@app.post("/api/window/<room_id>")
def window_set(room_id):
    """Tell the hub a window is open or closed: {"open": true | false}, or null to clear the mark
    (the sensors' guess then only ever gives "check for an open window")."""
    if room_id not in room_names():
        return jsonify(error="unknown room"), 404
    d = request.get_json(force=True, silent=True) or {}
    is_open = d.get("open")
    if is_open not in (True, False, None):
        return jsonify(error='"open" must be true, false or null'), 400
    WINDOW.set_manual(room_id, is_open, by=d.get("by", "hub screen"))
    return jsonify(room=room_id, open=is_open)


def _rain_now():
    """The radar rain reading at the site, fetched now if the last try is over RAIN_EVERY_S old."""
    rain, now = WINDOW.outdoor.rain, time.time()
    if now - rain.last_try >= outdoor.RAIN_EVERY_S:
        rain.refresh(now)
    ob = rain.get(now).get("rain")
    return dict(raining=None if ob is None else ob["value"] > 0, reading=ob, error=rain.error, at=now)


@app.get("/api/rain")
def rain_get():
    """Radar rain at the site right now (NOAA MRMS; see outdoor.py). "raining" is null when not known."""
    return jsonify(_rain_now())


@app.post("/api/rain/check")
def rain_check():
    """Someone says what they see outside, {"raining": true | false, "by": ...}: logged next to the radar
    reading at that moment (event "rain_check"), to check the radar against reality."""
    d = request.get_json(force=True, silent=True) or {}
    seen = d.get("raining")
    if seen not in (True, False):
        return jsonify(error='"raining" must be true or false'), 400
    r = _rain_now()
    ob = r["reading"] or {}
    agree = None if r["raining"] is None else r["raining"] == seen
    emit_event("rain_check", seen=seen, radar=r["raining"], rate=ob.get("value"), file=ob.get("file"),
               cell=ob.get("id"), agree=agree, by=d.get("by", "hub screen"))
    return jsonify(seen=seen, agree=agree, **r)


@app.post("/api/system/restart")
def system_restart():
    """Restart the Pi (needs passwordless sudo for reboot, as set up by pi/setup.sh)."""
    emit_event("hub_restart")
    try:
        subprocess.Popen(["sudo", "-n", "/sbin/reboot"])
    except Exception as e:
        return jsonify(error=str(e)), 500
    return jsonify(restarting=True)


@app.get("/video/<device_id>.mjpg")
def video(device_id):
    cam = CAMERAS.get(device_id)
    if not cam:
        return jsonify(error="no camera for that device"), 404

    raw = request.args.get("raw") == "1"   # ?raw=1: plain camera, no detection overlay

    def frames():
        if raw:
            cam.raw_viewers += 1
        else:
            cam.viewers += 1
        seq = -1
        last_sent = 0.0
        try:
            while True:
                if cam.privacy:
                    # Re-send the placeholder now and then so the viewer's connection stays alive
                    if seq != "privacy" or time.time() - last_sent > 2:
                        seq, jpg = "privacy", PRIVACY_JPEG
                    else:
                        jpg = None
                else:
                    cur = cam.raw_seq if raw else cam.jpeg_seq
                    if cur != seq:
                        seq, jpg = cur, (cam.raw_jpeg if raw else cam.jpeg)
                    else:
                        jpg = None
                if jpg is not None:
                    last_sent = time.time()
                    yield (b"--frame\r\nContent-Type: image/jpeg\r\nContent-Length: %d\r\n\r\n" % len(jpg)
                           + jpg + b"\r\n")
                time.sleep(0.05)
        finally:
            if raw:
                cam.raw_viewers -= 1
            else:
                cam.viewers -= 1

    return Response(frames(), mimetype="multipart/x-mixed-replace; boundary=frame",
                    headers={"Cache-Control": "no-cache"})


@app.get("/")
def dashboard():
    return send_from_directory(DIST, "index.html")


if __name__ == "__main__":
    import cloud   # Supabase uploader: off unless ~/.haven/cloud.env exists (see code/cloud/README.md)
    CLOUD = cloud.start(snapshot, apply_command, EVENT_LISTENERS)
    VENT.start()
    WINDOW.start()
    # HAVEN_PORT lets you test on a Mac, where port 5000 belongs to AirPlay Receiver
    app.run(host="0.0.0.0", port=int(os.environ.get("HAVEN_PORT", 5000)), threaded=True)
