#!/usr/bin/env python3
"""Haven hub backend (runs on the Raspberry Pi).

  - Nodes call  GET /api/node/heartbeat?id=node01&ip=10.42.0.23&rssi=-55&mode=hub&hw=sen66,co,ch4&co=0&co2=612...
    every second. That registers the node's address and carries its sensor readings
    (sensors.py turns them into the room screen's cards). The reply {"alarm":true|false}
    drives the node's red LED and chirp: true for a camera plume or any card at "danger".
  - For each node a worker thread pulls http://<node>:81/stream, runs BOS (bos.py)
    and keeps the latest plume-overlay frame.
  - The dashboard connects to  /ws  (WebSocket). It gets a state snapshot twice a
    second and can send {"type":"ack"} or {"type":"reref","node":"node01"}.
  - /video/<node>.mjpg is the live plume-overlay feed shown in the dashboard.
  - Everything else is served from ../dist (the built dashboard).

Run:  python3 haven_hub.py            (config in config.json next to this file)
"""

import asyncio
import os
import json
import logging
import pathlib
import threading
import time
import urllib.request

import cv2
import numpy as np
from aiohttp import WSMsgType, web

import sensors
from bos import BOSDetector

ROOT = pathlib.Path(__file__).resolve().parent
CONFIG = json.loads((ROOT / "config.json").read_text())
METRICS = CONFIG.get("metrics", [])
METRIC_BY_KEY = {m["key"]: m for m in METRICS}
SENSOR_CFG = CONFIG.get("sensors", {})
PLUME_LEVEL = CONFIG.get("plume_level", "danger")
READING_KEYS = {m["key"] for m in METRICS} | {"ch4b", "ch4w", "t", "rh"}
DIST = (ROOT.parent / "dist").resolve()
EVENTS_FILE = ROOT / "events.json"
ONLINE_S = 10        # node counts as online if it sent a heartbeat this recently
STREAM_STALE_S = 5   # no frame this long = stream down
OVERLAY_FPS = 10

log = logging.getLogger("haven")


def placeholder_jpeg(text):
    img = np.full((480, 640, 3), 40, np.uint8)
    cv2.putText(img, text, (24, 250), cv2.FONT_HERSHEY_SIMPLEX, 0.8, (220, 220, 220), 2, cv2.LINE_AA)
    return cv2.imencode(".jpg", img)[1].tobytes()


class Node:
    def __init__(self, node_id, cfg):
        self.id = node_id
        self.room = cfg.get("room", node_id)
        self.label = cfg.get("label", node_id)
        self.ip = None
        self.stream_port = 81
        self.rssi = None
        self.mode = None          # "hub" or "fallback", as reported by the node
        self.last_seen = 0.0
        self.last_frame = 0.0
        self.fps = 0.0
        self.detector = BOSDetector(CONFIG.get("bos"))
        self.status = self.detector.status()
        self.reref = False
        self.viewers = 0
        self.jpeg = placeholder_jpeg("Waiting for camera...")
        self.jpeg_seq = 0
        self.readings = {}        # latest sensor values from the heartbeat
        self.hw = []              # sensors the node found: "sen66", "co", "ch4"
        self.open_kinds = set()   # alarm kinds with an open event ("plume", "co", "ch4", ...)

    @property
    def online(self):
        return time.time() - self.last_seen < ONLINE_S

    @property
    def streaming(self):
        return time.time() - self.last_frame < STREAM_STALE_S

    @property
    def plume(self):
        return self.streaming and self.status["alarm"]

    def cards(self):
        return sensors.evaluate(METRICS, self.readings, self.hw, self.online, SENSOR_CFG)

    def levels(self, cards=None):
        """(level, reason) pairs for everything that's not calm: cards, plume, offline."""
        out = [(c["level"], c["key"]) for c in (cards or self.cards())]
        if self.plume:
            out.append((PLUME_LEVEL, "plume"))
        if not self.online:
            out.append(("attention", "offline"))
        return out

    def danger_kinds(self, cards=None):
        return {reason for level, reason in self.levels(cards) if level == "danger"}

    @property
    def alarm(self):
        return bool(self.danger_kinds())


