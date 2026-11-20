"""Run the gas node's fallback detector (bos_node.h, built for this computer) on the hub's
synthetic scenes and score it the same way as the hub detector.

  pytest test_bos_node.py           (needs g++; uses code/hub/backend for scenes and scoring)
  python test_bos_node.py hand_jet  (one scene, with a per-frame trace)
"""
import os
import struct
import subprocess
import sys

import cv2
import pytest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "..", "hub", "backend"))
import bos_replay  # noqa: E402
import scenes      # noqa: E402

BIN = os.path.join(HERE, "bos_node_host")
SRC = [os.path.join(HERE, "bos_node_host.cpp"), os.path.join(HERE, "..", "haven_gas_node", "bos_node.h")]

# The node is a fallback with 16 px blocks and no flow correction: same scenes, same rules.
NODE_SCENES = scenes.TEST_SCENES


def build():
    if not os.path.exists(BIN) or os.path.getmtime(BIN) < max(os.path.getmtime(s) for s in SRC):
        subprocess.run(["g++", "-O2", "-std=c++17", "-o", BIN, SRC[0]], check=True)


def run_scene(name, fps=10.0, seed=1):
    build()
    sc = scenes.Scene(name, seed=seed, fps=fps)
    data = bytearray()
    for t, img in sc.frames():
        img = cv2.imdecode(cv2.imencode(".jpg", img, [cv2.IMWRITE_JPEG_QUALITY, 92])[1], cv2.IMREAD_GRAYSCALE)
        data += struct.pack("<f", t) + img.tobytes()
    out = subprocess.run([BIN], input=bytes(data), capture_output=True, check=True)
    timeline = []
    for line in out.stdout.decode().splitlines():
        t, alarm, cluster, active, solid, masked, flick, moving, hit = line.split()
        timeline.append((float(t), alarm == "1", {"phase": "run", "cluster": int(cluster), "active": int(active),
                                                  "solid": int(solid), "masked": int(masked), "flicker": float(flick),
                                                  "moving": moving == "1", "hit": hit == "1"}))
    src = bos_replay.Source(name, sc.frames, sc.gas, sc.expect)
    return src, timeline, out.stderr.decode()


@pytest.mark.parametrize("name", NODE_SCENES)
def test_node_scene(name):
    src, tl, log = run_scene(name)
    ok, res = bos_replay.score(src, tl)
    assert ok, f"{name}: {'; '.join(res['fails'])}"


if __name__ == "__main__":
    names = sys.argv[1:] or NODE_SCENES
    for n in names:
        src, tl, log = run_scene(n)
        ok, res = bos_replay.score(src, tl)
        print(f"{'PASS' if ok else 'FAIL'}  {n:18s} time_to_alarm={res.get('time_to_alarm')}  {'; '.join(res['fails'])}")
        if len(names) == 1:
            print(log)
            for t, a, st in tl:
                print(f"{t:6.1f} alarm={int(a)} {st}")
