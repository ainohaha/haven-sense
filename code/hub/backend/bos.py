"""Background-oriented schlieren (BOS) plume detector, hub side.

Same pipeline as the node's fallback detector, but the per-block score is the mean
dense optical flow (Farneback) between the reference and the current frame, i.e. the
apparent background displacement in pixels, instead of the node's |diff| / gradient
approximation.

  1. Average N_REF frames into a reference of the still scene.
  2. Split into BS x BS blocks and watch all of them (watch_whole_view). Plain blocks get
     their own noise threshold; textured ones are the most sensitive.
  3. Measure each block's normal flow noise over N_NOISE frames -> per-block threshold.
  4. Each frame: brightness-match, flow vs reference, per-block mean magnitude.
  5. Blocks where something solid moved in front of the background (a person, a hand, a
     pet) are "occluded": the background shifts by more than a plume can bend it, or the
     block's brightness changes. While anything is occluded, and for a few seconds after,
     nothing counts as a plume.
  6. A contiguous cluster of over-threshold blocks lasting CONFIRM_S = alarm.
     Most of the frame changing at once = camera bump / lighting, re-learn the reference.
"""

import logging
import time

import cv2
import numpy as np

log = logging.getLogger("bos")

DEFAULTS = {
    "block_size": 16,
    "n_ref": 16,             # frames averaged into the reference
    "n_noise": 30,           # frames used to measure per-block noise
    "k_sigma": 6.0,          # threshold = noise mean + k_sigma * noise std (higher = less sensitive)
    "min_thresh": 0.05,      # floor on threshold, px of displacement
    "watch_whole_view": True,# run BOS on every block of the picture, plain areas too
    "min_texture": 3.0,      # mean gradient per pixel that counts as "textured" (more sensitive);
                             # with watch_whole_view False, blocks below this are ignored
    "min_cluster_blocks": 4, # touching active blocks for a frame to count as a hit
    "global_frac": 0.6,      # above this fraction active = global change, not plume
    "confirm_s": 2.0,        # a plume must keep showing this long (fast movement is over sooner)
    "confirm_gap_frames": 2, # missed frames tolerated inside that time (plumes flicker)
    "clear_frames": 15,
    "disturb_s": 10,         # global change this long = camera moved / lighting changed: re-learn
    # Moving people and objects. Gas bends the background by about a pixel at most and keeps
    # its brightness; something solid passing in front shifts it far more or changes brightness.
    "max_shift_px": 2.5,     # block flow above this = solid object, not gas
    "max_bright_change": 18, # block brightness change (0-255, after global match) above this = solid object
    "motion_blocks": 2,      # this many occluded blocks = something is moving in view
    "motion_cooldown_s": 3.0,# keep ignoring plumes this long after the movement stops
    "static_occlusion_s": 15,# an object that arrived and stays put this long becomes part of the scene
    "reref_interval_s": 600, # refresh the reference when quiet this long
    # A plume shimmers, so its blocks change from frame to frame. Something that moved and
    # then stayed put (camera bumped, object set down) gives the same high score every frame.
    "frozen_flux": 0.4,      # mean frame-to-frame change of active blocks (in thresholds) below this = not moving
    "frozen_s": 30,          # a "plume" that has not moved for this long is a scene change: re-learn
}