class Hub:
    def __init__(self):
        self.lock = threading.Lock()
        self.nodes = {}
        self.events = self._load_events()
        for node_id, cfg in CONFIG.get("nodes", {}).items():
            self._add(node_id, cfg)

    # ---- nodes ----
    def _add(self, node_id, cfg):
        node = Node(node_id, cfg)
        self.nodes[node_id] = node
        threading.Thread(target=stream_worker, args=(self, node), daemon=True, name=node_id).start()
        return node

    def heartbeat(self, node_id, ip, port, rssi, mode, hw, readings):
        with self.lock:
            node = self.nodes.get(node_id) or self._add(node_id, {})
            if node.ip != ip:
                log.info("%s registered at %s  sensors: %s", node_id, ip, ", ".join(hw) or "none")
            elif hw != node.hw:
                log.info("%s sensors now: %s", node_id, ", ".join(hw) or "none")
            node.ip, node.stream_port, node.rssi, node.mode = ip, port, rssi, mode
            node.hw, node.readings = hw, readings
            node.last_seen = time.time()
        self.sync_events(node)
        return node.alarm

    # ---- events ----
    def _load_events(self):
        try:
            return json.loads(EVENTS_FILE.read_text())
        except (OSError, ValueError):
            return []

    def _save_events(self):
        self.events = self.events[-200:]
        EVENTS_FILE.write_text(json.dumps(self.events, indent=1))

    def sync_events(self, node):
        """Open an event when something reaches "danger", close it when it drops back.
        Called on every heartbeat, on plume changes, and from the broadcaster (so a node
        that goes silent mid-alarm still gets its events closed)."""
        with self.lock:
            now = time.time()
            cards = node.cards()
            kinds = node.danger_kinds(cards)
            values = {c["key"]: c for c in cards}
            changed = False
            for kind in kinds - node.open_kinds:
                m = METRIC_BY_KEY.get(kind)
                log.warning(">>> %s at %s (%s)", m["name"] if m else "plume", node.id, node.room)
                self.events.append({
                    "id": f"{node.id}-{kind}-{int(now)}", "node": node.id, "room": node.room,
                    "label": node.label, "kind": kind,
                    "name": m["name"] if m else "Gas plume", "unit": m["unit"] if m else "blocks",
                    "start": now, "end": None, "endReason": None, "ack": None, "peak": None})
                changed = True
            for kind in node.open_kinds - kinds:
                log.info("<<< %s clear at %s", kind, node.id)
                for e in self.events:
                    if e["node"] == node.id and e["kind"] == kind and e["end"] is None:
                        e["end"] = now
                        e["endReason"] = "offline" if not node.online else "cleared"
                changed = True
            node.open_kinds = kinds
            # peak value of each open event
            for e in self.events:
                if e["node"] == node.id and e["end"] is None:
                    v = node.status["cluster"] if e["kind"] == "plume" else values.get(e["kind"], {}).get("value")
                    if v is not None and (e.get("peak") is None or v > e["peak"]):
                        e["peak"] = v
            if changed:
                self._save_events()

    def ack(self):
        with self.lock:
            now = time.time()
            for e in self.events:
                if e["ack"] is None:
                    e["ack"] = now
            self._save_events()

    # ---- dashboard state ----
    def snapshot(self):
        for n in list(self.nodes.values()):
            self.sync_events(n)
        with self.lock:
            nodes, room_levels = [], {r: [] for r in CONFIG.get("rooms", [])}
            for n in self.nodes.values():
                s = n.status
                cards = n.cards()
                levels = n.levels(cards)
                room_levels.setdefault(n.room, []).extend(levels)
                nodes.append({
                    "id": n.id, "room": n.room, "label": n.label, "ip": n.ip,
                    "online": n.online, "streaming": n.streaming, "mode": n.mode,
                    "rssi": n.rssi, "lastSeen": n.last_seen or None, "fps": round(n.fps, 1),
                    "phase": s["phase"], "alarm": n.alarm, "plume": n.plume, "usable": s["usable"],
                    "active": s["active"], "cluster": s["cluster"],
                    "maxRatio": round(s["max_ratio"], 2), "disturbed": s["disturbed"],
                    "hw": n.hw, "temp": n.readings.get("t"), "humidity": n.readings.get("rh"),
                    "metrics": cards,
                })
            rooms = []
            for name, levels in room_levels.items():
                if not levels:
                    rooms.append({"name": name, "level": "none", "reason": None, "nodes": []})
                    continue
                level = sensors.worst(lv for lv, _ in levels)
                reason = next((r for lv, r in levels if lv == level), None)
                m = METRIC_BY_KEY.get(reason)
                rooms.append({"name": name, "level": level,
                              "reason": m["short"] if m else reason,
                              "nodes": [n["id"] for n in nodes if n["room"] == name]})
            ranks = [sensors.LEVEL_RANK.get(r["level"], 0) for r in rooms]
            top = max(ranks, default=0)
            state = "critical" if top >= 4 else "warning" if top >= 3 else "normal"
            return {"type": "state", "time": time.time(), "state": state, "rooms": rooms,
                    "nodes": nodes, "events": list(reversed(self.events[-50:]))}


# ---------------------------------------------------------------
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


