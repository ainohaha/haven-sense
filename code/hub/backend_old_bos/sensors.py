"""Turns a node's raw sensor readings into the six metric cards on the room screen.

The node sends what it measured in each heartbeat (see haven_node.ino, sensorTask):
  hw=sen66,co,ch4         which sensors it found at boot
  co2, voc, nox, pm25     SEN66 (ppm, VOC index, NOx index, ug/m3); t and rh too
  co                      DFRobot SEN0466 electrochemical CO sensor, ppm
  ch4, ch4b, ch4w         Fermion SEN0565 MEMS methane: output mV, clean-air baseline mV,
                          seconds of heater warm-up left

Card definitions and thresholds live in config.json ("metrics"), so they can be tuned
without touching code. Levels, from calm to urgent: clear, fair, attention, danger.
"attention" turns the home dial orange; "danger" turns it red and makes the node alarm.
"""

import math

LEVEL_RANK = {"unknown": 0, "clear": 1, "fair": 2, "attention": 3, "danger": 4}

SEN66_KEYS = {"co2", "voc", "nox", "pm25"}


def sensor_for(key):
    if key in SEN66_KEYS:
        return "sen66"
    return key   # "co" and "ch4" are their own sensors


def worst(levels):
    return max(levels, key=lambda lv: LEVEL_RANK[lv], default="unknown")


def ch4_lel(readings, cfg):
    """Methane estimate in % of the lower explosive limit, from the rise above clean air.

    The SEN0565's output rises with methane but isn't factory calibrated, so this is an
    estimate: (mV - baseline mV) * ch4_lel_per_mv. Calibrate the factor against a known
    source to make it trustworthy."""
    mv, base = readings.get("ch4"), readings.get("ch4b")
    if mv is None or base is None:
        return None
    return max(0.0, mv - base) * cfg.get("ch4_lel_per_mv", 0.02)


def fmt(v, decimals):
    if decimals == 0:
        return str(int(round(v)))
    return f"{v:.{decimals}f}"


def evaluate(defs, readings, hw, online, sensor_cfg):
    """One dict per card: value text, level, status label, colour and meter fill."""
    cards = []
    for d in defs:
        key = d["key"]
        card = {k: d.get(k, "") for k in ("key", "name", "detail", "unit", "color", "short")}
        value, status = None, None
        warm = readings.get("ch4w", 0) if key == "ch4" else 0

        if not online:
            status = "Node offline"
        elif sensor_for(key) not in hw:
            status = "No sensor"
        elif warm and warm > 0:
            status = f"Warming up · {math.ceil(warm / 60)} min"
        else:
            value = ch4_lel(readings, sensor_cfg) if key == "ch4" else readings.get(key)
            if value is None:
                status = "Starting…"

        if value is None:
            card.update(value=None, display="—", level="unknown", status=status, fill=0)
        else:
            level, label = "clear", d.get("clear_label", "Clear")
            for threshold, lv, lbl in d.get("levels", []):
                if value >= threshold:
                    level, label = lv, lbl
            card.update(value=round(value, 2), display=fmt(value, d.get("decimals", 0)),
                        level=level, status=label,
                        fill=round(min(1.0, max(0.04, value / d.get("max", 100))) * 100, 1))
        cards.append(card)
    return cards
