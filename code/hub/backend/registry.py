"""Rooms, birds and settings for the hub screens (all saved in ~/.haven/settings.json).

A "bird" is what the screens call the sensors in one room: that room's gas node (CO, methane,
camera) and air-quality unit (SEN66), shown together as "Canary KB-01".

  rooms:    [{id, name, icon}]                  editable from Settings / Add bird
  devices:  {device_id: {room, installed, removed, calibrated: {metric: ts}, selftest: {...}}}
  alerts, display, sharing, network, software:  the Settings pages' values
"""
import copy
import re
import socket
import subprocess
import threading
import time

ROOM_ICONS = ["home", "bed", "bear", "kitchen", "utility", "bath",
              "desk", "car", "door", "stairs", "plant", "sofa"]

DEFAULTS = {
    "privacy": {},
    "rooms": [
        {"id": "main_bedroom", "name": "Main bedroom", "icon": "bed", "code": "MB-01"},
        {"id": "kids_bedroom", "name": "Kid’s bedroom", "icon": "bear", "code": "KB-01"},
        {"id": "kitchen", "name": "Kitchen", "icon": "kitchen", "code": "KT-01"},
        {"id": "utility_room", "name": "Utility room", "icon": "utility", "code": "UT-01"},
    ],
    "devices": {},
    "alerts": {
        "volume": 80,                 # % of full scale on the birds' speakers
        "voice": True,                # announcements (not on the current hardware: saved only)
        "quiet_hours": {"on": True, "start": "20:00", "end": "07:00"},
        "emergency_contact": "",
    },
    "display": {"brightness": 70, "timeout_s": 120, "night_mode": True, "screen_off_night": False},
    "sharing": {"gas_utility": False, "utility_name": "", "monthly_report": False,
                "technician_access": False, "live_feed_app": True},
    "network": {"keep_local": True},
    "software": {"auto_update": True},
    "hub": {"name": "Haven Hub", "model": "H1", "serial": ""},
}

# Sensors in a bird, in the order the screens list them
SENSORS = [
    ("ch4_ratio", "Methane", "CH₄"),
    ("co", "Carbon monoxide", "CO"),
    ("co2", "Stuffiness", "CO₂"),
    ("voc", "Chemical fumes", "VOC"),
    ("nox", "Combustion fumes", "NOx"),
    ("pm25", "Fine particles", "PM2.5"),
]
CALIBRATION_DAYS = 180     # a sensor not calibrated for this long shows as Due


def merged(defaults, saved):
    """Defaults with saved values on top (dicts merged key by key, everything else replaced)."""
    out = copy.deepcopy(defaults)
    for k, v in (saved or {}).items():
        if isinstance(v, dict) and isinstance(out.get(k), dict) and k not in ("devices", "privacy"):
            out[k] = merged(out[k], v)
        else:
            out[k] = v
    return out


def patch(settings, changes, allowed=("alerts", "display", "sharing", "network", "software", "hub")):
    """Apply a partial update from the Settings screens (only the user-editable sections)."""
    for section, values in (changes or {}).items():
        if section not in allowed or not isinstance(values, dict):
            continue
        settings[section] = merged(settings.get(section, {}), values)
    return settings


def slug(name, taken):
    base = re.sub(r"[^a-z0-9]+", "_", name.lower()).strip("_") or "room"
    s, n = base, 2
    while s in taken:
        s, n = f"{base}_{n}", n + 1
    return s


def bird_code(room_name, rooms):
    """Canary code from the room's initials, e.g. Kid's bedroom -> KB-01."""
    words = [re.sub(r"[^A-Za-z0-9]", "", w) for w in re.split(r"[\s_-]+", room_name)]
    words = [w for w in words if w]
    if len(words) >= 2:
        initials = (words[0][0] + words[1][0]).upper()
    elif words:   # one word: first letter + its next consonant (Kitchen -> KT)
        rest = [c for c in words[0][1:] if c.lower() not in "aeiou"]
        initials = (words[0][0] + (rest[0] if rest else words[0][1:2] or "X")).upper()
    else:
        initials = "RM"
    same = [r for r in rooms if r.get("code", "").startswith(initials)]
    return f"{initials}-{len(same) + 1:02d}"


def quiet_now(settings, now=None):
    """Seconds until quiet hours end, or 0 if not in quiet hours."""
    q = settings.get("alerts", {}).get("quiet_hours", {})
    if not q.get("on"):
        return 0
    try:
        sh, sm = map(int, q.get("start", "20:00").split(":"))
        eh, em = map(int, q.get("end", "07:00").split(":"))
    except ValueError:
        return 0
    lt = time.localtime(now or time.time())
    cur = lt.tm_hour * 60 + lt.tm_min
    start, end = sh * 60 + sm, eh * 60 + em
    inside = (start <= cur < end) if start < end else (cur >= start or cur < end)
    if not inside:
        return 0
    mins = (end - cur) % (24 * 60)
    return mins * 60 - lt.tm_sec


# ---------------------------------------------------------------- screen backlight
def set_backlight(percent):
    """Set the touchscreen's backlight (Settings > Display > Brightness). Returns True if done.
    Needs write access to /sys/class/backlight/*/brightness (udev rule in START_HERE)."""
    import glob
    done = False
    for d in glob.glob("/sys/class/backlight/*"):
        try:
            mx = int(open(f"{d}/max_brightness").read().strip())
            val = max(1, round(mx * max(5, min(100, percent)) / 100))   # never fully dark
            with open(f"{d}/brightness", "w") as f:
                f.write(str(val))
            done = True
        except (OSError, ValueError):
            pass
    return done


# ---------------------------------------------------------------- hub status
_status = {"t": 0, "value": None}
_status_lock = threading.Lock()


def _run(cmd):
    try:
        return subprocess.run(cmd, capture_output=True, text=True, timeout=3).stdout
    except Exception:
        return ""


def hub_status(cloud=None):
    """Wi-Fi uplink, IP and internet, refreshed at most every 20 s."""
    with _status_lock:
        if _status["value"] and time.time() - _status["t"] < 20:
            v = dict(_status["value"])
        else:
            wifi = {"ssid": None, "signal": None, "connected": False}
            for line in _run(["nmcli", "-t", "-f", "ACTIVE,SSID,SIGNAL,DEVICE", "dev", "wifi"]).splitlines():
                parts = line.split(":")
                if len(parts) >= 3 and parts[0] == "yes" and parts[1] != "HavenHub":
                    wifi = {"ssid": parts[1], "signal": int(parts[2] or 0), "connected": True}
            ip = None
            try:
                s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
                s.connect(("10.255.255.255", 1))
                ip = s.getsockname()[0]
                s.close()
            except OSError:
                pass
            internet = False
            try:
                socket.create_connection(("1.1.1.1", 53), timeout=1.5).close()
                internet = True
            except OSError:
                pass
            v = {"wifi": wifi, "ip": ip, "internet": internet, "hostname": socket.gethostname()}
            _status.update(t=time.time(), value=v)
            v = dict(v)
    v["cloud"] = {"enabled": bool(cloud), "online": bool(cloud and cloud.online)}
    return v