def stream_worker(hub, node):
    det = node.detector
    while True:
        ip = node.ip
        if not ip:
            time.sleep(1)
            continue
        url = f"http://{ip}:{node.stream_port}/stream"
        try:
            log.info("%s: opening %s", node.id, url)
            det.reset()   # new connection: the scene may have changed, re-learn it
            last_overlay = 0.0
            frames, fps_t0 = 0, time.time()
            for jpg in read_mjpeg(url):
                if node.ip != ip:
                    break
                gray = cv2.imdecode(np.frombuffer(jpg, np.uint8), cv2.IMREAD_GRAYSCALE)
                if gray is None:
                    continue
                if node.reref:
                    node.reref = False
                    det.reset()
                was = node.plume
                node.status = det.process(gray)
                node.last_frame = now = time.time()
                if node.plume != was:
                    hub.sync_events(node)

                frames += 1
                if now - fps_t0 >= 2:
                    node.fps, frames, fps_t0 = frames / (now - fps_t0), 0, now
                if node.viewers > 0 and now - last_overlay >= 1 / OVERLAY_FPS:
                    last_overlay = now
                    node.jpeg = cv2.imencode(".jpg", det.overlay(gray), [cv2.IMWRITE_JPEG_QUALITY, 80])[1].tobytes()
                    node.jpeg_seq += 1
        except Exception as e:  # node rebooting, Wi-Fi drop, timeout...
            log.info("%s: stream error: %s", node.id, e)
        if det.alarm:
            # Can't see the scene any more; the node falls back to its own detection
            det.alarm = False
            node.status = det.status()
            hub.sync_events(node)
        node.jpeg = placeholder_jpeg("Camera offline - reconnecting...")
        node.jpeg_seq += 1
        time.sleep(2)


# ---------------------------------------------------------------
hub = Hub()
routes = web.RouteTableDef()


def compact(data):
    return web.Response(text=json.dumps(data, separators=(",", ":")), content_type="application/json")


@routes.get("/api/node/heartbeat")
async def heartbeat(request):
    q = request.query
    node_id = q.get("id")
    if not node_id:
        raise web.HTTPBadRequest(text="id required")
    ip = q.get("ip") or request.remote
    rssi = int(q["rssi"]) if q.get("rssi", "").lstrip("-").isdigit() else None
    hw = sorted(h for h in q.get("hw", "").split(",") if h)
    readings = {}
    for key in READING_KEYS:
        try:
            v = float(q[key])
        except (KeyError, ValueError):
            continue
        if v == v:   # skip NaN
            readings[key] = v
    alarm = hub.heartbeat(node_id, ip, int(q.get("port", 81)), rssi, q.get("mode"), hw, readings)
    return compact({"alarm": alarm})   # node firmware looks for "alarm":true exactly


@routes.get("/api/state")
async def state(request):
    return compact(hub.snapshot())


@routes.get("/ws")
async def websocket(request):
    ws = web.WebSocketResponse(heartbeat=20)
    await ws.prepare(request)
    request.app["sockets"].add(ws)
    await ws.send_json(hub.snapshot())
    try:
        async for msg in ws:
            if msg.type != WSMsgType.TEXT:
                continue
            try:
                m = json.loads(msg.data)
            except ValueError:
                continue
            if m.get("type") == "ack":
                hub.ack()
            elif m.get("type") == "reref" and m.get("node") in hub.nodes:
                hub.nodes[m["node"]].reref = True
            await ws.send_json(hub.snapshot())
    finally:
        request.app["sockets"].discard(ws)
    return ws


@routes.get("/video/{node}.mjpg")
async def video(request):
    node = hub.nodes.get(request.match_info["node"])
    if not node:
        raise web.HTTPNotFound()
    resp = web.StreamResponse(headers={"Content-Type": "multipart/x-mixed-replace; boundary=frame",
                                       "Cache-Control": "no-cache"})
    await resp.prepare(request)
    node.viewers += 1
    seq = -1
    try:
        while True:
            if node.jpeg_seq != seq:
                seq, jpg = node.jpeg_seq, node.jpeg
                await resp.write(b"--frame\r\nContent-Type: image/jpeg\r\nContent-Length: %d\r\n\r\n" % len(jpg)
                                 + jpg + b"\r\n")
            await asyncio.sleep(0.05)
    except (ConnectionResetError, asyncio.CancelledError):
        pass
    finally:
        node.viewers -= 1
    return resp


@routes.get("/{tail:.*}")
async def dashboard(request):
    if not DIST.exists():
        return web.Response(text="Dashboard not built yet: run `pnpm build` in the haven_hub folder.")
    path = (DIST / request.match_info["tail"]).resolve()
    if path.is_file() and path.is_relative_to(DIST):
        return web.FileResponse(path)
    return web.FileResponse(DIST / "index.html")


async def broadcaster(app):
    async def loop():
        while True:
            await asyncio.sleep(0.5)
            if app["sockets"]:
                snap = hub.snapshot()
                for ws in list(app["sockets"]):
                    try:
                        await ws.send_json(snap)
                    except Exception:  # socket closed mid-send
                        app["sockets"].discard(ws)

    task = asyncio.create_task(loop())
    yield
    task.cancel()


def main():
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s", datefmt="%H:%M:%S")
    app = web.Application()
    app["sockets"] = set()
    app.add_routes(routes)
    app.cleanup_ctx.append(broadcaster)
    port = int(os.environ.get("HAVEN_PORT", CONFIG.get("port", 8000)))
    log.info("Haven hub on http://0.0.0.0:%d  (dashboard from %s)", port, DIST)
    web.run_app(app, host="0.0.0.0", port=port, print=None, access_log=None)


if __name__ == "__main__":
    main()
