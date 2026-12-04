// Haven nest (air-quality unit): which colour the room light (RGB LED) shows. Kept in its own file
// so it can be tested on a laptop (tests/test_led_state.py builds tests/led_state_host.cpp).
//
//   danger (2)                         red
//   attention (1)                      orange (full red + a little green, PWM)
//   clear, hub says open a window      blue
//   clear, hub says close the window   purple (red + blue)
//   clear, anything else               green
//
// Each leg is driven with PWM (0-255). Orange needs only a little green: on common RGB LEDs green
// looks far brighter than red, so red + green at full power reads as yellow-green.
//
// The level and the window advice both come from the hub (the room's state: the bird's gas
// sensors and camera, the nest's air readings). Alarms always win: a window colour is only shown
// while the room is clear AND the hub is reachable. Without the hub the nest is passed level 0 and
// blinkOff pulses: the green goes dark for a moment so you can see it has lost the hub.
#pragma once
#include <stdint.h>

// Green share of orange, 0-255. Lower = redder. Tune by eye for your LED (e.g. 20-60).
const uint8_t LED_ORANGE_GREEN = 40;

struct LedRGB {
  uint8_t r, g, b;   // 0 = off, 255 = full
};

// win: the hub's window advice for this room: 0 none, 1 open a window, 2 close the window.
// hubOk: the hub answered recently.
inline LedRGB ledColour(int level, int win, bool hubOk, bool blinkOff) {
  if (level >= 2) return {255, 0, 0};
  if (level == 1) return {255, (uint8_t)(blinkOff ? 0 : LED_ORANGE_GREEN), 0};
  if (hubOk && win == 1) return {0, 0, 255};
  if (hubOk && win == 2) return {255, 0, 255};
  return {0, (uint8_t)(blinkOff ? 0 : 255), 0};
}
