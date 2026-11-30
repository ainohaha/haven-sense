// Haven gas node: which colour the RGB LED shows. Kept in its own file so it can be tested on a
// laptop (tests/test_led_state.py builds tests/led_state_host.cpp).
//
//   danger (2)                         red
//   attention (1)                      amber (red + green)
//   clear, hub says open a window      blue
//   clear, hub says close the window   purple (red + blue)
//   clear, anything else               green
//
// Alarms always win: a window colour is only shown while the room is clear AND the hub is
// reachable (the advice comes from the hub; without it the node does not know). blinkOff is the
// fallback-mode blink: the green part goes dark for a moment so you can see the node is on its own.
#pragma once

struct LedRGB {
  bool r, g, b;
};

// win: the hub's window advice for this room: 0 none, 1 open a window, 2 close the window.
// hubOk: the hub answered recently and the node is not in fallback mode.
inline LedRGB ledColour(int level, int win, bool hubOk, bool blinkOff) {
  if (level >= 2) return {true, false, false};
  if (level == 1) return {true, !blinkOff, false};
  if (hubOk && win == 1) return {false, false, true};
  if (hubOk && win == 2) return {true, false, true};
  return {false, !blinkOff, false};
}
