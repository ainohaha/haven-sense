#!/usr/bin/env python3
"""Pretend camera node, for testing the hub and dashboard without hardware.

Streams a synthetic textured scene as MJPEG (same format as the firmware) and sends
heartbeats to the hub. Every cycle it adds a rising heat-shimmer "plume" (a small
moving displacement field, like a real refractive disturbance) for a few seconds.

The heartbeats also carry made-up readings for the SEN66, CO and methane sensors, in
the same format as the firmware. Methane "warms up" for the first 20 s, and every
CO_CYCLE_S seconds CO climbs through "High" to "Danger" and back down.

  python3 fake_node.py                     # hub on localhost:8000, stream on :8081
  python3 fake_node.py --no-plume          # sensors only (easier to watch the cards)
  python3 fake_node.py --hub 10.42.0.1:8000 --id node02 --port 8082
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
import numpy as np

W, H, FPS = 320, 240, 10
CLEAR_S, PLUME_S = 20, 8      # plume for PLUME_S seconds every CLEAR_S + PLUME_S
CO_CYCLE_S = 90               # CO episode: rises from 40 s into the cycle, peaks ~80 ppm at 60 s
CH4_WARMUP_S = 20

rng = np.random.default_rng(1)
base = cv2.GaussianBlur(rng.integers(0, 255, (H, W)).astype(np.float32), (0, 0), 1.6)
base = cv2.normalize(base, None, 40, 220, cv2.NORM_MINMAX)
base[:, :60] = 128            # plain wall strip: too little texture, the hub should ignore it
yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
frame_lock = threading.Lock()
latest = b""
seq = 0


PLUME = True


def plume_on(t):
    return PLUME and t % (CLEAR_S + PLUME_S) >= CLEAR_S


def fake_readings(t):
    """Plausible indoor values with a little drift, plus a CO episode each cycle."""
    c = t % CO_CYCLE_S
    co = 0.0
    if 40 <= c < 60:
        co = 80 * (c - 40) / 20          # ramp up through Elevated / High / Danger
    elif 60 <= c < 75:
        co = 80 * (1 - (c - 60) / 15)    # and back down
    n = lambda a: random.uniform(-a, a)
    return {
        "hw": "sen66,co,ch4",
        "co": max(0.0, co + n(0.4)),
        "co2": 610 + 40 * math.sin(t / 30) + n(5),
        "voc": 100 + 15 * math.sin(t / 45) + n(3),
        "nox": 1 + max(0.0, n(1)),
        "pm25": 5 + 2 * math.sin(t / 20) + n(0.5),
        "t": 21.8 + n(0.1),
        "rh": 41 + n(0.5),
        "ch4": 420 + n(4),
        "ch4b": 418,
        "ch4w": max(0, int(CH4_WARMUP_S - t)),
    }


def render(t):
    dx = np.zeros((H, W), np.float32)
    dy = np.zeros((H, W), np.float32)
    if plume_on(t):
        # rising column of warm air above (200, 230): ~0.6 px wobbling displacement
        cx = 200 + 6 * np.sin(yy / 23 + t * 2)
        mask = np.exp(-((xx - cx) / 22) ** 2) * (yy > 30) * (yy < 230)
        dx = (0.6 * np.sin(yy / 7 + t * 9) * mask).astype(np.float32)
        dy = (0.4 * np.cos(xx / 9 + t * 7) * mask).astype(np.float32)
    img = cv2.remap(base, xx + dx, yy + dy, cv2.INTER_LINEAR)
    img = img + rng.normal(0, 1.2, img.shape)   # sensor noise
    return np.clip(img, 0, 255).astype(np.uint8)


def camera_loop():
    global latest, seq
    t0 = time.time()
    was = None
    while True:
        t = time.time() - t0
        if plume_on(t) != was:
            was = plume_on(t)
            print(f"[{t:6.1f}s] fake scene: {'PLUME' if was else 'clear'}")
        jpg = cv2.imencode(".jpg", render(t), [cv2.IMWRITE_JPEG_QUALITY, 92])[1].tobytes()
        with frame_lock:
            latest, seq = jpg, seq + 1
        time.sleep(1 / FPS)


class Stream(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path != "/stream":
            self.send_error(404)
            return
        self.send_response(200)
        self.send_header("Content-Type", "multipart/x-mixed-replace;boundary=123456789000000000000987654321")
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
                self.wfile.write(b"\r\n--123456789000000000000987654321\r\n"
                                 b"Content-Type: image/jpeg\r\nContent-Length: %d\r\n\r\n" % len(jpg) + jpg)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def log_message(self, *a):
        pass


def heartbeat_loop(args):
    alarm = None
    t0 = time.time()
    while True:
        r = fake_readings(time.time() - t0)
        extra = "&".join(f"{k}={v:.1f}" if isinstance(v, float) else f"{k}={v}" for k, v in r.items())
        url = (f"http://{args.hub}/api/node/heartbeat?id={args.id}&ip=127.0.0.1"
               f"&port={args.port}&rssi=-52&mode=hub&{extra}")
        try:
            a = json.loads(urllib.request.urlopen(url, timeout=2).read())["alarm"]
            if a != alarm:
                alarm = a
                print(f"hub says: {'ALARM -> red LED + chirp' if a else 'clear -> green LED'}")
        except Exception as e:
            print("hub unreachable:", e)
        time.sleep(1)


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--hub", default="localhost:8000")
    ap.add_argument("--id", default="node01")
    ap.add_argument("--port", type=int, default=8081)
    ap.add_argument("--no-plume", action="store_true", help="never show a camera plume")
    args = ap.parse_args()
    PLUME = not args.no_plume
    threading.Thread(target=camera_loop, daemon=True).start()
    threading.Thread(target=heartbeat_loop, args=(args,), daemon=True).start()
    print(f"fake node {args.id}: stream on :{args.port}/stream, hub {args.hub}")
    ThreadingHTTPServer(("0.0.0.0", args.port), Stream).serve_forever()
