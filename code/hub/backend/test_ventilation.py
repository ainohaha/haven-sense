"""Fresh-air rate and room-to-room air movement (ventilation.py) on synthetic stored readings."""
import json
import math
import random

import store
import ventilation


def test_decay_and_lag(tmp_path):
    st = store.Store(str(tmp_path / "h.sqlite"))
    now = 1_800_000_000.0
    t0 = now - 24 * 3600
    random.seed(1)
    spikes = [t0 + h * 3600 for h in (3, 7.5, 12, 15.2, 19, 21.7)]

    def pm(t, delay=0, k=1.0):
        v = 4.0
        for s in spikes:
            dt = (t - s - delay) / 60
            if dt > 0:
                v += k * 40 * math.exp(-dt / 8) * (1 - math.exp(-dt / 1.5))
        return v

    rows, t = [], t0
    peak = 430 + 970 * (1 - math.exp(-6))
    while t < now:
        h = (t - now) / 3600
        co2 = 430 if h < -8 else 430 + 970 * (1 - math.exp(-(h + 8) * 1.2)) if h < -3 else 430 + (peak - 430) * math.exp(-0.8 * (h + 3))
        rows.append((t, "k", "kitchen", {"co2": co2 + random.gauss(0, 4), "pm25": pm(t) + random.gauss(0, 0.4)}))
        rows.append((t, "h", "hallway", {"co2": 440 + random.gauss(0, 4), "pm25": pm(t, 360, 0.5) + random.gauss(0, 0.4)}))
        rows.append((t, "b", "bedroom", {"co2": 450 + random.gauss(0, 4), "pm25": 5 + random.gauss(0, 0.5)}))
        t += 10
    with st.lock:
        st.db.executemany("insert into readings values (?,?,?,?)", [(a, b, c, json.dumps(d)) for a, b, c, d in rows])
        st.db.commit()
    res = ventilation.analyse(st, ["kitchen", "hallway", "bedroom"], now)["rooms"]
    assert abs(res["kitchen"]["ach"]["ach"] - 0.8) < 0.1
    assert res["hallway"]["from"] and res["hallway"]["from"][0]["room"] == "kitchen"
    assert abs(res["hallway"]["from"][0]["lag_min"] - 6) <= 1
    assert res["bedroom"]["ach"] is None and not res["bedroom"]["from"]
