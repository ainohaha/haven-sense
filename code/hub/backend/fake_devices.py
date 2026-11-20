#!/usr/bin/env python3
"""Pretend to be the gas node and the air-quality unit, for testing the hub and
dashboard without hardware. Posts the same JSON the two sketches send, every 2 s.

The fake gas node also serves a camera stream (like the node's :81/stream): a still
textured scene, grayscale, JPEG quality 92. Every 28 s it adds a rising heat-shimmer
"plume" for 8 s (a small moving displacement field, like a real refractive
disturbance), which the hub's BOS detector should pick up.

Every 90 s the gas node also has a CO episode: rising from 40 s, Danger (>= 70 ppm)
around 50-60 s, clear again by 75 s. Methane reports "warming" for the first 20 s.

  python fake_devices.py                       # hub on localhost:5000
  python fake_devices.py --hub localhost:8010  # Mac test port
  python fake_devices.py --no-co               # camera plumes only
  python fake_devices.py --no-plume            # gas readings only
  python fake_devices.py --no-plume --co-hold 400   # sustained CO, no plume: GET OUT after ~4 min
  python fake_devices.py --room kitchen --no-aqi
  python fake_devices.py --scenario hand_jet   # stream a test scene (see scenes.py), looped
"""
import argparse
import json
import math
import random
import threading
import time
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import cv2

import scenes

FPS = 10
OPTS = argparse.Namespace(plume=True, co=True, co_hold=None, scenario="loop")
T0 = time.time()
frame_lock = threading.Lock()
latest, seq = b"", 0


def camera_loop():
    """Streams a scene from scenes.py, looping it (default "loop": plume every 28 s for 8 s)."""
    global latest, seq
    scene = scenes.Scene(OPTS.scenario if OPTS.plume else "still", fps=FPS)
    was = None
    while True:
        t = (time.time() - T0) % scene.duration
        if scene.gas_on(t) != was:
            was = scene.gas_on(t)
            print(f"[{t:6.1f}s] fake camera ({scene.name}): {'GAS' if was else 'clear'}")
        jpg = cv2.imencode(".jpg", scene.frame(t), [cv2.IMWRITE_JPEG_QUALITY, 92])[1].tobytes()
        with frame_lock:
            latest, seq = jpg, seq + 1
        time.sleep(1 / FPS)


class Stream(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path != "/stream":
            self.send_error(404)
            return
        self.send_response(200)
        self.send_header("Content-Type", "multipart/x-mixed-replace;boundary=havenframeboundary")
        self.end_headers()
        last = -1
        try:
            while True:
                with frame_lock:
                    jpg, s = latest, seq
                if s == last:
                    time.sleep(0.01)
                    continue
                last = s
                self.wfile.write(b"\r\n--havenframeboundary\r\n"
                                 b"Content-Type: image/jpeg\r\nContent-Length: %d\r\n\r\n" % len(jpg) + jpg)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def log_message(self, *a):
        pass


def post(hub, body):
    req = urllib.request.Request(f"http://{hub}/api/ingest", data=json.dumps(body).encode(),
                                 headers={"Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=2) as r:
            return json.loads(r.read()).get("alarm")
    except Exception as e:  # hub down: keep going, like the boards do
        return f"error: {e}"


def co_ppm(t):
    if OPTS.co_hold is not None:
        return max(0.0, OPTS.co_hold + random.uniform(-1, 1))
    if not OPTS.co:
        return random.uniform(0, 2)
    s = t % 90
    if s < 40:
        return random.uniform(0, 2)
    if s < 55:
        return (s - 40) / 15 * 80          # ramps to 80 ppm
    if s < 75:
        return 80 * (75 - s) / 20
    return random.uniform(0, 2)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--hub", default="localhost:5000")
    ap.add_argument("--room", default="kids_bedroom")
    ap.add_argument("--cam-port", type=int, default=8081)
    ap.add_argument("--no-aqi", action="store_true")
    ap.add_argument("--no-gas", action="store_true")
    ap.add_argument("--no-plume", action="store_true", help="camera never shows a plume")
    ap.add_argument("--no-co", action="store_true", help="no CO episodes")
    ap.add_argument("--scenario", default="loop", choices=list(scenes.SCENES),
                    help="camera scene to stream (see scenes.py), looped")
    ap.add_argument("--co-hold", type=float, metavar="PPM",
                    help="hold CO steady at this level (sustained-CO test: 400 ppm reaches GET OUT in about 4 min)")
    a = ap.parse_args()
    OPTS.plume, OPTS.co, OPTS.co_hold, OPTS.scenario = not a.no_plume, not a.no_co, a.co_hold, a.scenario

    stream = None
    if not a.no_gas:
        threading.Thread(target=camera_loop, daemon=True).start()
        server = ThreadingHTTPServer(("0.0.0.0", a.cam_port), Stream)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        stream = f"http://127.0.0.1:{a.cam_port}/stream"
        print(f"fake camera on {stream}")

    while True:
        t = time.time() - T0
        if not a.no_gas:
            co = co_ppm(t)
            body = {"device": "node-fake", "room": a.room, "kind": "gas", "ip": "127.0.0.1",
                    "stream": stream, "streaming": 1, "mode": "hub", "bos_usable": 0,
                    "local_level": 2 if co >= 70 else 1 if co >= 30 else 0,
                    "metrics": {"co": round(co, 1), "ch4_mv": round(420 + random.uniform(-5, 5)),
                                "ch4_ratio": "warming" if t < 20 else round(1 + random.uniform(-0.03, 0.03), 2)}}
            alarm = post(a.hub, body)
            print(f"[{t:6.1f}s] gas: co {co:5.1f} ppm  -> hub alarm {alarm}")
        if not a.no_aqi:
            body = {"device": "aqi-fake", "room": a.room, "kind": "aqi", "ip": "127.0.0.1", "sensor_ok": True,
                    "metrics": {"pm1": 3.1, "pm25": round(6 + 2 * math.sin(t / 20), 1), "pm4": 7.0, "pm10": 8.2,
                                "rh": 42.0, "temp": 21.6, "voc": round(100 + 10 * math.sin(t / 30)),
                                "nox": 1, "co2": round(640 + 40 * math.sin(t / 25))}}
            post(a.hub, body)
        time.sleep(2)


if __name__ == "__main__":
    main()
