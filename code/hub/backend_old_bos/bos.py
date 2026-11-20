"""Background-oriented schlieren (BOS) plume detector, hub side.

Same pipeline as the node's fallback detector, but the per-block score is the mean
dense optical flow (Farneback) between the reference and the current frame, i.e. the
apparent background displacement in pixels, instead of the node's |diff| / gradient
approximation.

  1. Average N_REF frames into a reference of the still scene.
  2. Split into BS x BS blocks; ignore blocks with too little texture (BOS needs detail).
  3. Measure each block's normal flow noise over N_NOISE frames -> per-block threshold.
  4. Each frame: brightness-match, flow vs reference, per-block mean magnitude.
  5. A contiguous cluster of over-threshold blocks for CONFIRM_FRAMES frames = alarm.
     Most of the frame changing at once = camera bump / lighting, re-learn the reference.
"""

import time

import cv2
import numpy as np

DEFAULTS = {
    "block_size": 16,
    "n_ref": 16,             # frames averaged into the reference
    "n_noise": 30,           # frames used to measure per-block noise
    "k_sigma": 5.0,          # threshold = noise mean + k_sigma * noise std
    "min_thresh": 0.05,      # floor on threshold, px of displacement
    "min_texture": 3.0,      # min mean gradient per pixel for a usable block
    "min_cluster_blocks": 3, # touching active blocks for a frame to count as a hit
    "global_frac": 0.6,      # above this fraction active = global change, not plume
    "confirm_frames": 4,
    "clear_frames": 15,
    "disturb_frames": 20,
    "reref_interval_s": 600, # refresh the reference when quiet this long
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
        self.thr = None
        self.hit_streak = self.clear_streak = self.disturb_streak = 0
        self.ref_time = time.time()
        if not hasattr(self, "alarm"):
            self.alarm = False
            self.last_hit = time.time()
        self.last = {"usable": 0, "active": 0, "cluster": 0, "max_ratio": 0.0, "disturbed": False}
        self.ratio_map = None
        self.mag = None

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
        flow = cv2.calcOpticalFlowFarneback(
            self.ref, cur, None, pyr_scale=0.5, levels=2, winsize=15,
            iterations=3, poly_n=5, poly_sigma=1.1, flags=0)
        return np.hypot(flow[..., 0], flow[..., 1])

    def _finish_reference(self):
        ref = self.ref_acc / self.ref_count
        self.ref = np.clip(ref, 0, 255).astype(np.uint8)
        self.ref_mean = float(ref.mean())
        # Sobel 3x3 is 8x the per-pixel central difference, so /8 matches the node's units
        gx = cv2.Sobel(ref, cv2.CV_32F, 1, 0, ksize=3) / 8.0
        gy = cv2.Sobel(ref, cv2.CV_32F, 0, 1, ksize=3) / 8.0
        self.usable = self._blocks(np.abs(gx) + np.abs(gy)) >= self.p["min_texture"]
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

        ratio = np.where(self.usable, score / self.thr, 0.0)
        active = ratio > 1.0
        n_usable = int(self.usable.sum())
        n_active = int(active.sum())
        cluster = 0
        if n_active:
            n, _, stats, _ = cv2.connectedComponentsWithStats(active.astype(np.uint8), connectivity=4)
            cluster = int(stats[1:, cv2.CC_STAT_AREA].max()) if n > 1 else 0
        disturbed = n_usable > 0 and n_active / n_usable > p["global_frac"]
        hit = not disturbed and cluster >= p["min_cluster_blocks"]

        now = time.time()
        if hit:
            self.hit_streak += 1
            self.clear_streak = 0
            self.last_hit = now
        else:
            self.clear_streak += 1
            self.hit_streak = 0
        self.disturb_streak = self.disturb_streak + 1 if disturbed else 0

        if not self.alarm and self.hit_streak >= p["confirm_frames"]:
            self.alarm = True
        if self.alarm and self.clear_streak >= p["clear_frames"]:
            self.alarm = False

        self.ratio_map = ratio
        self.last = {"usable": n_usable, "active": n_active, "cluster": cluster,
                     "max_ratio": float(ratio.max()) if n_usable else 0.0, "disturbed": bool(disturbed)}

        if not self.alarm and self.disturb_streak >= p["disturb_frames"]:
            self.reset()  # camera moved or lighting changed
        elif (not self.alarm and now - self.last_hit > p["reref_interval_s"]
              and now - self.ref_time > p["reref_interval_s"]):
            self.reset()
        return self.status()

    def status(self):
        return {"phase": self.phase, "alarm": self.alarm, **self.last}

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
            heat = np.clip((self.mag / thr_px - 0.5) / 1.5, 0, 1)
            heat = cv2.GaussianBlur(heat.astype(np.float32), (0, 0), 3)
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
        if self.phase != "run":
            label = "Learning still scene..." if self.phase == "ref" else "Measuring noise..."
            cv2.putText(img, label, (12, 28), cv2.FONT_HERSHEY_SIMPLEX, 0.7, (255, 255, 255), 2, cv2.LINE_AA)
        return img
