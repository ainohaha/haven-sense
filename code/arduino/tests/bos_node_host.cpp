// Builds the gas node's fallback detector (haven_gas_node/bos_node.h) on a laptop so it can
// be tested on the same synthetic scenes as the hub. Used by test_bos_node.py.
//   g++ -O2 -std=c++17 -o bos_node_host bos_node_host.cpp
// stdin: frames as [float32 t][240*240 uint8]; stdout: one line per processed frame.
#include <cstdint>
#include <cstdio>
#include <cstdarg>
#include <vector>

struct camera_fb_t { uint8_t* buf; size_t len; int width, height; };
static uint32_t g_now = 0;
static uint32_t millis() { return g_now; }
struct SerialStub {
  void println(const char* s) { fprintf(stderr, "%s\n", s); }
  void printf(const char* f, ...) { va_list a; va_start(a, f); vfprintf(stderr, f, a); va_end(a); }
} Serial;

static std::vector<uint8_t> g_frame(240 * 240);
static camera_fb_t g_fb = {nullptr, 240 * 240, 240, 240};
static bool readFrame() {
  float t;
  if (fread(&t, 4, 1, stdin) != 1) return false;
  if (fread(g_frame.data(), 1, g_frame.size(), stdin) != g_frame.size()) return false;
  g_now = (uint32_t)(t * 1000.0f + 0.5f) + 1000;   // never 0
  return true;
}
static bool g_eof = false;
camera_fb_t* grabFrame() {
  if (!readFrame()) { g_eof = true; return nullptr; }
  g_fb.buf = g_frame.data();
  return &g_fb;
}
static void esp_camera_fb_return(camera_fb_t*) {}

#include "../haven_gas_node/bos_node.h"

int main() {
  static uint16_t ref[240 * 240];
  refSum = ref;
  static uint8_t prev[240 * 240];
  prevImg = prev;
  while (!g_eof) {
    if (!refValid && !captureReference()) { if (g_eof) break; continue; }
    camera_fb_t* fb = grabFrame();
    if (!fb) break;
    int act = bosProcess(fb->buf, g_now);
    printf("%.3f %d %d %d %d %d %.2f %d %d\n", (g_now - 1000) / 1000.0, bosAlarm ? 1 : 0, bosStat.cluster,
           bosStat.active, bosStat.solid, bosStat.masked, bosStat.flicker, bosStat.moving ? 1 : 0,
           bosStat.hit ? 1 : 0);
    if (act == BOS_RELEARN) refValid = false;
  }
  return 0;
}
