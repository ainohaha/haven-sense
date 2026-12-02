"""Background-oriented schlieren (BOS) plume detector, hub side.

A gas plume bends light, so the textured background behind it appears to shift by a
fraction of a pixel and to shimmer. Solid things (a hand, a person, a spray can) instead
hide the background. The detector:

  1. Averages N_REF frames into a reference of the still scene and measures each block's
     normal noise over N_NOISE frames (flow magnitude and frame-to-frame flicker).
  2. Each frame: local contrast normalisation (shadows, haze and lights matter less), dense
     optical flow (Farneback) from the reference, mean flow per BS x BS block.
  3. Solid-object test per block, LOCAL to where it happens:
       detailed block: after undoing the measured flow, does the background still match the
       reference? (normalised cross-correlation). Gas and thin mist keep the texture, so the
       match stays high; a hand replaces it, so the match collapses. A shift too large for
       gas also counts as solid.
       plain block: a large brightness change.
     Solid blocks, grown by OCCL_DILATE_PX (flow spills past an object's edge) and held for
     OCCL_DECAY_S, are left out. Everything else keeps being watched, so a lighter or spray
     next to a hand is still seen. Only an occluder covering BIG_OCCLUDER_FRAC of the view
     (someone right in front of the camera, more than 60 %) pauses detection, for MOTION_COOLDOWN_S.
  4. A plume = a contiguous cluster of over-threshold blocks that also SHIMMERS (flicker
     above its noise). A shadow, a moved object or a bumped camera gives a steady change
     and fails this.
  5. Alarm when hits fill CONFIRM_FRAC of the last CONFIRM_WINDOW_S. Clear after CLEAR_S
     without a hit (time when the plume's area is hidden by something solid doesn't count).
  6. Upkeep: an object that arrives and stays put for STATIC_OCCLUSION_S, or a change that
     never shimmers for FROZEN_S, is copied into the reference for those blocks only, which
     then re-measure their noise (N_NOISE frames, not watched meanwhile). Most
     of the view changing at once for DISTURB_S (camera moved) re-learns everything.

Tune with bos_replay.py on synthetic scenes (scenes.py) and recorded clips.
"""

import collections
import logging
import time

import cv2
import numpy as np

from airflow import AirflowTracker

log = logging.getLogger("bos")

DEFAULTS = {
    "block_size": 8,
    "n_ref": 16,              # frames averaged into the reference
    "n_noise": 50,            # frames used to measure per-block noise
    "k_sigma": 5.0,           # threshold = noise mean + k_sigma * noise std (higher = less sensitive)
    "min_thresh": 0.05,       # floor on the flow threshold, px
    "min_flicker_thresh": 0.05,  # floor on the flicker threshold, px per frame
    "watch_whole_view": True, # watch every block, plain areas too
    "min_texture": 3.0,       # mean gradient per pixel that counts as detailed (the "textured"
                              # count; with watch_whole_view False only these are watched)
    "lcn_sigma": 4.0,         # local contrast normalisation scale, px (0 = off)
    "lcn_floor": 4.0,         # local contrast below this (grey levels) counts as flat
    "flow_winsize": 11,
    "flow_levels": 2,
    # Solid objects
    "ref_std_min": 4.0,       # block contrast (grey levels) needed for the match test
    "ncc_min": 0.6,           # background match below this = something solid in front
    "max_shift_px": 6.0,      # block flow above this = solid object, not gas
    "max_bright_change": 30,  # plain block brightness change (after global match) = solid
    "occl_dilate_px": 12,     # grow solid areas by this (flow spills past an object's edge)
    "occl_decay_s": 0.7,      # keep a block masked this long after it was last solid
    "big_occluder_frac": 0.6,   # solid over this fraction of the view = pause detection (a hand held
                                # up close covers ~50 % and must not pause it: local masking handles it)
    "motion_cooldown_s": 1.5,
    # Plume decision
    "min_cluster_blocks": 6,  # touching active blocks for a hit
    "cluster_flicker_min": 1.0,  # the cluster's mean flicker / flicker threshold must reach this
    "global_frac": 0.6,       # above this fraction active = global change, not a plume
    "confirm_window_s": 2.0,
    "confirm_frac": 0.6,      # share of frames with a hit within the window
    "clear_s": 1.5,           # no hit this long = plume clear
    # Upkeep
    "disturb_s": 10,          # global change this long = camera moved: re-learn everything
    "static_occlusion_s": 15, # object that stays put this long joins the reference (its blocks only)
    "frozen_s": 30,           # change that never shimmers this long joins the reference
    "reref_interval_s": 600,  # full refresh when quiet this long
    # Overlay (dashboard only; never used for detection)
    "quiver": True,           # arrows for the measured background shift (BOS displacement field)
    "quiver_gain": 40.0,      # arrow length on the 2x picture per pixel of shift (legend shows 1 px)
    "quiver_ring": 2,         # also draw blocks this many blocks around a cluster, if over half the threshold
    "quiver_coherence": 0.6,  # neighbours' shifts must agree (|sum| / sum of lengths, 3x3): refraction is
                              # smooth, noise is not (synthetic gas and hot air: median 0.64-0.76; random 0.32)
}


