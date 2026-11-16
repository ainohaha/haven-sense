#!/usr/bin/env python3
"""Replay camera frames through the BOS detector and score the result.

Sources
  --synthetic NAME     a scene from scenes.py (or "all" for every test scene)
  CLIP_DIR             a clip recorded by the hub (POST /api/record/<device>): NNNNNN.jpg
                       frames, meta.jsonl (one line per frame with "t") and, if you marked
                       it, truth.json ({"gas": [[on, off], ...]})

Examples
  python bos_replay.py --synthetic all --check
  python bos_replay.py --synthetic hand_jet -v
  python bos_replay.py ~/haven_clips/node-kids/20261116_1530_lighter --check
  python bos_replay.py --synthetic all --sweep k_sigma=4,5,6 --sweep min_cluster_blocks=4,6
  python bos_replay.py --synthetic aerosol --overlay-out aerosol.mp4
  python bos_replay.py --synthetic plume --param confirm_window_s=1.5

Frames go through JPEG q92 first (as the node sends them) unless --no-jpeg.
Exit code is 1 if --check finds a failed expectation.
"""
import argparse
import itertools
import json
import os
import sys

import cv2
import numpy as np

from bos import BOSDetector

# Default expectations for a real clip that has truth.json
CLIP_EXPECT = dict(alarm_within=5, clear_within=6)


def parse_value(v):
    for cast in (int, float):
        try:
            return cast(v)
        except ValueError:
            pass
    return {"true": True, "false": False}.get(v.lower(), v)


class Source:
    def __init__(self, name, frames, gas, expect):
        self.name, self.frames, self.gas, self.expect = name, frames, gas, expect


def synthetic_source(name, fps):
    import scenes
    s = scenes.Scene(name, fps=fps)
    return Source(name, s.frames, s.gas, s.expect)


def clip_source(path):
    meta_path = os.path.join(path, "meta.jsonl")
    times = []
    if os.path.exists(meta_path):
        with open(meta_path) as f:
            times = [json.loads(line)["t"] for line in f if line.strip()]
    files = sorted(fn for fn in os.listdir(path) if fn.endswith(".jpg"))
    gas, expect = [], {}
    truth = os.path.join(path, "truth.json")
    if os.path.exists(truth):
        with open(truth) as f:
            gas = [tuple(g) for g in json.load(f).get("gas", [])]
        expect = dict(CLIP_EXPECT) if gas else dict(no_alarm=True)

    def frames():
        t0 = times[0] if times else 0.0
        for i, fn in enumerate(files):
            t = (times[i] - t0) if i < len(times) else i / 10.0
            img = cv2.imread(os.path.join(path, fn), cv2.IMREAD_GRAYSCALE)
            if img is not None:
                yield t, img
    return Source(os.path.basename(path.rstrip("/")), frames, [(a - (times[0] if times else 0), b - (times[0] if times else 0)) for a, b in gas], expect)


def run(src, params, jpeg=True, verbose=False, overlay_out=None):
    det = BOSDetector(params)
    timeline = []          # (t, alarm, status)
    writer = None
    for t, img in src.frames():
        if jpeg:
            img = cv2.imdecode(cv2.imencode(".jpg", img, [cv2.IMWRITE_JPEG_QUALITY, 92])[1], cv2.IMREAD_GRAYSCALE)
        st = det.process(img, now=t)
        timeline.append((t, bool(st["alarm"]), st))
        if verbose:
            gas = any(a <= t < b for a, b in src.gas)
            print(f"{t:6.1f}s {st['phase']:5s} gas={'Y' if gas else '.'} alarm={'ALARM' if st['alarm'] else '.':5s} "
                  f"cluster={st.get('cluster', 0):3d} active={st.get('active', 0):3d} occl={st.get('occluded', 0):3d} "
                  f"max={st.get('max_ratio', 0):5.2f} moving={'Y' if st.get('moving') else '.'} "
                  f"flicker={st.get('flicker', 0):.2f}")
        if overlay_out:
            frame = det.overlay(img)
            if writer is None:
                writer = cv2.VideoWriter(overlay_out, cv2.VideoWriter_fourcc(*"mp4v"), 10, frame.shape[1::-1])
            writer.write(frame)
    if writer:
        writer.release()
    return timeline


