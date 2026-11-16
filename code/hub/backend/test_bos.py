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
