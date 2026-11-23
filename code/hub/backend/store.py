"""Local history on the hub: readings and events in SQLite, for the hub screen's charts and
History log. Works with no internet (the phone app reads the same data from Supabase).

  readings: one row per device about every READINGS_EVERY_S, metrics as JSON
  events:   level changes, plume, hush, privacy, bird changes ... (haven_hub.emit_event)

Kept for KEEP_DAYS. The file is ~/.haven/history.sqlite (HAVEN_HISTORY overrides).
"""
import json
import math
import os
import sqlite3
import threading
import time

PATH = os.path.expanduser(os.environ.get("HAVEN_HISTORY", "~/.haven/history.sqlite"))
READINGS_EVERY_S = 10
KEEP_DAYS = 30
# Gas readings keep their peak in a bucket (a short spike must stay visible); the rest average
PEAK_METRICS = {"co", "ch4_ratio"}


class Store:
    def __init__(self, path=PATH):
        os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
        self.db = sqlite3.connect(path, check_same_thread=False)
        self.lock = threading.Lock()
        with self.lock:
            self.db.executescript("""
                create table if not exists readings (ts real not null, device text not null,
                    room text, metrics text not null);
                create index if not exists readings_room_ts on readings (room, ts);
                create table if not exists events (id integer primary key, ts real not null,
                    kind text not null, room text, data text not null default '{}');
                create index if not exists events_ts on events (ts);
            """)
            self.db.commit()
        self.last_saved = {}       # device -> ts of last stored reading
        self.last_trim = 0.0

    # ---- writing ----
    def add_reading(self, device, room, metrics, now):
        if now - self.last_saved.get(device, 0) < READINGS_EVERY_S:
            return False
        clean = {k: v for k, v in metrics.items() if isinstance(v, (int, float)) and not isinstance(v, bool)
                 and math.isfinite(v)}
        if not clean:
            return False
        self.last_saved[device] = now
        with self.lock:
            self.db.execute("insert into readings values (?, ?, ?, ?)", (now, device, room, json.dumps(clean)))
            self.db.commit()
        if now - self.last_trim > 3600:
            self.trim(now)
        return True

    def add_event(self, ev):
        data = {k: v for k, v in ev.items() if k not in ("kind", "time", "room")}
        with self.lock:
            cur = self.db.execute("insert into events (ts, kind, room, data) values (?, ?, ?, ?)",
                                  (ev["time"], ev["kind"], ev.get("room"), json.dumps(data, default=str)))
            self.db.commit()
            return cur.lastrowid

    def trim(self, now):
        cutoff = now - KEEP_DAYS * 86400
        with self.lock:
            self.db.execute("delete from readings where ts < ?", (cutoff,))
            self.db.execute("delete from events where ts < ?", (cutoff,))
            self.db.commit()
        self.last_trim = now

    # ---- reading ----
    def history(self, room, metric, since, until, buckets=180):
        """Bucketed series for one metric in one room: [[t, value or None], ...] plus the
        stretches with no data at all (bird offline)."""
        with self.lock:
            rows = self.db.execute(
                "select ts, metrics from readings where room = ? and ts >= ? and ts <= ? order by ts",
                (room, since, until)).fetchall()
        width = max(1e-6, (until - since) / buckets)
        sums, counts, peaks = [0.0] * buckets, [0] * buckets, [None] * buckets
        for ts, m in rows:
            v = json.loads(m).get(metric)
            if v is None:
                continue
            i = min(buckets - 1, int((ts - since) / width))
            sums[i] += v
            counts[i] += 1
            peaks[i] = v if peaks[i] is None else max(peaks[i], v)
        points = []
        for i in range(buckets):
            t = since + (i + 0.5) * width
            if not counts[i]:
                points.append([round(t, 1), None])
            else:
                v = peaks[i] if metric in PEAK_METRICS else sums[i] / counts[i]
                points.append([round(t, 1), round(v, 3)])
        gaps, start = [], None
        gap_min = max(3, int(120 / width))           # no data for 2+ minutes counts as a gap
        run = 0
        for i, (t, v) in enumerate(points):
            if v is None:
                run += 1
                if start is None:
                    start = i
            else:
                if start is not None and run >= gap_min:
                    gaps.append([round(since + start * width, 1), round(since + i * width, 1)])
                start, run = None, 0
        if start is not None and run >= gap_min and any(v is not None for _, v in points[:start]):
            gaps.append([round(since + start * width, 1), round(until, 1)])
        return dict(points=points, gaps=gaps, count=len(rows))

    def events(self, since, until=None, limit=500):
        until = until or time.time() + 1
        with self.lock:
            rows = self.db.execute(
                "select id, ts, kind, room, data from events where ts >= ? and ts <= ? order by ts desc limit ?",
                (since, until, limit)).fetchall()
        return [dict(id=i, ts=ts, kind=k, room=r, **json.loads(d)) for i, ts, k, r, d in rows]

    def last_offline(self, room):
        """Most recent stretch with no readings from this room in the last 30 days: [start, end]."""
        with self.lock:
            rows = self.db.execute("select ts from readings where room = ? and ts >= ? order by ts",
                                   (room, time.time() - KEEP_DAYS * 86400)).fetchall()
        best, prev = None, None
        for (ts,) in rows:
            if prev is not None and ts - prev > 300:
                best = [prev, ts]
            prev = ts
        return best
