"""Airflow direction in the camera's view: BOS velocimetry.

Air at a different temperature (a heating vent, a radiator, a cold window draft, cooking, a
person's body heat) or with gas in it bends light, so the background behind it seems to shift a
little. bos.py already measures that shift for every pixel against the still reference. Those
shifts form a pattern of small eddies that is carried along by the air, so following how the
pattern moves from one frame to the next gives the direction the air is moving (schlieren
image velocimetry: Hargather, Lawson, Settles & Weinstein, AIAA J. 49(3), 2011).

What it can and cannot do:
  - Air at the same temperature and make-up as the room bends no light: it is invisible to this
    and to any camera method.
  - Directions are in the picture (left/right/up/down), not in the room's 3D space.
  - Speed is in pixels per second; turning it into metres per second needs the distance to the
    air, which one camera does not know.

Only measured values come out of here: when there is not enough coherent motion, it says so
(active = False) rather than guessing.
"""

import collections
import math

import cv2
import numpy as np

DEFAULTS = {
    "scale": 0.5,             # work at half resolution (enough for eddies of a few px)
    "min_ratio": 1.0,         # pixels changing at least this many times the noise floor count
    "grid": 4,                # the view is split into grid x grid cells for the arrows
    "tau_s": 1.5,             # smoothing time
    "min_cover": 0.04,        # share of the view with tracked motion needed
    "min_coherence": 0.55,    # |mean vector| / mean |vector|: 1 = all moving the same way
    "min_speed_px_s": 3.0,    # slower than this = not moving
    "hold_s": 1.0,            # must hold this long before it is reported
    "max_dt_s": 0.6,          # frames further apart than this are not compared
    "cell_min_px": 20,        # tracked pixels a cell needs for its own arrow
    "lag_s": 0.5,             # compare each frame with the one this long before
    "min_floor_px": 0.03,     # smallest noise floor, px
}


