"""Synthetic camera scenes for testing the BOS detector without hardware.

Each scene renders 240x240 grayscale frames as a function of time and knows when gas is
really in view (its "truth"), so a replay can score the detector:

  plume              a warm rising column (the original fake_devices plume)
  hand_jet           a hand holding a lighter: a hand in view, then a narrow turbulent jet
  aerosol            a spray can: hand in view, then a cone of mist that brightens, lowers
                     contrast and bends the background, with an opaque core
  walker             a person crossing the view twice (no gas)
  hand_wave          a hand waving in view (no gas)
  hand_still_20s     a hand that comes into view and stays still for 20 s (no gas)
  lights             room lights brighten by 30 % (no gas)
  shadow_drift       a soft shadow drifting slowly across (no gas)
  bump               the camera shifts by 1 px and stays there (no gas)
  walker_plus_plume  a plume, with a person crossing in front of it partway through
  close_hand_jet     a hand right in front of the lens (about half the view) holding a jet
                     at its top, like holding a lighter up to the camera
  close_hand_wave    the same close hand moving around, no gas
  still              nothing happens for 60 s
  draft_right        warm air from a vent drifting right across the view at 20 px/s (no gas;
                     for the airflow direction, airflow.py)
  warm_rising        warm air rising up the view at 15 px/s (no gas; airflow direction)
  loop               plume every 28 s for 8 s, forever (what fake_devices always did)

No side effects on import. Used by fake_devices.py, bos_replay.py and test_bos.py.
"""

import cv2
import numpy as np

W, H = 240, 240
YY, XX = np.mgrid[0:H, 0:W].astype(np.float32)


def base_texture(seed=1):
    rng = np.random.default_rng(seed)
    base = cv2.GaussianBlur(rng.integers(0, 255, (H, W)).astype(np.float32), (0, 0), 1.6)
    base = cv2.normalize(base, None, 40, 220, cv2.NORM_MINMAX)
    base[:, :60] = 128        # plain wall strip: little texture
    return base


def smooth_noise(rng, sigma):
    n = cv2.GaussianBlur(rng.standard_normal((H, W)).astype(np.float32), (0, 0), sigma)
    return n / (n.std() + 1e-6)


def ellipse_mask(cx, cy, rx, ry, soft=2.0):
    d = ((XX - cx) / rx) ** 2 + ((YY - cy) / ry) ** 2
    return np.clip((1.0 - d) * rx / soft, 0, 1).astype(np.float32)


