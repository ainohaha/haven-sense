"""Haven cloud link: sends hub data to Supabase and takes commands back from the phone.

Off unless ~/.haven/cloud.env exists (HAVEN_CLOUD_ENV overrides the path):

    SUPABASE_URL=https://<project>.supabase.co
    SUPABASE_SERVICE_KEY=<service_role key>      # stays on the Pi, never in the repo or app
    HAVEN_HOME_ID=<uuid of your row in public.homes>
    # optional
    READINGS_EVERY_S=10                          # how often each device's readings are stored
    HAVEN_PHONE_URL=https://<your phone app>     # put in the "Add a phone" QR (without it: code only)

What it does (all outgoing HTTPS, so no port forwarding; alarms never wait on it):
  - readings: each live device's metrics every READINGS_EVERY_S  -> public.readings
  - events:   level changes, plume, hush, privacy (from haven_hub) -> public.events
              (the notify function sends phone alerts from these)
  - state:    the dashboard's own JSON, latest only, every 2 s     -> public.room_state, public.hub_state
  - commands: polls public.commands every 2 s for the phone's hush / unhush / privacy /
              re-learn requests, runs them through the hub, marks them done or failed.
              Commands older than COMMAND_MAX_AGE_S are refused (no surprise hush hours later).

Readings and events are written to a local SQLite outbox first and sent when the internet
is there, so nothing is lost while the Pi is offline. The camera picture is never sent.
See code/cloud/README.md for setting up the Supabase side.
"""
import datetime as dt
import hashlib
import json
import logging
import os
import re
import secrets
import sqlite3
import threading
import time
import urllib.error
import urllib.request

log = logging.getLogger("cloud")

ENV_PATH = os.path.expanduser(os.environ.get("HAVEN_CLOUD_ENV", "~/.haven/cloud.env"))
OUTBOX_PATH = os.path.expanduser(os.environ.get("HAVEN_OUTBOX", "~/.haven/outbox.sqlite"))
STATE_EVERY_S = 2
COMMANDS_EVERY_S = 2
COMMAND_MAX_AGE_S = 120
BATCH = 200
OUTBOX_MAX_ROWS = 500_000      # about a month of readings for two devices; oldest dropped beyond
PAIR_CODE_S = 600              # an "Add a phone" code works for 10 min, for one phone
PAIR_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"   # no 0/O, 1/I: easy to read off the screen
PAIR_LEN = 8                   # 32^8 = 1.1e12 codes; with 10 min and one use, guessing is hopeless


def iso(t):
    return dt.datetime.fromtimestamp(t, dt.timezone.utc).isoformat()


def normalize_code(code):
    """What haven_pair() hashes: letters and digits only, upper case ("abcd-2345" -> "ABCD2345")."""
    return re.sub(r"[^A-Za-z0-9]", "", code or "").upper()


def code_hash(code):
    return hashlib.sha256(normalize_code(code).encode()).hexdigest()


def read_env(path=ENV_PATH):
    cfg = {}
    try:
        with open(path) as f:
            for line in f:
                line = line.strip()
                if line and not line.startswith("#") and "=" in line:
                    k, v = line.split("=", 1)
                    cfg[k.strip()] = v.strip().strip('"').strip("'")
    except FileNotFoundError:
        return None
    return cfg


class Rest:
    """Minimal PostgREST client (Supabase's REST API) using the service key."""

    def __init__(self, url, key, timeout=6):
        self.base = url.rstrip("/") + "/rest/v1/"
        self.key = key
        self.timeout = timeout

    def call(self, method, path, body=None, prefer="return=minimal"):
        data = None if body is None else json.dumps(body, default=str).encode()
        headers = {"apikey": self.key, "Content-Type": "application/json", "Prefer": prefer}
        if self.key.startswith("eyJ"):
            # legacy service_role key (a JWT) also goes in Authorization; the newer
            # sb_secret_... keys are not JWTs and only belong in the apikey header
            headers["Authorization"] = f"Bearer {self.key}"
        req = urllib.request.Request(self.base + path, data=data, method=method, headers=headers)
        with urllib.request.urlopen(req, timeout=self.timeout) as r:
            raw = r.read()
            return json.loads(raw) if raw else None