class BOSDetector:
    def __init__(self, params=None):
        self.p = {**DEFAULTS, **(params or {})}
        self.reset()

    def reset(self):
        """Start (re)learning the still scene. Keeps the alarm state."""
        self.phase = "ref"
        self.ref_acc = None
        self.ref_count = 0
        self.noise = []
        self.ref = None
        self.usable = None
        self.textured = None
        self.thr = None
        self.clear_streak = self.miss_run = 0
        self.hit_since = self.disturb_since = self.occl_since = None
        self.motion_until = 0.0
        self.occluded = None
        self.prev_occluded = None
        self.ref_time = time.time()
        if not hasattr(self, "alarm"):
            self.alarm = False
            self.last_hit = time.time()
        self.last = {"usable": 0, "active": 0, "cluster": 0, "max_ratio": 0.0, "disturbed": False}
        self.ratio_map = None
        self.mag = None
        self.prev_ratio = None
        self.frozen_since = None

    # ---------------------------------------------------------------
    def _blocks(self, img):
        bs = self.p["block_size"]
        h, w = img.shape[:2]
        by, bx = h // bs, w // bs
        return img[: by * bs, : bx * bs].reshape(by, bs, bx, bs).mean(axis=(1, 3))

    def _flow_mag(self, gray):
        mean = float(gray.mean())
        scale = self.ref_mean / mean if mean > 1 else 1.0
        cur = np.clip(gray.astype(np.float32) * scale, 0, 255).astype(np.uint8)
        self.cur = cur
        flow = cv2.calcOpticalFlowFarneback(
            self.ref, cur, None, pyr_scale=0.5, levels=2, winsize=15,
            iterations=3, poly_n=5, poly_sigma=1.1, flags=0)
        return np.hypot(flow[..., 0], flow[..., 1])

    def _finish_reference(self):
        ref = self.ref_acc / self.ref_count
        self.ref = np.clip(ref, 0, 255).astype(np.uint8)
        self.ref_mean = float(ref.mean())
        self.ref_blocks = self._blocks(ref)
        # Sobel 3x3 is 8x the per-pixel central difference, so /8 matches the node's units
        gx = cv2.Sobel(ref, cv2.CV_32F, 1, 0, ksize=3) / 8.0
        gy = cv2.Sobel(ref, cv2.CV_32F, 0, 1, ksize=3) / 8.0
        self.textured = self._blocks(np.abs(gx) + np.abs(gy)) >= self.p["min_texture"]
        self.usable = np.ones_like(self.textured) if self.p["watch_whole_view"] else self.textured
        self.phase = "noise"

    def _finish_noise(self):
        n = np.stack(self.noise)
        self.thr = np.maximum(n.mean(0) + self.p["k_sigma"] * n.std(0), self.p["min_thresh"])
        self.noise = []
        self.phase = "run"
        self.ref_time = time.time()

    # ---------------------------------------------------------------
    def process(self, gray):
        """Feed one grayscale frame. Returns the current status dict."""
        p = self.p
        if self.ref is not None and gray.shape != self.ref.shape:
            self.reset()

        if self.phase == "ref":
            f = gray.astype(np.float32)
            self.ref_acc = f if self.ref_acc is None else self.ref_acc + f
            self.ref_count += 1
            if self.ref_count >= p["n_ref"]:
                self._finish_reference()
            return self.status()

        mag = self._flow_mag(gray)
        score = np.where(self.usable, self._blocks(mag), 0.0)
        self.mag = mag

        if self.phase == "noise":
            self.noise.append(score)
            if len(self.noise) >= p["n_noise"]:
                self._finish_noise()
            return self.status()

        now = time.time()
        n_usable = int(self.usable.sum())
        ratio = np.where(self.usable, score / self.thr, 0.0)

        # Something solid moving in view? (see max_shift_px / max_bright_change)
        bdiff = self._blocks(self.cur.astype(np.float32)) - self.ref_blocks
        if n_usable:
            bdiff -= np.median(bdiff[self.usable])
        # flow is only a reliable pixel shift on textured blocks; brightness works everywhere
        occluded = self.usable & ((self.textured & (score > p["max_shift_px"]))
                                  | (np.abs(bdiff) > p["max_bright_change"]))
        n_occ = int(occluded.sum())
        if n_occ >= p["motion_blocks"]:
            self.motion_until = now + p["motion_cooldown_s"]
        moving = now < self.motion_until
        # an object that arrived and then stayed put becomes part of the scene
        if n_occ >= p["motion_blocks"] and self.prev_occluded is not None and \
                (occluded & self.prev_occluded).sum() >= 0.8 * max(n_occ, int(self.prev_occluded.sum())):
            self.occl_since = self.occl_since or now
        else:
            self.occl_since = None
        self.prev_occluded = occluded
        self.occluded = occluded

        active = (ratio > 1.0) & ~occluded
        n_active = int(active.sum())
        cluster = 0
        if n_active:
            n, _, stats, _ = cv2.connectedComponentsWithStats(active.astype(np.uint8), connectivity=4)
            cluster = int(stats[1:, cv2.CC_STAT_AREA].max()) if n > 1 else 0
        disturbed = n_usable > 0 and (n_active + n_occ) / n_usable > p["global_frac"]
        hit = not disturbed and not moving and cluster >= p["min_cluster_blocks"]

        if hit:
            self.hit_since = self.hit_since or now
            self.miss_run = self.clear_streak = 0
            self.last_hit = now
        else:
            self.clear_streak += 1
            self.miss_run += 1
            if self.miss_run > p["confirm_gap_frames"]:
                self.hit_since = None
        self.disturb_since = (self.disturb_since or now) if disturbed else None

        if not self.alarm and self.hit_since and now - self.hit_since >= p["confirm_s"]:
            self.alarm = True
        if self.alarm and self.clear_streak >= p["clear_frames"] and not moving:
            self.alarm = False

        # Is the change still moving? (see frozen_flux)
        flux = None
        if hit and self.prev_ratio is not None and n_active:
            flux = float(np.abs(ratio - self.prev_ratio)[active].mean())
        self.prev_ratio = ratio
        if flux is not None and flux < p["frozen_flux"]:
            self.frozen_since = self.frozen_since or now
        else:
            self.frozen_since = None

        self.ratio_map = np.where(occluded, 0.0, ratio)
        self.last = {"usable": n_usable, "active": n_active, "cluster": cluster,
                     "max_ratio": float(self.ratio_map.max()) if n_usable else 0.0, "disturbed": bool(disturbed),
                     "moving": bool(moving), "occluded": n_occ}

        if self.frozen_since and now - self.frozen_since > p["frozen_s"]:
            log.warning("BOS: change has not moved for %ds, so it is not gas (camera or object moved). "
                        "Re-learning the scene.", p["frozen_s"])
            self.alarm = False
            self.reset()
        elif self.occl_since and now - self.occl_since > p["static_occlusion_s"]:
            log.info("BOS: something was put in view and stayed. Re-learning the scene.")
            self.reset()  # keeps any alarm already raised
        elif not self.alarm and self.disturb_since and now - self.disturb_since > p["disturb_s"]:
            self.reset()  # camera moved or lighting changed
        elif (not self.alarm and now - self.last_hit > p["reref_interval_s"]
              and now - self.ref_time > p["reref_interval_s"]):
            self.reset()
        return self.status()

    def status(self):
        textured = int(self.textured.sum()) if self.textured is not None else 0
        return {"phase": self.phase, "alarm": self.alarm, "textured": textured, **self.last}

    # ---------------------------------------------------------------
    def overlay(self, gray, scale=2):
        """Color frame for the dashboard: ignored blocks darkened, flow shown as heat,
        over-threshold blocks outlined."""
        bs = self.p["block_size"]
        img = cv2.cvtColor(gray, cv2.COLOR_GRAY2BGR).astype(np.float32)
        if self.usable is not None:
            dark = np.kron(~self.usable, np.ones((bs, bs))).astype(bool)
            dark = np.pad(dark, ((0, img.shape[0] - dark.shape[0]), (0, img.shape[1] - dark.shape[1])),
                          constant_values=True)
            img[dark] *= 0.3
        if self.phase == "run" and self.mag is not None and self.thr is not None:
            # Heat where flow exceeds half of the local threshold
            thr_px = np.kron(self.thr, np.ones((bs, bs)))
            thr_px = np.pad(thr_px, ((0, img.shape[0] - thr_px.shape[0]), (0, img.shape[1] - thr_px.shape[1])),
                            mode="edge")
            heat = np.clip((self.mag / thr_px - 0.5) / 1.5, 0, 1).astype(np.float32)
            if self.usable is not None:
                heat[dark] = 0   # before the blur too, so ignored blocks don't glow onto their neighbours' edges
            if self.occluded is not None:
                occ = np.kron(self.occluded, np.ones((bs, bs))).astype(bool)
                occ = np.pad(occ, ((0, img.shape[0] - occ.shape[0]), (0, img.shape[1] - occ.shape[1])))
                heat[occ] = 0    # a person or object passing: not gas, don't paint it
            heat = cv2.GaussianBlur(heat, (0, 0), 3)
            if self.usable is not None:
                heat[dark] = 0
            warm = np.array([40, 90, 230], np.float32)  # BGR orange-red
            img = img * (1 - heat[..., None] * 0.75) + warm * (heat[..., None] * 0.75)
        img = np.clip(img, 0, 255).astype(np.uint8)
        img = cv2.resize(img, None, fx=scale, fy=scale, interpolation=cv2.INTER_NEAREST)

        if self.phase == "run" and self.ratio_map is not None:
            color = (40, 40, 220) if self.alarm else (255, 255, 255)
            for y, x in zip(*np.nonzero(self.ratio_map > 1.0)):
                cv2.rectangle(img, (x * bs * scale, y * bs * scale),
                              ((x + 1) * bs * scale - 1, (y + 1) * bs * scale - 1), color, 2)
        if self.phase == "run" and self.last.get("moving"):
            cv2.putText(img, "Movement in view - not gas", (12, 28), cv2.FONT_HERSHEY_SIMPLEX, 0.7,
                        (255, 255, 255), 2, cv2.LINE_AA)
        if self.phase != "run":
            label = "Learning still scene..." if self.phase == "ref" else "Measuring noise..."
            cv2.putText(img, label, (12, 28), cv2.FONT_HERSHEY_SIMPLEX, 0.7, (255, 255, 255), 2, cv2.LINE_AA)
        return img
