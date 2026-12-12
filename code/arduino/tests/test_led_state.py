"""The nest's room-light colour rule (haven_aqi_unit/led_state.h), built for this computer.

  pytest test_led_state.py     (needs g++)
"""
import os
import subprocess
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.join(HERE, "led_state_host.cpp")

RED, GREEN, BLUE, PURPLE, OFF = (255, 0, 0), (0, 255, 0), (0, 0, 255), (255, 0, 255), (0, 0, 0)


def is_orange(c):
    """Full red, a little green (green at full power next to red reads yellow-green), no blue."""
    r, g, b = c
    return r == 255 and 0 < g <= 80 and b == 0


def table():
    with tempfile.TemporaryDirectory() as d:
        exe = os.path.join(d, "led_state_host")
        subprocess.run(["g++", "-std=c++17", "-o", exe, SRC], check=True)
        out = subprocess.run([exe], check=True, capture_output=True, text=True).stdout
    rows = {}
    for line in out.splitlines():
        left, right = line.split(" -> ")
        rows[tuple(map(int, left.split()))] = tuple(map(int, right.split()))
    return rows


T = table()


def colour(level, win=0, hub=1, blink=0):
    return T[(level, win, hub, blink)]


def test_alarms_always_win_over_window_advice():
    for win in (0, 1, 2):
        for hub in (0, 1):
            assert colour(2, win, hub) == RED
            assert is_orange(colour(1, win, hub))


def test_window_colours_when_clear():
    assert colour(0, win=0) == GREEN
    assert colour(0, win=1) == BLUE
    assert colour(0, win=2) == PURPLE


def test_no_window_colour_without_the_hub():
    assert colour(0, win=1, hub=0) == GREEN
    assert colour(0, win=2, hub=0) == GREEN


def test_fallback_blink_unchanged():
    assert colour(0, win=0, hub=0, blink=1) == OFF       # green blinks off
    assert colour(1, win=0, hub=0, blink=1) == RED       # orange flicks to red, as before
    assert colour(2, win=0, hub=0, blink=1) == RED