def _words(dx, dy):
    """Picture direction in words. dy is image y (down positive)."""
    ang = math.degrees(math.atan2(-dy, dx)) % 360          # 0 = right, 90 = up
    names = ["moving right", "rising to the right", "rising", "rising to the left",
             "moving left", "sinking to the left", "sinking", "sinking to the right"]
    return names[int(((ang + 22.5) % 360) // 45)], ang


class AirflowTracker:
    def __init__(self, params=None):
        self.p = {**DEFAULTS, **(params or {})}
        self.reset()

    def reset(self):
        self.prev = None          # (time, image, active mask) at working scale
        self.vec = np.zeros(2)    # smoothed mean motion, px/s at full scale
        self.coh = 0.0
        self.cover = 0.0
        self.cells = None         # grid x grid x 3: smoothed vx, vy, weight
        self.ok_since = None
        self.last_t = None
        self.frames = collections.deque()   # (time, normalised frame) for the last 2 x lag_s

    def pause(self):
        """Something solid is moving in front of the camera, or the view changed: no reading."""
        self.prev = None
        self.ok_since = None
        self.coh *= 0.5
        self.cover *= 0.5

    def update(self, lcn, valid_px, now, flow_fn):
        """lcn: this frame after bos.py's contrast normalisation; valid_px: pixels that may be
        used (no solid object); flow_fn(a, b): dense optical flow from image a to image b.

        The refraction is measured against the frame from LAG_S earlier, not against the learned
        reference: everything that stays put cancels (including a reference learned while a vent
        was already blowing, which is blurred), and the pattern of change still moves with the air."""
        p = self.p
        self.frames.append((now, lcn))
        while self.frames and now - self.frames[0][0] > 2 * p["lag_s"]:
            self.frames.popleft()
        old = next((f for t, f in self.frames if now - t <= p["lag_s"] + 0.05), None)
        if old is None or old is lcn:
            self.last_t = now
            return
        d = flow_fn(old, lcn)
        mag = np.hypot(d[..., 0], d[..., 1])
        vals = mag[valid_px]
        if vals.size < 100:
            self.last_t = now
            return
        # noise floor from the quiet part of the view (the lower quarter of all pixels)
        floor = max(p["min_floor_px"], 2.5 * float(np.percentile(vals, 25)))
        ratio = np.where(valid_px, mag / floor, 0.0).astype(np.float32)
        ratio = cv2.GaussianBlur(ratio, (0, 0), 1.2)
        small = cv2.resize(ratio, None, fx=p["scale"], fy=p["scale"], interpolation=cv2.INTER_AREA)
        valid = cv2.resize(valid_px.astype(np.uint8), small.shape[::-1], interpolation=cv2.INTER_NEAREST) > 0
        active = (small >= p["min_ratio"]) & valid
        img = np.clip(small * 60.0, 0, 255).astype(np.uint8)

        prev, self.prev = self.prev, (now, img, active)
        if prev is None or not (0 < now - prev[0] <= p["max_dt_s"]):
            self.last_t = now
            return
        dt = now - prev[0]
        v = cv2.calcOpticalFlowFarneback(prev[1], img, None, 0.5, 2, 13, 3, 5, 1.1, 0)
        gx = cv2.Sobel(img, cv2.CV_32F, 1, 0, ksize=3)
        gy = cv2.Sobel(img, cv2.CV_32F, 0, 1, ksize=3)
        w = (active & prev[2] & (np.hypot(gx, gy) > 8.0)).astype(np.float32)
        n = float(w.sum())
        cover_now = n / w.size
        k = 1.0 - math.exp(-dt / p["tau_s"])
        to_px_s = 1.0 / (p["scale"] * dt)
        if n >= 10:
            vx, vy = v[..., 0] * w, v[..., 1] * w
            mean = np.array([vx.sum(), vy.sum()]) / n
            spread = float((np.hypot(v[..., 0], v[..., 1]) * w).sum() / n)
            coh_now = float(np.hypot(*mean) / spread) if spread > 1e-6 else 0.0
            self.vec += k * (mean * to_px_s - self.vec)
        else:
            coh_now = 0.0
            self.vec += k * (0 - self.vec)
        self.coh += k * (coh_now - self.coh)
        self.cover += k * (cover_now - self.cover)

        # per-cell arrows
        g = p["grid"]
        h, wd = img.shape
        cells = np.zeros((g, g, 4))        # vx, vy (px/s), weight, mean |v| (px/s)
        for i in range(g):
            for j in range(g):
                sl = (slice(i * h // g, (i + 1) * h // g), slice(j * wd // g, (j + 1) * wd // g))
                cw = w[sl]
                cn = float(cw.sum())
                if cn >= p["cell_min_px"] * p["scale"] ** 2 * 4:
                    sp = (np.hypot(v[..., 0][sl], v[..., 1][sl]) * cw).sum() / cn * to_px_s
                    cells[i, j] = [(v[..., 0][sl] * cw).sum() / cn * to_px_s, (v[..., 1][sl] * cw).sum() / cn * to_px_s, cn, sp]
        self.cells = cells if self.cells is None else self.cells + k * (cells - self.cells)

        good = (self.cover >= p["min_cover"] and self.coh >= p["min_coherence"]
                and float(np.hypot(*self.vec)) >= p["min_speed_px_s"])
        self.ok_since = (self.ok_since or now) if good else None
        self.last_t = now

    def summary(self):
        """What the screens show; active is False when there is no clear, measured motion."""
        p = self.p
        speed = float(np.hypot(*self.vec))
        active = bool(self.ok_since is not None and self.last_t is not None
                      and self.last_t - self.ok_since >= p["hold_s"])
        out = {"active": active, "coherence": round(self.coh, 2), "cover": round(self.cover, 3)}
        if not active:
            return out
        dx, dy = self.vec / speed
        words, ang = _words(dx, dy)
        cells = []
        if self.cells is not None:
            g = p["grid"]
            wmax = float(self.cells[..., 2].max())
            for i in range(g):
                for j in range(g):
                    cvx, cvy, cw, spread = (float(x) for x in self.cells[i, j])
                    s = math.hypot(cvx, cvy)
                    # its own clear motion: enough tracked pixels, fast enough, mostly one way
                    if (cw >= 0.25 * wmax and s >= p["min_speed_px_s"]
                            and spread > 0 and s / spread >= p["min_coherence"]):
                        cells.append([round((j + 0.5) / g, 3), round((i + 0.5) / g, 3), round(cvx / s, 3), round(cvy / s, 3)])
        out.update(dx=round(float(dx), 3), dy=round(float(dy), 3), dir_deg=round(ang), words=words,
                   speed_px_s=round(speed, 1), cells=cells)
        return out

    def draw(self, img, scale):
        """Arrows on the dashboard picture (BGR, already scaled), only for measured motion."""
        s = self.summary()
        if not s["active"]:
            return img
        h, w = img.shape[:2]
        for cx, cy, ux, uy in s["cells"]:
            x0, y0 = int(cx * w), int(cy * h)
            L = 0.09 * min(w, h)
            x1, y1 = int(x0 + ux * L), int(y0 + uy * L)
            cv2.arrowedLine(img, (x0, y0), (x1, y1), (0, 0, 0), 5, cv2.LINE_AA, tipLength=0.35)
            cv2.arrowedLine(img, (x0, y0), (x1, y1), (255, 255, 255), 2, cv2.LINE_AA, tipLength=0.35)
        return img   # the screens say the direction in words under the picture