class BOSDetector:
    def __init__(self, params=None):
        unknown = set(params or {}) - set(DEFAULTS)
        if unknown:
            raise ValueError(f"unknown BOS parameter(s): {', '.join(sorted(unknown))}")
        self.p = {**DEFAULTS, **(params or {})}
        self.alarm = False
        self.airflow = AirflowTracker()   # which way warm/cool air or gas moves in view (airflow.py)
        self.reset()

    def reset(self, now=None):
        """Start (re)learning the still scene. Keeps the alarm state."""
        now = time.time() if now is None else now
        self.phase = "ref"
        self.ref_acc = None
        self.ref_count = 0
        self.noise, self.noise_flick = [], []
        self.ref = self.ref_f = self.ref_lcn = None
        self.usable = self.textured = self.strong = None
        self.thr = self.flick_thr = None
        self.prev_flow = self.flow = self.mag = None
        self.hits = collections.deque()
        self.last_hit = now
        self.ref_time = now
        self.motion_until = 0.0
        self.disturb_since = None
        self.solid_since = self.masked_until = self.frozen_since = None
        self.rl = None                # blocks re-measuring their noise after joining the reference
        self.masked = None
        self.plume_blocks = None
        self.candidates = None        # blocks of clusters that look like gas (shown in the overlay)
        self.ratio_map = None
        self.vec = None               # block mean shift (x, y) in px, for the overlay arrows
        self.active = None            # blocks over threshold this frame (not solid, not masked)
        if hasattr(self, "airflow"):
            self.airflow.reset()
        self.last = {"usable": 0, "active": 0, "cluster": 0, "max_ratio": 0.0, "disturbed": False,
                     "moving": False, "occluded": 0, "masked": 0, "flicker": 0.0, "hit": False,
                     "hidden": False}

    # ---------------------------------------------------------------
    def _blocks(self, img, op="mean"):
        bs = self.p["block_size"]
        h, w = img.shape[:2]
        by, bx = h // bs, w // bs
        v = img[: by * bs, : bx * bs].reshape(by, bs, bx, bs)
        return v.mean(axis=(1, 3)) if op == "mean" else v.max(axis=(1, 3))

    def _to_px(self, blk, shape, edge=False):
        """Block map -> pixel map of the given shape (edge=True repeats the last block)."""
        bs = self.p["block_size"]
        px = np.kron(blk.astype(np.float32), np.ones((bs, bs), np.float32))
        pad = ((0, shape[0] - px.shape[0]), (0, shape[1] - px.shape[1]))
        return np.pad(px, pad, mode="edge") if edge else np.pad(px, pad)

    def _lcn(self, img):
        """Local contrast normalisation to 8 bit: texture stays, shadows/haze/lights mostly go."""
        s = self.p["lcn_sigma"]
        f = img.astype(np.float32)
        if s <= 0:
            return np.clip(f, 0, 255).astype(np.uint8)
        d = f - cv2.GaussianBlur(f, (0, 0), s)
        sd = np.sqrt(cv2.GaussianBlur(d * d, (0, 0), s))
        n = d / np.maximum(sd, self.p["lcn_floor"])
        return np.clip(128 + 40 * n, 0, 255).astype(np.uint8)

    def _flow(self, cur_lcn):
        return cv2.calcOpticalFlowFarneback(
            self.ref_lcn, cur_lcn, None, pyr_scale=0.5, levels=self.p["flow_levels"],
            winsize=self.p["flow_winsize"], iterations=3, poly_n=5, poly_sigma=1.1, flags=0)

    def _flow_between(self, a, b):
        return cv2.calcOpticalFlowFarneback(
            a, b, None, pyr_scale=0.5, levels=self.p["flow_levels"],
            winsize=self.p["flow_winsize"], iterations=3, poly_n=5, poly_sigma=1.1, flags=0)

    def _block_ncc(self, cur_f, flow):
        """Zero-mean normalised cross-correlation per block between the reference and the
        current frame with the measured flow undone (so a refractive shift still matches).
        Also returns the current frame's block means."""
        if getattr(self, "_grid", (None,))[0] != cur_f.shape:
            yy, xx = np.mgrid[0:cur_f.shape[0], 0:cur_f.shape[1]].astype(np.float32)
            self._grid = (cur_f.shape, xx, yy)
        _, xx, yy = self._grid
        b = cv2.remap(cur_f, xx + flow[..., 0], yy + flow[..., 1], cv2.INTER_LINEAR,
                      borderMode=cv2.BORDER_REPLICATE)
        a = self.ref_f
        ma, mb = self.ref_blocks, self._blocks(b)
        cov = self._blocks(a * b) - ma * mb
        va = self.ref_sq_blocks - ma * ma
        vb = self._blocks(b * b) - mb * mb
        return cov / np.sqrt(np.maximum(va * vb, 1e-6)), self._blocks(cur_f)

    def _set_reference(self, ref_f):
        self.ref_f = ref_f.astype(np.float32)
        self.ref = np.clip(self.ref_f, 0, 255).astype(np.uint8)
        self.ref_lcn = self._lcn(self.ref)
        self.ref_blocks = self._blocks(self.ref_f)
        self.ref_sq_blocks = self._blocks(self.ref_f * self.ref_f)
        blk_std = np.sqrt(np.maximum(self.ref_sq_blocks - self.ref_blocks ** 2, 0))
        self.strong = blk_std >= self.p["ref_std_min"]          # enough contrast for the match test
        gx = cv2.Sobel(self.ref_f, cv2.CV_32F, 1, 0, ksize=3) / 8.0
        gy = cv2.Sobel(self.ref_f, cv2.CV_32F, 0, 1, ksize=3) / 8.0
        self.textured = self._blocks(np.abs(gx) + np.abs(gy)) >= self.p["min_texture"]

    def _finish_reference(self):
        self._set_reference(self.ref_acc / self.ref_count)
        self.usable = np.ones_like(self.textured) if self.p["watch_whole_view"] else self.textured.copy()
        self.phase = "noise"

    def _finish_noise(self, now):
        p = self.p
        n = np.stack(self.noise)
        self.thr = np.maximum(n.mean(0) + p["k_sigma"] * n.std(0), p["min_thresh"])
        f = np.stack(self.noise_flick)
        self.flick_thr = np.maximum(f.mean(0) + p["k_sigma"] * f.std(0), p["min_flicker_thresh"])
        self.noise, self.noise_flick = [], []
        shape = self.thr.shape
        self.solid_since = np.full(shape, np.nan)
        self.masked_until = np.zeros(shape)
        self.frozen_since = np.full(shape, np.nan)
        self.rl = dict(mask=np.zeros(shape, bool), n=np.zeros(shape, int), f_n=np.zeros(shape, int),
                       s=np.zeros(shape), s2=np.zeros(shape), f=np.zeros(shape), f2=np.zeros(shape))
        self.phase = "run"
        self.ref_time = now

    def _absorb(self, blocks, cur_f, now, why):
        """Copy the current picture into the reference for these blocks only."""
        if not blocks.any():
            return
        px = self._to_px(blocks, cur_f.shape) > 0
        ref = self.ref_f.copy()
        ref[px] = cur_f[px]
        self._set_reference(ref)
        self.solid_since[blocks] = np.nan
        self.frozen_since[blocks] = np.nan
        rl = self.rl
        rl["mask"] |= blocks          # new content, new noise: re-measure it before watching
        for k in ("n", "f_n", "s", "s2", "f", "f2"):
            rl[k][blocks] = 0
        self.prev_flow = None
        log.info("BOS: %s; %d blocks joined the reference", why, int(blocks.sum()))

    # ---------------------------------------------------------------
    def process(self, gray, now=None):
        """Feed one grayscale frame. Returns the current status dict.
        now: the frame time in seconds (defaults to the clock; replays pass their own)."""
        p = self.p
        now = time.time() if now is None else now
        if self.ref is not None and gray.shape != self.ref.shape:
            self.reset(now)

        if self.phase == "ref":
            f = gray.astype(np.float32)
            self.ref_acc = f if self.ref_acc is None else self.ref_acc + f
            self.ref_count += 1
            if self.ref_count >= p["n_ref"]:
                self._finish_reference()
            return self.status()

        cur_f = gray.astype(np.float32)
        cur_lcn = self._lcn(gray)
        flow = self._flow(cur_lcn)
        mag = np.hypot(flow[..., 0], flow[..., 1])
        score = np.where(self.usable, self._blocks(mag), 0.0)
        had_prev = self.prev_flow is not None
        d = None
        if had_prev:
            d = flow - self.prev_flow
            flick = self._blocks(np.hypot(d[..., 0], d[..., 1]))
        else:
            flick = np.zeros_like(score)
        self.prev_flow, self.flow, self.mag = flow, flow, mag
        self.vec = (self._blocks(flow[..., 0]), self._blocks(flow[..., 1]))

        if self.phase == "noise":
            self.noise.append(score)
            if had_prev:
                self.noise_flick.append(flick)
            if len(self.noise) >= p["n_noise"]:
                self._finish_noise(now)
            return self.status()

        usable = self.usable
        n_usable = int(usable.sum())

        # ---- solid objects, handled where they are ----
        ncc, cur_blocks = self._block_ncc(cur_f, flow)
        bdiff = cur_blocks - self.ref_blocks
        if n_usable:
            bdiff = bdiff - np.median(bdiff[usable])
        solid = usable & np.where(self.strong, (ncc < p["ncc_min"]) | (score > p["max_shift_px"]),
                                  np.abs(bdiff) > p["max_bright_change"])
        n_solid = int(solid.sum())
        if n_usable and n_solid / n_usable > p["big_occluder_frac"]:
            self.motion_until = now + p["motion_cooldown_s"]
        moving = now < self.motion_until
        if n_solid:
            k = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * p["occl_dilate_px"] + 1,) * 2)
            grown = cv2.dilate(self._to_px(solid, gray.shape).astype(np.uint8), k)
            self.masked_until[self._blocks(grown, "max") > 0] = now + p["occl_decay_s"]
        rl = self.rl
        if rl["mask"].any():
            m = rl["mask"]
            rl["n"][m] += 1
            rl["s"][m] += score[m]
            rl["s2"][m] += score[m] ** 2
            if had_prev:
                rl["f_n"][m] += 1
                rl["f"][m] += flick[m]
                rl["f2"][m] += flick[m] ** 2
            done = m & (rl["n"] >= p["n_noise"]) & (rl["f_n"] >= 2)
            if done.any():
                n, fn = rl["n"][done], rl["f_n"][done]
                sm, fm = rl["s"][done] / n, rl["f"][done] / fn
                ssd = np.sqrt(np.maximum(rl["s2"][done] / n - sm ** 2, 0))
                fsd = np.sqrt(np.maximum(rl["f2"][done] / fn - fm ** 2, 0))
                self.thr[done] = np.maximum(sm + p["k_sigma"] * ssd, p["min_thresh"])
                self.flick_thr[done] = np.maximum(fm + p["k_sigma"] * fsd, p["min_flicker_thresh"])
                rl["mask"][done] = False
        masked = usable & ((now < self.masked_until) | rl["mask"])
        self.masked = masked
        self.solid_since[~solid] = np.nan
        self.solid_since[solid & np.isnan(self.solid_since)] = now

        # ---- plume candidates: clusters that also shimmer ----
        ratio = np.where(usable, score / self.thr, 0.0)
        fl_ratio = flick / self.flick_thr if had_prev else np.zeros_like(ratio)
        active = (ratio > 1.0) & usable & ~masked
        n_active = int(active.sum())
        self.active = active if (not moving) else np.zeros_like(active)
        cluster, flicker, best = 0, 0.0, None
        candidates = np.zeros_like(active)
        if n_active:
            n, labels, stats, _ = cv2.connectedComponentsWithStats(active.astype(np.uint8), connectivity=4)
            largest = (0, 0.0)
            for c in range(1, n):
                area = int(stats[c, cv2.CC_STAT_AREA])
                if area < p["min_cluster_blocks"]:
                    largest = max(largest, (area, 0.0))
                    continue
                comp = labels == c
                fk = float(fl_ratio[comp].mean())
                largest = max(largest, (area, fk))
                if fk >= p["cluster_flicker_min"]:
                    candidates |= comp
                    if best is None or area > cluster:
                        cluster, flicker, best = area, fk, comp
            if best is None:
                cluster, flicker = largest
        disturbed = n_usable > 0 and (n_active + n_solid) / n_usable > p["global_frac"]
        hit = best is not None and not disturbed and not moving

        # ---- airflow: follow how the refraction pattern moves (solid things left out) ----
        if moving or disturbed:
            self.airflow.pause()
        else:
            valid_px = self._to_px(usable & ~masked & ~solid, gray.shape) > 0
            self.airflow.update(cur_lcn, valid_px, now, self._flow_between)
        self.candidates = candidates if (not disturbed and not moving) else np.zeros_like(active)

        # ---- confirm / clear ----
        hidden = False
        if hit:
            self.last_hit = now
            self.plume_blocks = best
        elif self.alarm and self.plume_blocks is not None:
            # something solid is in front of the plume's area: can't tell, so it doesn't count as clear
            hidden = moving or solid[self.plume_blocks].mean() >= 0.5
            if hidden:
                self.last_hit = now
        self.hits.append((now, hit))
        while self.hits and self.hits[0][0] < now - p["confirm_window_s"]:
            self.hits.popleft()
        span = now - self.hits[0][0]
        frac = sum(h for _, h in self.hits) / len(self.hits)
        if not self.alarm and hit and span >= 0.9 * p["confirm_window_s"] and frac >= p["confirm_frac"]:
            self.alarm = True
        if self.alarm and now - self.last_hit >= p["clear_s"]:
            self.alarm = False

        # ---- steady changes that never shimmer ----
        steady = active & (fl_ratio < p["cluster_flicker_min"])
        self.frozen_since[~steady] = np.nan
        self.frozen_since[steady & np.isnan(self.frozen_since)] = now

        self.disturb_since = (self.disturb_since or now) if disturbed else None
        self.ratio_map = np.where(masked, 0.0, ratio)
        self.last = {"usable": n_usable, "active": n_active, "cluster": cluster,
                     "max_ratio": float(self.ratio_map.max()) if n_usable else 0.0,
                     "disturbed": bool(disturbed), "moving": bool(moving), "occluded": n_solid,
                     "masked": int(masked.sum()), "flicker": round(flicker, 2), "hit": bool(hit),
                     "hidden": bool(hidden)}

        # ---- upkeep ----
        static = solid & (now - self.solid_since > p["static_occlusion_s"])
        frozen = steady & (now - self.frozen_since > p["frozen_s"])
        keep = best if (hit and best is not None) else np.zeros_like(solid)
        if not self.alarm and self.disturb_since and now - self.disturb_since > p["disturb_s"]:
            log.info("BOS: most of the view changed (camera moved?). Re-learning the scene.")
            self.reset(now)
        elif static.any():
            # take in the object's whole masked footprint: its soft edges were hidden, not solid
            k = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * p["occl_dilate_px"] + 1,) * 2)
            grown = self._blocks(cv2.dilate(self._to_px(static, gray.shape).astype(np.uint8), k), "max") > 0
            self._absorb(grown & usable & ~keep, cur_f, now, "something was put in view and stayed")
        elif frozen.any():
            self._absorb(frozen & ~keep, cur_f, now, "a change that does not shimmer (not gas)")
        elif (not self.alarm and now - self.last_hit > p["reref_interval_s"]
              and now - self.ref_time > p["reref_interval_s"]):
            self.reset(now)
        return self.status()

    def status(self):
        textured = int(self.textured.sum()) if self.textured is not None else 0
        air = self.airflow.summary() if self.phase == "run" else {"active": False}
        return {"phase": self.phase, "alarm": self.alarm, "textured": textured, "airflow": air, **self.last}

    # ---------------------------------------------------------------
    def _quiver(self, img, scale):
        """Arrows for the measured background shift (BOS displacement field), coloured blue to red by how
        far over its own threshold each block is. Drawn on every cluster of at least min_cluster_blocks
        blocks over threshold (hot air and drafts too, not only what the detector calls gas; the orange
        shading marks that) and around it down to half the threshold. Solid objects are left out and a
        quiet scene stays clean. Length: quiver_gain px per pixel of shift; the legend arrow is 1 px."""
        p = self.p
        if (self.phase != "run" or self.vec is None or self.ratio_map is None or self.active is None
                or self.last.get("disturbed") or self.last.get("moving")):
            return img
        n, labels, stats, _ = cv2.connectedComponentsWithStats(self.active.astype(np.uint8), connectivity=8)
        core = np.zeros_like(self.active)
        for c in range(1, n):
            if stats[c, cv2.CC_STAT_AREA] >= p["min_cluster_blocks"]:
                core |= labels == c
        if self.candidates is not None:
            core |= self.candidates
        if not core.any():
            return img
        r = int(p["quiver_ring"])
        k = np.ones((2 * r + 1, 2 * r + 1), np.uint8)
        near = cv2.dilate(core.astype(np.uint8), k) > 0
        show = (core | (near & (self.ratio_map > 0.5))) & self.usable
        if self.masked is not None:
            show &= ~self.masked
        # Only where a shift can be measured (texture) and agrees with its neighbours: a plain wall lit by
        # a flickering flame gives brightness noise in every direction, not a displacement field
        if self.textured is not None:
            show &= self.textured
        vx, vy = self.vec
        k3 = np.ones((3, 3), np.float32)
        sx = cv2.filter2D(vx.astype(np.float32), -1, k3, borderType=cv2.BORDER_CONSTANT)
        sy = cv2.filter2D(vy.astype(np.float32), -1, k3, borderType=cv2.BORDER_CONSTANT)
        sm = cv2.filter2D(np.hypot(vx, vy).astype(np.float32), -1, k3, borderType=cv2.BORDER_CONSTANT)
        show &= np.hypot(sx, sy) >= p["quiver_coherence"] * np.maximum(sm, 1e-6)
        if not show.any():
            return img
        bs = p["block_size"] * scale
        gain = p["quiver_gain"]
        cap = 2.0 * bs
        # 0.5x threshold blue .. 10x red, log scale; stop before the colormap's dark maroon end
        level = 0.92 * np.clip(np.log(np.maximum(self.ratio_map, 1e-6) / 0.5) / np.log(20.0), 0, 1)
        colours = cv2.applyColorMap((level * 255).astype(np.uint8).reshape(-1, 1), cv2.COLORMAP_JET).reshape(
            level.shape + (3,))
        for by, bx in zip(*np.nonzero(show)):
            dx, dy = float(vx[by, bx]) * gain, float(vy[by, bx]) * gain
            n = (dx * dx + dy * dy) ** 0.5
            if n < 3:
                continue
            if n > cap:
                dx, dy = dx * cap / n, dy * cap / n
            x0, y0 = int((bx + 0.5) * bs), int((by + 0.5) * bs)
            c = tuple(int(v) for v in colours[by, bx])
            cv2.arrowedLine(img, (x0, y0), (int(x0 + dx), int(y0 + dy)), c, 2, cv2.LINE_AA, tipLength=0.4)
        w = img.shape[1]
        x1, y = w - 14, 22
        cv2.arrowedLine(img, (int(x1 - gain), y), (x1, y), (255, 255, 255), 2, cv2.LINE_AA, tipLength=0.3)
        cv2.putText(img, "1 px shift", (int(x1 - gain) - 4, y + 18), cv2.FONT_HERSHEY_SIMPLEX, 0.45,
                    (255, 255, 255), 1, cv2.LINE_AA)
        return img

    def overlay(self, gray, scale=2):
        """Colour frame for the dashboard. Orange = what the detector treats as possible gas:
        clusters that are over threshold AND shimmer, shaded by how far over threshold they are.
        Normal flicker, drift and solid objects are never painted, so a quiet scene shows no
        orange at all. Red-orange while the alarm is on. Arrows (quiver): the measured shift of the
        background wherever a cluster is over threshold, blue (half the threshold) to red (10x or more)."""
        img = cv2.cvtColor(gray, cv2.COLOR_GRAY2BGR).astype(np.float32)
        if self.usable is not None and not self.usable.all():
            img[self._to_px(~self.usable, gray.shape) > 0] *= 0.3
        if (self.phase == "run" and self.mag is not None and self.thr is not None
                and self.candidates is not None and self.candidates.any()):
            thr_px = self._to_px(self.thr, gray.shape, edge=True)
            region = cv2.GaussianBlur(self._to_px(self.candidates, gray.shape), (0, 0), 3)
            heat = np.clip((self.mag / thr_px - 0.7) / 1.3, 0, 1).astype(np.float32)
            heat = cv2.GaussianBlur(heat, (0, 0), 2) * np.clip(region * 1.5, 0, 1)
            heat = np.clip(0.35 + 0.65 * heat, 0, 1) * (region > 0.15)       # always visible where flagged
            heat = cv2.GaussianBlur(heat.astype(np.float32), (0, 0), 2)
            warm = np.array([30, 60, 235] if self.alarm else [40, 110, 240], np.float32)   # BGR
            a = 0.35 if self.p["quiver"] else 0.7          # lighter shading under the arrows
            img = img * (1 - heat[..., None] * a) + warm * (heat[..., None] * a)
        img = np.clip(img, 0, 255).astype(np.uint8)
        img = cv2.resize(img, None, fx=scale, fy=scale, interpolation=cv2.INTER_NEAREST)
        if self.p["quiver"]:
            img = self._quiver(img, scale)
        if self.phase == "run" and not self.last.get("moving") and not self.last.get("disturbed"):
            img = self.airflow.draw(img, scale)
        msg = None
        if self.phase != "run":
            msg = "Learning the still scene..." if self.phase == "ref" else "Measuring normal flicker..."
        elif self.last.get("moving"):
            msg = "Something right in front of the camera - paused"
        elif self.last.get("disturbed"):
            msg = "Whole view changed (camera moved?) - re-learning soon"
        if msg:
            cv2.putText(img, msg, (12, 28), cv2.FONT_HERSHEY_SIMPLEX, 0.6, (0, 0, 0), 4, cv2.LINE_AA)
            cv2.putText(img, msg, (12, 28), cv2.FONT_HERSHEY_SIMPLEX, 0.6, (255, 255, 255), 2, cv2.LINE_AA)
        return img