class Scene:
    def __init__(self, name, seed=1, fps=10.0):
        if name not in SCENES:
            raise ValueError(f"unknown scene {name!r}; choose from {', '.join(SCENES)}")
        self.name = name
        self.fps = fps
        spec = SCENES[name]
        self.duration = spec["duration"]
        self.gas = spec["gas"]            # list of (on, off) seconds
        self.expect = spec["expect"]
        self.base = base_texture(seed)
        self.rng = np.random.default_rng(seed + 100)
        self.hand_tex = 150 + 12 * smooth_noise(np.random.default_rng(seed + 7), 3.0)
        self.body_tex = 70 + 25 * smooth_noise(np.random.default_rng(seed + 8), 2.0)

    def gas_on(self, t):
        if self.name == "loop":
            return t % 28 >= 20
        return any(a <= t < b for a, b in self.gas)

    def frames(self):
        """(t, frame) at the scene's frame rate, for its whole duration."""
        n = int(self.duration * self.fps)
        for i in range(n):
            t = i / self.fps
            yield t, self.frame(t)

    # ------------------------------------------------------------------
    def frame(self, t):
        f = getattr(self, "_" + self.name)
        img = f(t)
        img = img + self.rng.normal(0, 1.2, img.shape)        # sensor noise
        return np.clip(img, 0, 255).astype(np.uint8)

    def _warp(self, img, dx, dy):
        return cv2.remap(img, XX + dx, YY + dy, cv2.INTER_LINEAR)

    def _column(self, t, cx0=200.0, amp=1.0):
        cx = cx0 + 6 * np.sin(YY / 23 + t * 2)
        mask = np.exp(-((XX - cx) / 22) ** 2) * (YY > 30) * (YY < 230)
        dx = (0.6 * amp * np.sin(YY / 7 + t * 9) * mask).astype(np.float32)
        dy = (0.4 * amp * np.cos(XX / 9 + t * 7) * mask).astype(np.float32)
        return dx, dy

    def _paste(self, img, mask, tex):
        return img * (1 - mask) + tex * mask

    def _hand(self, img, cx, cy):
        m = ellipse_mask(cx, cy, 25, 35)
        tex = np.roll(np.roll(self.hand_tex, int(cx - 120), 1), int(cy - 120), 0)
        return self._paste(img, m, tex)

    def _big_hand(self, img, cx, cy):
        # a hand and arm close to the lens: a big soft blob, partly off the bottom edge
        m = ellipse_mask(cx, cy, 112, 165, soft=4)
        tex = np.roll(np.roll(self.hand_tex, int(cx - 120), 1), int(cy - 120), 0)
        return self._paste(img, m, tex)

    def _body(self, img, cx):
        # person: 80 x 220 px, soft shadow to the right
        shadow = np.exp(-((XX - (cx + 55)) / 25) ** 2).astype(np.float32) * 0.35
        img = img * (1 - shadow)
        m = ellipse_mask(cx, 125, 40, 110, soft=3)
        tex = np.roll(self.body_tex, int(cx), 1)
        return self._paste(img, m, tex)

    # ---- scenes -------------------------------------------------------
    def _still(self, t):
        return self.base.copy()

    def _loop(self, t):
        if self.gas_on(t):
            return self._warp(self.base, *self._column(t))
        return self.base.copy()

    def _plume(self, t):
        if self.gas_on(t):
            return self._warp(self.base, *self._column(t))
        return self.base.copy()

    def _advected(self, t, vx, vy, amp=0.45, region=None):
        # a field of small refractive eddies carried along at (vx, vy) px/s, slowly changing
        if not hasattr(self, "_eddies"):
            r = np.random.default_rng(42)
            big = (H * 3, W * 3)
            self._eddies = [cv2.GaussianBlur(r.standard_normal(big).astype(np.float32), (0, 0), 3.0) for _ in range(2)]
            self._eddies = [e / (e.std() + 1e-6) for e in self._eddies]
        ox, oy = W - vx * t, H - vy * t
        mx = cv2.remap(self._eddies[0], XX + ox, YY + oy, cv2.INTER_LINEAR)
        my = cv2.remap(self._eddies[1], XX + ox, YY + oy, cv2.INTER_LINEAR)
        m = np.ones((H, W), np.float32) if region is None else region
        return (amp * mx * m).astype(np.float32), (amp * 0.7 * my * m).astype(np.float32)

    def _draft_right(self, t):
        if t < 8:
            return self.base.copy()
        band = (np.exp(-((YY - 120) / 55) ** 2) * (XX > 70)).astype(np.float32)
        return self._warp(self.base, *self._advected(t, 20.0, 0.0, region=band))

    def _warm_rising(self, t):
        if t < 8:
            return self.base.copy()
        col = (np.exp(-((XX - 160) / 40) ** 2)).astype(np.float32)
        return self._warp(self.base, *self._advected(t, 0.0, -15.0, region=col))

    def _jet_field(self, t, x0, y0, length=110, width=5.0, amp=1.2):
        # narrow turbulent jet rising from (x0, y0); fresh turbulence every frame
        along = np.clip((y0 - YY) / length, 0, 1)                 # 0 at nozzle, 1 at top
        cx = x0 + 4 * np.sin(YY / 15 + t * 5)
        w = width * (1 + 1.5 * along)
        mask = np.exp(-((XX - cx) / w) ** 2) * (YY < y0) * (YY > y0 - length)
        dx = amp * smooth_noise(self.rng, 2.0) * mask
        dy = amp * 0.7 * smooth_noise(self.rng, 2.0) * mask
        return dx.astype(np.float32), dy.astype(np.float32), mask.astype(np.float32)

    def _hand_jet(self, t):
        img = self.base.copy()
        hx, hy = 150 + 3 * np.sin(t * 2.1), 200 + 2 * np.sin(t * 1.7)   # hand sways a little
        if self.gas_on(t):
            dx, dy, _ = self._jet_field(t, hx, hy - 30)
            img = self._warp(img, dx, dy)
        if t >= 5:
            img = self._hand(img, hx, hy)
        return img

    def _aerosol(self, t):
        img = self.base.copy()
        hx, hy = 70 + 2 * np.sin(t * 2.3), 200 + 2 * np.sin(t * 1.9)
        nx, ny = hx + 20, hy - 30                                  # nozzle
        a_on, a_off = self.gas[0]
        if a_on <= t < a_off + 4:
            # spray for 4 s, then the mist drifts and fades for 4 s
            fade = 1.0 if t < a_off else max(0.0, 1 - (t - a_off) / 4)
            dist = np.hypot(XX - nx, YY - ny)
            ang = np.arctan2(-(YY - ny), XX - nx)                  # spraying up and to the right
            cone = np.exp(-((ang - 0.6) / 0.35) ** 2) * (dist < 150) * np.exp(-dist / 90)
            dens = np.clip(cone * (0.6 + 0.4 * smooth_noise(self.rng, 4.0)), 0, 1) * fade
            dx = 1.0 * smooth_noise(self.rng, 2.0) * dens
            dy = 0.8 * smooth_noise(self.rng, 2.0) * dens
            img = self._warp(img, dx.astype(np.float32), dy.astype(np.float32))
            haze = np.clip(dens * 1.3, 0, 0.85).astype(np.float32)
            local = cv2.GaussianBlur(img, (0, 0), 6)
            img = img * (1 - 0.4 * haze) + local * 0.4 * haze      # contrast x0.6 in dense mist
            img = img + 35 * haze                                  # mist scatters light: brighter
            core = np.clip((1 - dist / 25) * 2, 0, 1) * (t < a_off)
            img = img * (1 - core) + 225 * core                    # opaque white core at the nozzle
        if t >= 5:
            img = self._hand(img, hx, hy)
        return img

    def _walker(self, t):
        img = self.base.copy()
        for start in (10, 20):
            if start <= t < start + 2:
                img = self._body(img, -50 + (t - start) / 2 * 340)
        return img

    def _hand_wave(self, t):
        img = self.base.copy()
        if 10 <= t < 25:
            img = self._hand(img, 140 + 40 * np.sin(2 * np.pi * t), 150)
        return img

    def _hand_still_20s(self, t):
        img = self.base.copy()
        if 10 <= t < 12:
            img = self._hand(img, 250 - (t - 10) / 2 * 110, 160)   # moves in
        elif 12 <= t < 32:
            img = self._hand(img, 140, 160)                         # stays still
        return img

    def _lights(self, t):
        return self.base * (1.3 if t >= 10 else 1.0)

    def _shadow_drift(self, t):
        if t < 10:
            return self.base.copy()
        cx = -60 + (t - 10) * 10                                   # 10 px/s
        shade = 0.4 * np.exp(-(((XX - cx) / 50) ** 2 + ((YY - 120) / 80) ** 2))
        return self.base * (1 - shade)

    def _bump(self, t):
        if t < 10:
            return self.base.copy()
        return np.roll(self.base, 1, axis=1)

    def _close_hand_jet(self, t):
        img = self.base.copy()
        hx, hy = 125 + 4 * np.sin(t * 1.9), 230 + 3 * np.sin(t * 1.3)
        if self.gas_on(t):
            dx, dy, _ = self._jet_field(t, hx + 10, hy - 167, length=60)
            img = self._warp(img, dx, dy)
        if t >= 5:
            img = self._big_hand(img, hx, hy)
        return img

    def _close_hand_wave(self, t):
        img = self.base.copy()
        if 10 <= t < 25:
            img = self._big_hand(img, 120 + 45 * np.sin(1.5 * t), 225 + 15 * np.sin(2.3 * t))
        return img

    def _walker_plus_plume(self, t):
        img = self.base.copy()
        if self.gas_on(t):
            img = self._warp(img, *self._column(t))
        if 14 <= t < 16:
            img = self._body(img, -50 + (t - 14) / 2 * 340)
        return img