def score(src, timeline):
    """Check the timeline against the source's expectations. Returns (ok, summary dict)."""
    exp = src.expect
    alarm_times = [t for t, a, _ in timeline if a]
    out = {"alarm_s": round(len(alarm_times) / max(1, len(timeline)) * (timeline[-1][0] if timeline else 0), 1)}
    fails = []
    if exp.get("no_alarm"):
        if alarm_times:
            fails.append(f"false alarm at {alarm_times[0]:.1f}s")
        out["false_alarm_at"] = alarm_times[0] if alarm_times else None
    if src.gas and "alarm_within" in exp:
        on, off = src.gas[0][0], src.gas[-1][1]
        first = next((t for t, a, _ in timeline if a and t >= on), None)
        early = next((t for t, a, _ in timeline if a and t < on), None)
        out["time_to_alarm"] = None if first is None else round(first - on, 1)
        if early is not None:
            fails.append(f"alarm before the gas at {early:.1f}s")
        if first is None or first - on > exp["alarm_within"]:
            fails.append(f"no alarm within {exp['alarm_within']}s of gas (got {out['time_to_alarm']})")
        if exp.get("hold") and first is not None:
            drops = [t for t, a, _ in timeline if first <= t < off and not a]
            if drops:
                fails.append(f"alarm dropped during the gas at {drops[0]:.1f}s")
        if "clear_within" in exp:
            late = [t for t, a, _ in timeline if a and t > off + exp["clear_within"]]
            if late:
                fails.append(f"alarm still on {late[0] - off:.1f}s after the gas stopped")
    still = [st.get("cluster", 0) for t, a, st in timeline
             if st["phase"] == "run" and not any(a0 - 1 <= t < b0 + 8 for a0, b0 in src.gas)]
    out["max_quiet_cluster"] = max(still) if still else 0
    out["fails"] = fails
    return not fails, out


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("clips", nargs="*", help="recorded clip folders")
    ap.add_argument("--synthetic", action="append", default=[], metavar="NAME")
    ap.add_argument("--fps", type=float, default=10.0, help="frame rate for synthetic scenes")
    ap.add_argument("--param", action="append", default=[], metavar="K=V", help="override a bos.DEFAULTS value")
    ap.add_argument("--sweep", action="append", default=[], metavar="K=V1,V2", help="try several values")
    ap.add_argument("--check", action="store_true", help="exit 1 if any expectation fails")
    ap.add_argument("--no-jpeg", action="store_true")
    ap.add_argument("--overlay-out", metavar="MP4")
    ap.add_argument("-v", "--verbose", action="store_true", help="one line per frame")
    a = ap.parse_args()

    import scenes
    names = []
    for n in a.synthetic:
        names += scenes.TEST_SCENES if n == "all" else [n]
    sources = [lambda n=n: synthetic_source(n, a.fps) for n in names] + [lambda c=c: clip_source(c) for c in a.clips]
    if not sources:
        ap.error("give a clip folder or --synthetic NAME")

    base = dict(kv.split("=", 1) for kv in a.param)
    base = {k: parse_value(v) for k, v in base.items()}
    sweep_keys = [kv.split("=", 1)[0] for kv in a.sweep]
    sweep_vals = [[parse_value(v) for v in kv.split("=", 1)[1].split(",")] for kv in a.sweep]
    combos = list(itertools.product(*sweep_vals)) or [()]

    all_ok = True
    for combo in combos:
        params = {**base, **dict(zip(sweep_keys, combo))}
        if sweep_keys:
            print(f"\n== {', '.join(f'{k}={v}' for k, v in zip(sweep_keys, combo))}")
        passed = 0
        for make in sources:
            src = make()
            tl = run(src, params, jpeg=not a.no_jpeg, verbose=a.verbose,
                     overlay_out=a.overlay_out if len(sources) == 1 else None)
            ok, out = score(src, tl)
            passed += ok
            all_ok &= ok
            tta = out.get("time_to_alarm")
            print(f"{'PASS' if ok else 'FAIL'}  {src.name:18s} time_to_alarm={'-' if tta is None else tta:>5}  "
                  f"alarm_total={out['alarm_s']:5.1f}s  max_quiet_cluster={out['max_quiet_cluster']:3d}  "
                  f"{'; '.join(out['fails'])}")
        print(f"{passed}/{len(sources)} passed")
    sys.exit(1 if a.check and not all_ok else 0)


if __name__ == "__main__":
    main()
