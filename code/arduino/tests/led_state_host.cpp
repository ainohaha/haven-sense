// Builds the gas node's LED colour rule (haven_gas_node/led_state.h) on a laptop.
//   g++ -std=c++17 -o led_state_host led_state_host.cpp
// stdout: one line per case, "level win hubOk blinkOff -> r g b". Used by test_led_state.py.
#include <cstdio>
#include "../haven_gas_node/led_state.h"

int main() {
  for (int level = 0; level <= 2; level++)
    for (int win = 0; win <= 2; win++)
      for (int hub = 0; hub <= 1; hub++)
        for (int blink = 0; blink <= 1; blink++) {
          LedRGB c = ledColour(level, win, hub, blink);
          std::printf("%d %d %d %d -> %d %d %d\n", level, win, hub, blink, c.r, c.g, c.b);
        }
  return 0;
}