class Outbox:
    """SQLite queue of rows waiting to be sent: (table, json row)."""

    def __init__(self, path):
        os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
        self.db = sqlite3.connect(path, check_same_thread=False)
        self.db.execute("create table if not exists outbox (id integer primary key, tbl text, row text)")
        self.db.commit()
        self.lock = threading.Lock()

    def put(self, tbl, row):
        with self.lock:
            self.db.execute("insert into outbox (tbl, row) values (?, ?)", (tbl, json.dumps(row, default=str)))
            self.db.commit()

    def peek(self, n):
        with self.lock:
            return self.db.execute("select id, tbl, row from outbox order by id limit ?", (n,)).fetchall()

    def drop(self, ids):
        with self.lock:
            self.db.executemany("delete from outbox where id = ?", [(i,) for i in ids])
            self.db.commit()

    def size(self):
        with self.lock:
            return self.db.execute("select count(*) from outbox").fetchone()[0]

    def trim(self, max_rows):
        with self.lock:
            n = self.db.execute("select count(*) from outbox").fetchone()[0]
            if n > max_rows:
                self.db.execute("delete from outbox where id in (select id from outbox where tbl = 'readings' "
                                "order by id limit ?)", (n - max_rows,))
                self.db.commit()


class Cloud:
    def __init__(self, cfg, snapshot, apply_command, outbox_path=OUTBOX_PATH, clock=time.time):
        self.rest = Rest(cfg["SUPABASE_URL"], cfg["SUPABASE_SERVICE_KEY"])
        self.home = cfg["HAVEN_HOME_ID"]
        self.phone_url = (cfg.get("HAVEN_PHONE_URL") or "").rstrip("/") or None
        self.readings_every = float(cfg.get("READINGS_EVERY_S", 10))
        self.snapshot = snapshot
        self.apply_command = apply_command
        self.outbox = Outbox(outbox_path)
        self.clock = clock
        self.online = False
        self.last = dict(readings=0.0, state=0.0, commands=0.0, trim=0.0)
        self.errors = 0

    # ---- inputs ----
    def on_event(self, ev):
        """haven_hub event listener: queue it (never blocks the hub)."""
        data = {k: v for k, v in ev.items() if k not in ("kind", "time", "room")}
        self.outbox.put("events", dict(home_id=self.home, ts=iso(ev["time"]), kind=ev["kind"],
                                       room_id=ev.get("room"), data=data))

    def queue_readings(self, devices, now):
        for dev_id, d in devices.items():
            if d.get("age_s", 1e9) >= 15:
                continue           # offline: nothing new to store
            metrics = {k: v for k, v in (d.get("metrics") or {}).items() if v is not None}
            if d.get("co_dose") is not None:
                metrics["co_exposure"] = round(d["co_dose"], 4)
            self.outbox.put("readings", dict(home_id=self.home, device_id=dev_id, room_id=d.get("room"),
                                             ts=iso(now), metrics=metrics))

    # ---- outputs ----
    def flush(self):
        """Send queued rows, oldest first, grouped by table. Stops at the first failure."""
        sent = 0
        while True:
            rows = self.outbox.peek(BATCH)
            if not rows:
                return sent
            tbl = rows[0][1]
            group = []
            for r in rows:             # the leading run of rows for one table
                if r[1] != tbl:
                    break
                group.append(r)
            self.rest.call("POST", tbl, [json.loads(r[2]) for r in group])
            self.outbox.drop([r[0] for r in group])
            sent += len(group)

    def push_state(self, state, devices, now):
        rows = [dict(home_id=self.home, room_id=r["id"], updated_at=iso(now), state=r) for r in state["rooms"]]
        if rows:
            self.rest.call("POST", "room_state?on_conflict=home_id,room_id", rows,
                           prefer="resolution=merge-duplicates,return=minimal")
        self.rest.call("POST", "hub_state?on_conflict=home_id",
                       [dict(home_id=self.home, updated_at=iso(now), overall=state["overall"], devices=devices)],
                       prefer="resolution=merge-duplicates,return=minimal")

    def run_commands(self, now):
        cmds = self.rest.call("GET", f"commands?home_id=eq.{self.home}&status=eq.pending&order=id.asc&limit=20",
                              prefer="return=representation") or []
        for c in cmds:
            try:
                created = dt.datetime.fromisoformat(str(c["created_at"]).replace("Z", "+00:00")).timestamp()
            except (KeyError, ValueError):
                created = now
            if now - created > COMMAND_MAX_AGE_S:
                ok, result = False, {"error": f"expired: older than {COMMAND_MAX_AGE_S} s"}
            else:
                try:
                    ok, result = self.apply_command(c["kind"], c["target"], c.get("args") or {}, by="phone")
                except Exception as e:
                    ok, result = False, {"error": str(e)}
            log.info("command %s %s %s -> %s %s", c.get("id"), c["kind"], c["target"], "ok" if ok else "failed", result)
            self.rest.call("PATCH", f"commands?id=eq.{c['id']}",
                           dict(status="done" if ok else "failed", result=result, done_at=iso(self.clock())))

    # ---- pairing a phone ----
    def create_pair_code(self):
        """A one-time code for the hub screen. Only its SHA-256 goes to Supabase; the phone sends the
        code to haven_pair() (schema.sql), which joins it to this home. Raises when offline."""
        code = "".join(secrets.choice(PAIR_ALPHABET) for _ in range(PAIR_LEN))
        expires = self.clock() + PAIR_CODE_S
        # no expires_at: the database sets it (now() + 10 min) from its own clock, as the Pi's clock
        # may be wrong; `expires` here only drives the countdown on the hub's screen
        self.rest.call("POST", "home_pair_codes", {"code_hash": code_hash(code), "home_id": self.home})
        shown = f"{code[:4]}-{code[4:]}"
        url = f"{self.phone_url}/#pair={code}" if self.phone_url else None
        return dict(code=shown, url=url, expires=expires)

    # ---- loop ----
    def step(self):
        now = self.clock()
        state = devices = None
        if now - self.last["readings"] >= self.readings_every:
            state, devices = self.snapshot()
            self.queue_readings(devices, now)
            self.last["readings"] = now
        if now - self.last["trim"] >= 3600:
            self.outbox.trim(OUTBOX_MAX_ROWS)
            self.last["trim"] = now
        try:
            self.flush()
            if now - self.last["state"] >= STATE_EVERY_S:
                if state is None:
                    state, devices = self.snapshot()
                self.push_state(state, devices, now)
                self.last["state"] = now
            if now - self.last["commands"] >= COMMANDS_EVERY_S:
                self.run_commands(now)
                self.last["commands"] = now
                self.flush()           # events the commands caused (hush, privacy) go out now
            if not self.online:
                log.info("cloud: connected to Supabase")
            self.online, self.errors = True, 0
        except (urllib.error.URLError, OSError, ValueError) as e:
            self.errors += 1
            if self.online or self.errors == 1:
                detail = e.read().decode(errors="replace")[:300] if isinstance(e, urllib.error.HTTPError) else e
                log.warning("cloud: offline or refused (%s); %d rows waiting", detail, self.outbox.size())
            self.online = False

    def loop(self):
        while True:
            self.step()
            time.sleep(1 if self.online else min(30, 2 ** min(self.errors, 5)))


def start(snapshot, apply_command, listeners):
    """Called by haven_hub at startup. Does nothing without cloud.env."""
    cfg = read_env()
    if not cfg:
        log.info("cloud: off (no %s)", ENV_PATH)
        return None
    missing = [k for k in ("SUPABASE_URL", "SUPABASE_SERVICE_KEY", "HAVEN_HOME_ID") if not cfg.get(k)]
    if missing:
        log.warning("cloud: off, %s is missing %s", ENV_PATH, ", ".join(missing))
        return None
    c = Cloud(cfg, snapshot, apply_command)
    listeners.append(c.on_event)
    threading.Thread(target=c.loop, daemon=True, name="cloud").start()
    log.info("cloud: on, home %s, readings every %.0f s", c.home, c.readings_every)
    return c
