"""Airflow direction (airflow.py via bos.py) on synthetic scenes: right direction for moving warm
air, and nothing reported for people, shadows, lights or a bumped camera."""
import collections

import pytest

import bos
import scenes


def run(name):
    det = bos.BOSDetector()
    seen = collections.Counter()
    for t, f in scenes.Scene(name, fps=10).frames():
        a = det.process(f, now=t)["airflow"]
        if a.get("active"):
            seen[a["words"]] += 1
    return seen


@pytest.mark.parametrize("name", ["draft_right", "warm_rising"])
def test_direction(name):
    seen = run(name)
    want = scenes.SCENES[name]["air"]
    assert seen and seen.most_common(1)[0][0] == want, seen
    assert seen[want] / sum(seen.values()) > 0.9, seen


def test_draft_already_blowing_while_learning():
    """A vent that was on when the hub started: the scene is learned with the draft in it."""
    sc = scenes.Scene("warm_rising", fps=10)
    det = bos.BOSDetector()
    seen = collections.Counter()
    for i in range(300):
        a = det.process(sc.frame(i / 10 + 8.0), now=i / 10)["airflow"]
        if a.get("active"):
            seen[a["words"]] += 1
    assert seen and set(seen) == {"rising"}, seen


@pytest.mark.parametrize("name", ["still", "walker", "hand_wave", "shadow_drift", "lights", "bump"])
def test_quiet(name):
    assert not run(name)
