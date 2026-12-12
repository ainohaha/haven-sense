"""BOS acceptance tests on the synthetic scenes (scenes.py).

  pip install pytest
  pytest test_bos.py            # all scenes, about a minute
  pytest test_bos.py -k hand    # some of them

Each scene states what the detector must do (alarm within N s of the gas, never alarm,
clear within N s); bos_replay.score() checks it. Frames go through JPEG q92 like the node's.
"""
import pytest

import bos_replay
import scenes


@pytest.mark.parametrize("name", scenes.TEST_SCENES)
def test_scene(name):
    src = bos_replay.synthetic_source(name, fps=10.0)
    ok, out = bos_replay.score(src, bos_replay.run(src, {}))
    assert ok, f"{name}: {'; '.join(out['fails'])} ({out})"


@pytest.mark.parametrize("name", ["hand_jet", "plume", "walker"])
def test_scene_at_15fps(name):
    """The node streams at 15 fps; the detector must not depend on 10 fps."""
    src = bos_replay.synthetic_source(name, fps=15.0)
    ok, out = bos_replay.score(src, bos_replay.run(src, {}))
    assert ok, f"{name} @15fps: {'; '.join(out['fails'])} ({out})"


def _overlay_run(name, fps=10.0):
    """Max number of overlay pixels the arrows changed in any frame of a scene."""
    import cv2
    import numpy as np
    from bos import BOSDetector
    src = bos_replay.synthetic_source(name, fps=fps)
    det = BOSDetector({})
    plain = BOSDetector({"quiver": False})
    most = 0
    for t, img in src.frames():
        det.process(img, now=t)
        plain.process(img, now=t)
        a, b = det.overlay(img), plain.overlay(img)
        # the legend is drawn only together with arrows; count coloured arrow pixels outside it
        diff = np.abs(a.astype(int) - b.astype(int)).sum(axis=2) > 60
        diff[:40, -110:] = False
        most = max(most, int(diff.sum()))
    return most


def test_quiver_arrows_on_a_plume():
    assert _overlay_run("plume") > 200


def test_quiver_arrows_on_rising_warm_air():
    """A flame's hot air is drawn like a BOS displacement field, even when not called gas."""
    assert _overlay_run("warm_rising") > 200


@pytest.mark.parametrize("name", ["still", "walker", "lights", "hand_wave", "shadow_drift", "bump"])
def test_quiver_never_drawn_without_gas(name):
    assert _overlay_run(name) == 0