# duration (s), real gas intervals, and what the detector must do
#   alarm_within: seconds after the first gas onset by which the alarm must be on
#   hold:         alarm must stay on for the rest of the gas interval once raised
#   clear_within: seconds after the last gas offset by which the alarm must be off
#   no_alarm:     the alarm must never be on
SCENES = {
    "still":             dict(duration=60, gas=[], expect=dict(no_alarm=True)),
    "plume":             dict(duration=30, gas=[(10, 18)], expect=dict(alarm_within=3, clear_within=3)),
    "hand_jet":          dict(duration=30, gas=[(10, 20)], expect=dict(alarm_within=4, clear_within=3)),
    "aerosol":           dict(duration=30, gas=[(10, 14)], expect=dict(alarm_within=4, clear_within=7)),
    "walker":            dict(duration=30, gas=[], expect=dict(no_alarm=True)),
    "hand_wave":         dict(duration=30, gas=[], expect=dict(no_alarm=True)),
    "hand_still_20s":    dict(duration=40, gas=[], expect=dict(no_alarm=True)),
    "lights":            dict(duration=30, gas=[], expect=dict(no_alarm=True)),
    "shadow_drift":      dict(duration=45, gas=[], expect=dict(no_alarm=True)),
    "bump":              dict(duration=30, gas=[], expect=dict(no_alarm=True)),
    "walker_plus_plume": dict(duration=30, gas=[(10, 22)], expect=dict(alarm_within=3, hold=True, clear_within=3)),
    "close_hand_jet":    dict(duration=30, gas=[(10, 20)], expect=dict(alarm_within=4, clear_within=3)),
    "close_hand_wave":   dict(duration=30, gas=[], expect=dict(no_alarm=True)),
    "draft_right":       dict(duration=30, gas=[], expect={}, air="moving right"),
    "warm_rising":       dict(duration=30, gas=[], expect={}, air="rising"),
    "loop":              dict(duration=10 ** 9, gas=[], expect={}),
}

TEST_SCENES = [s for s in SCENES if s != "loop"]
