// =====================================================================
// Haven gas node: XIAO ESP32-S3 Sense
//   CO   : DFRobot SEN0466 (I2C 0x74) on D4/D5
//   CH4  : DFRobot SEN0565 analog on D0
//   Amp  : MAX98357 I2S  BCLK D10, LRC D9, DIN D8
//   LED  : RGB common cathode R D6, G D3, B D1 (or single red LED on D6)
//   Cam  : onboard OV camera, grayscale MJPEG at http://<node-ip>:81/stream
//
// Gas plume detection (BOS, background-oriented schlieren)
//   The camera watches a still, textured background. A gas plume bends light, so the
//   background appears to shift by a fraction of a pixel where the plume is.
//   Hub mode (normal): the hub pulls the camera stream all the time and runs BOS on
//     it (backend/bos.py). A plume AND an unsafe CO/methane reading puts the room in
//     Danger (GET OUT), which comes back to this node in the hub's reply. The stream is grayscale, high JPEG quality, because
//     compression noise hides the tiny shifts BOS measures.
//   Fallback: if the hub stops answering for HUB_TIMEOUT_MS, the node captures its own
//     reference and runs the same detector on its own frames (green LED blinks off
//     briefly every 2 s). When the hub answers again, detection goes back to the hub.
//
// Data flow
//   Every 2 s the node POSTs readings to the hub. The hub replies with
//   {"alarm": 0|1|2} for this room (0 clear, 1 attention, 2 danger).
//   Danger needs both a plume on camera and CO or CH4 at attention or worse; either
//   alone is attention. Exception: sustained CO (exposure score, see CO_DOSE_*) is
//   danger on its own. The node applies the same rules locally. Output level =
//   max(localLevel(), hub level while reachable, manual test).
//   If the hub stops answering for 15 s, the local levels alone drive the alarm.
//
// Arduino IDE settings
//   Board: XIAO_ESP32S3 (arduino-esp32 core 3.x, needed for ESP_I2S.h)
//   Tools > PSRAM: OPI PSRAM        (required for the camera and BOS)
//   Tools > USB CDC On Boot: Enabled
// Library: DFRobot_MultiGasSensor (Library Manager)
//
// Bench endpoints (port 80):  /status   /alarm?level=0|1|2 (30 s)   /reref (fallback only)
// =====================================================================

#include <Arduino.h>
#include <algorithm>
#include <WiFi.h>
#include <HTTPClient.h>
#include <ESPmDNS.h>
#include <Wire.h>
#include <ESP_I2S.h>
#include "esp_camera.h"
#include "esp_http_server.h"
#include "img_converters.h"
#include "DFRobot_MultiGasSensor.h"

// ---------------- CONFIG: edit these ----------------
const char* WIFI_SSID = "HavenHub";                          // the Pi's own hotspot (pi/setup.sh)
const char* WIFI_PASS = "havenhub123";
const char* HUB_HOST  = "haven";                             // the Pi's hostname: found as haven.local
const char* HUB_IP    = "10.42.0.1";                         // the Pi on HavenHub is always 10.42.0.1 (set "" to find it as haven.local)
const uint16_t HUB_PORT = 5000;
const char* DEVICE_ID = "node-kids";                          // unique per board
const char* ROOM_ID   = "kids_bedroom";                       // must match a room id in haven_hub.py

// Pins
const int PIN_CH4    = D0;    // set to -1 if the methane sensor is not wired (a floating pin false-alarms)
const int PIN_SDA    = D4;
const int PIN_SCL    = D5;
const int PIN_DIN    = D8;
const int PIN_LRC    = D9;
const int PIN_BCLK   = D10;
const int PIN_AMP_SD = -1;    // set to D7 only if SD is wired AND your amp board has an SD pull-up
const int PIN_LED_R  = D6;
const int PIN_LED_G  = D3;    // set to -1 for a single red LED
const int PIN_LED_B  = D1;    // set to -1 for a single red LED
const bool LED_COMMON_ANODE = false;

// Methane front end: 1.0 for Option B (3.3 V, direct).
// For Option A (5 V + 100k/150k divider) use 250.0f / 150.0f.
const float CH4_DIVIDER = 1.0f;
const uint32_t SENSOR_WARMUP_MS = 5UL * 60UL * 1000UL;  // DFRobot: CO needs >5 min on first power-up.
                                                       // CH4 preheat not verified: confirm on the wiki.

// Local fallback thresholds. Keep these in sync with METRICS in haven_hub.py.
const float CO_ATTENTION_PPM  = 30.0f;
const float CO_DANGER_PPM     = 70.0f;
const float CH4_ATTENTION_RATIO = 1.5f;   // placeholder: calibrate from your bench test
const float CH4_DANGER_RATIO    = 2.0f;   // placeholder: calibrate from your bench test

// Sustained CO reaches GET OUT without a plume. Each reading adds (seconds since the last
// reading) / T(ppm) to an exposure score; GET OUT at 1.0 while CO is at attention or above.
// T passes through the earliest alarm times UL 2034 allows (70 ppm 60 min, 150 ppm 10 min,
// 400 ppm 4 min), log-log interpolated, held at 4 min above 400 ppm. Below 70 ppm the score
// decays with the COHb room-air half-life. Keep in sync with CO_DOSE_* in haven_hub.py.
const float CO_DOSE_PPM[] = {70.0f, 150.0f, 400.0f};
const float CO_DOSE_MIN[] = {60.0f, 10.0f, 4.0f};
const int   CO_DOSE_N     = sizeof(CO_DOSE_PPM) / sizeof(CO_DOSE_PPM[0]);
const float CO_DOSE_HALF_LIFE_MIN = 240.0f;
const float CO_DOSE_MAX_STEP_S    = 10.0f;   // a gap in readings never counts as more exposure than this

// Timing
const uint32_t POST_INTERVAL_MS = 2000;
const uint32_t HUB_TIMEOUT_MS   = 15000;
const uint32_t TEST_OVERRIDE_MS = 30000;
const uint32_t BOOT_GRACE_MS    = 20000;  // time to find the hub after boot before detecting locally
const uint32_t PLUME_HOLD_MS    = 30000;  // hub lost mid-alarm: keep alarming at least this long

// Plume detection (fallback only; the hub's copy lives in backend/bos.py)
const int   N_REF              = 16;     // frames averaged into the reference
const int   N_NOISE            = 30;     // frames used to measure per-block noise
const float K_SIGMA            = 6.0f;   // threshold = noise mean + K_SIGMA * noise std (higher = less sensitive)
const float MIN_THRESH         = 0.08f;  // floor on threshold (approx. px displacement)
const bool  WATCH_WHOLE_VIEW   = true;   // run BOS on every block of the picture, plain areas too
const float MIN_TEXTURE        = 3.0f;   // mean gradient per pixel that counts as "textured" (more sensitive);
                                         // with WATCH_WHOLE_VIEW false, blocks below this are ignored
const int   MIN_CLUSTER_BLOCKS = 4;      // touching active blocks needed for a frame to count as a hit
const float GLOBAL_FRAC        = 0.6f;   // above this fraction active = global change, not plume
const uint32_t CONFIRM_MS       = 2000;   // a plume must keep showing this long (fast movement is over sooner)
const int   CONFIRM_GAP_FRAMES = 2;      // missed frames tolerated inside that time (plumes flicker)
const int   CLEAR_FRAMES       = 15;     // consecutive clear frames to drop the alarm
const uint32_t DISTURB_MS       = 10000;  // global change this long = camera moved / lighting: re-learn
// Moving people and objects. Gas bends the background by about a pixel at most and keeps its
// brightness; something solid passing in front shifts it far more or changes its brightness.
const float MAX_SHIFT_PX       = 2.5f;   // block displacement above this = solid object, not gas
const float MAX_BRIGHT_CHANGE  = 18.0f;  // block brightness change (0-255, after global match) above this = solid object
const int   MOTION_BLOCKS      = 2;      // this many occluded blocks = something is moving in view
const uint32_t MOTION_COOLDOWN_MS = 3000;   // keep ignoring plumes this long after movement stops
const uint32_t STATIC_OCCLUSION_MS = 15000; // object that arrived and stays put this long joins the scene
const uint32_t REREF_INTERVAL_MS = 10UL * 60UL * 1000UL;  // refresh reference when quiet this long
// A plume shimmers, so its blocks change from frame to frame. Something that moved and then
// stayed put (camera bumped, object set down) gives the same high score every frame.
const float FROZEN_FLUX        = 0.4f;   // mean frame-to-frame change of active blocks (in thresholds)
const uint32_t FROZEN_MS       = 30000;  // a "plume" that has not moved this long = scene change: re-learn
const bool  LOCK_EXPOSURE      = true;
const bool  CAM_UPSIDE_DOWN    = true;   // camera is mounted upside down: rotate the image 180 degrees   // set false if the image goes too dark/bright after startup

// Stream to the hub
const uint32_t VIEW_INTERVAL_MS = 100;   // max ~10 frames/s
const int      JPEG_QUALITY     = 92;    // high: JPEG blocking noise eats into BOS sensitivity

// Sound
const int   SAMPLE_RATE = 16000;
const int   CHUNK_MS    = 50;
const float TONE_HZ     = 3000.0f;   // 150 full cycles per 50 ms chunk, so no clicks
const float AMPLITUDE   = 9000.0f;   // of 32767; raise carefully for a small speaker
// ----------------------------------------------------

DFRobot_GAS_I2C gas(&Wire, 0x74);
I2SClass i2s;
bool i2sOk = false;
bool coInit = false;
bool cameraOk = false;

// Readings (written by hubTask)
float coPpm = NAN;
bool  coOk = false;
float ch4Mv = NAN;
float ch4Baseline = 0.0f;
float ch4Ratio = NAN;
bool  ch4Ready = false;
float ch4BaseSum = 0.0f;
int   ch4BaseCount = 0;
float coDose = 0.0f;                  // CO exposure score, 1.0 = sustained-CO GET OUT
uint32_t lastDoseMs = 0;
volatile bool coSustained = false;

// Alarm state
volatile int hubLevel = 0;
volatile int gasLevel = 0;            // CO / CH4 against the local thresholds
volatile bool plumeLocal = false;     // BOS on the node (fallback only)
volatile bool localMode = false;      // true while the node detects plumes itself
volatile int testLevel = 0;
volatile uint32_t testUntil = 0;
volatile uint32_t lastHubOk = 0;
volatile int streamClients = 0;
uint32_t lastWifiTry = 0;

// ---- BOS (240x240 grayscale, 16 px blocks) ----
const int W = 240, H = 240, BS = 16;   // square frame (FRAMESIZE_240X240)
const int BX = W / BS, BY = H / BS, NB = BX * BY;
uint16_t* refSum = nullptr;           // sum of N_REF frames, in PSRAM
float refMean = 0;
bool  refValid = false;
float blockG[NB], blockThr[NB], blockScore[NB];
float blockBright[NB];   // block brightness minus the reference's (after global brightness match)
bool  blockOccl[NB];     // something solid in front of the background here
bool  blockUsable[NB], blockActive[NB];
bool  blockTextured[NB];   // enough detail to measure shifts in pixels
volatile int usableCount = 0;
volatile int statActive = 0, statCluster = 0;
volatile float statMax = 0;
volatile bool statMoving = false;
volatile bool rerefRequested = false;

// Frame handed to the stream server (raw camera frame, untouched: the hub needs it clean)
uint8_t* viewBuf = nullptr;
SemaphoreHandle_t viewMutex;
volatile uint32_t viewSeq = 0;

// Audio buffers: stereo interleaved, same sample on both channels
const int FRAMES = SAMPLE_RATE * CHUNK_MS / 1000;  // 800 frames
int16_t toneBuf[FRAMES * 2];
int16_t silenceBuf[FRAMES * 2];

httpd_handle_t ctrlServer = NULL;
httpd_handle_t streamServer = NULL;

bool hubAlive() {
  uint32_t t = lastHubOk;
  return t != 0 && (millis() - t) < HUB_TIMEOUT_MS;
}

// Everything that can raise the alarm, combined
// GET OUT (2) needs BOTH: gas seen on the camera AND CO or methane at an unsafe level.
// Either one alone = attention (1). No reading (warming up) never confirms. Same rule as the hub.
int combineLevels(int gas, bool plume) {
  if (plume && gas >= 1) return 2;
  if (plume || gas >= 1) return 1;
  return 0;
}

// The node's own verdict: the plume rule above, plus sustained CO on its own
int localLevel() {
  return coSustained ? 2 : combineLevels(gasLevel, plumeLocal);
}

int currentLevel() {
  int lvl = localLevel();
  if (hubAlive()) lvl = max(lvl, (int)hubLevel);
  if (testUntil != 0 && (int32_t)(testUntil - millis()) > 0) lvl = max(lvl, (int)testLevel);
  return lvl;
}

// =============================== LED ===============================
void ledPin(int pin, bool on) {
  if (pin < 0) return;
  digitalWrite(pin, (on ^ LED_COMMON_ANODE) ? HIGH : LOW);
}

void setLed(int level, bool blinkOff) {
  bool rgb = (PIN_LED_G >= 0);
  if (rgb) {
    ledPin(PIN_LED_R, level >= 1);                  // attention: red + green = amber
    ledPin(PIN_LED_G, level <= 1 && !blinkOff);     // clear: green
    ledPin(PIN_LED_B, false);
  } else {
    ledPin(PIN_LED_R, level >= 1);                  // single LED: on for attention or danger
  }
}

// ============================== AUDIO ==============================
void buildAudio() {
  for (int i = 0; i < FRAMES; i++) {
    int16_t v = (int16_t)(sinf(2.0f * PI * TONE_HZ * i / SAMPLE_RATE) * AMPLITUDE);
    toneBuf[2 * i] = v;
    toneBuf[2 * i + 1] = v;
  }
  memset(silenceBuf, 0, sizeof silenceBuf);
}

void ampEnable(bool on) {
  if (PIN_AMP_SD < 0) return;
  if (on) pinMode(PIN_AMP_SD, INPUT);        // release: board resistors set mono mix
  else { pinMode(PIN_AMP_SD, OUTPUT); digitalWrite(PIN_AMP_SD, LOW); }
}

// Runs forever. Writes a 50 ms chunk (tone or silence) every cycle, so the
// I2S DMA never repeats a stale buffer and the pattern timing stays exact.
void alarmTask(void*) {
  int lastLevel = -1;
  uint32_t slot = 0, tick = 0;
  int chirpSlots = 0;
  for (;;) {
    int lvl = currentLevel();
    if (lvl != lastLevel) {
      ampEnable(lvl > 0);
      slot = 0;
      if (lvl == 1) chirpSlots = 2;          // one 100 ms chirp on entering attention
      lastLevel = lvl;
    }
    // Fallback: green blinks off for 100 ms every 2 s, so you can see the node is on its own
    setLed(lvl, localMode && (tick % 40) < 2);

    bool on = false;
    if (lvl == 2) {
      // 4 beeps (100 ms on, 100 ms off), then 1.5 s pause; repeats
      uint32_t s = slot % 46;
      on = (s < 16) && ((s % 4) < 2);
    } else if (chirpSlots > 0) {
      on = true;
      chirpSlots--;
    }

    if (i2sOk) {
      i2s.write((uint8_t*)(on ? toneBuf : silenceBuf), sizeof(toneBuf));
    } else {
      vTaskDelay(pdMS_TO_TICKS(CHUNK_MS));
    }
    slot++;
    tick++;
  }
}

// ============================== CAMERA =============================
bool initCamera() {
  if (!psramFound()) {
    Serial.println("[CAM] no PSRAM: set Tools > PSRAM > OPI PSRAM. Camera and plume detection OFF.");
    return false;
  }
  refSum  = (uint16_t*)ps_malloc(W * H * sizeof(uint16_t));
  viewBuf = (uint8_t*)ps_malloc(W * H);
  if (!refSum || !viewBuf) {
    Serial.println("[CAM] could not allocate frame buffers. Camera and plume detection OFF.");
    return false;
  }
  memset(viewBuf, 0, W * H);

  camera_config_t c = {};
  c.ledc_channel = LEDC_CHANNEL_0;
  c.ledc_timer   = LEDC_TIMER_0;
  // XIAO ESP32-S3 Sense camera pins (Seeed pin multiplexing table)
  c.pin_d0 = 15; c.pin_d1 = 17; c.pin_d2 = 18; c.pin_d3 = 16;
  c.pin_d4 = 14; c.pin_d5 = 12; c.pin_d6 = 11; c.pin_d7 = 48;
  c.pin_xclk = 10; c.pin_pclk = 13; c.pin_vsync = 38; c.pin_href = 47;
  c.pin_sccb_sda = 40; c.pin_sccb_scl = 39;
  c.pin_pwdn = -1; c.pin_reset = -1;
  c.xclk_freq_hz = 20000000;
  c.pixel_format = PIXFORMAT_GRAYSCALE;    // BOS works on brightness; JPEG is made per frame at q92
  c.frame_size   = FRAMESIZE_240X240;    // 1:1, matches the dashboard's camera box
  c.jpeg_quality = 12;
  c.fb_count     = 2;
  c.fb_location  = CAMERA_FB_IN_PSRAM;
  c.grab_mode    = CAMERA_GRAB_LATEST;
  esp_err_t err = esp_camera_init(&c);
  if (err != ESP_OK) {
    Serial.printf("[CAM] init failed: 0x%x (check the camera ribbon)\n", err);
    return false;
  }

  sensor_t* s = esp_camera_sensor_get();
  if (s) {
    s->set_vflip(s, CAM_UPSIDE_DOWN ? 1 : 0);    // both flips = rotate 180 degrees
    s->set_hmirror(s, CAM_UPSIDE_DOWN ? 1 : 0);
  }

  // Let auto exposure settle, then lock it so brightness drift doesn't look like a plume
  uint32_t t0 = millis();
  while (millis() - t0 < 2500) {
    camera_fb_t* fb = esp_camera_fb_get();
    if (fb) esp_camera_fb_return(fb);
  }
  if (LOCK_EXPOSURE && s) {
    s->set_gain_ctrl(s, 0);
    s->set_exposure_ctrl(s, 0);
  }
  Serial.println("[CAM] ready (240x240 grayscale, upside-down mount)");
  return true;
}

camera_fb_t* grabFrame() {
  camera_fb_t* fb = esp_camera_fb_get();
  if (fb && (fb->width != W || fb->height != H || fb->len < (size_t)(W * H))) {
    esp_camera_fb_return(fb);
    return nullptr;
  }
  return fb;
}

// =============================== BOS ================================
// Score per block: sum|frame - ref| / sum|gradient(ref)|  ~ apparent displacement in px
void computeScores(const uint8_t* img) {
  uint32_t sum = 0;
  for (int i = 0; i < W * H; i++) sum += img[i];
  float frameMean = sum / (float)(W * H);
  float scale = (frameMean > 1.0f) ? (refMean / frameMean) : 1.0f;  // brightness match
  const float invN = 1.0f / N_REF;

  for (int by = 0; by < BY; by++) {
    for (int bx = 0; bx < BX; bx++) {
      int b = by * BX + bx;
      if (!blockUsable[b]) { blockScore[b] = 0; blockBright[b] = 0; continue; }
      float d = 0, sd = 0;
      for (int y = by * BS; y < (by + 1) * BS; y++) {
        int row = y * W;
        for (int x = bx * BS; x < (bx + 1) * BS; x++) {
          float diff = img[row + x] * scale - refSum[row + x] * invN;
          d += fabsf(diff);
          sd += diff;
        }
      }
      blockScore[b] = d / blockG[b];
      blockBright[b] = sd / (BS * BS);
    }
  }
}

// Size of the largest group of edge-touching active blocks
int largestCluster() {
  static uint8_t seen[NB];
  static int16_t stackBuf[NB];
  memset(seen, 0, sizeof(seen));
  const int dx[4] = {1, -1, 0, 0}, dy[4] = {0, 0, 1, -1};
  int best = 0;
  for (int b = 0; b < NB; b++) {
    if (!blockActive[b] || seen[b]) continue;
    int sp = 0, size = 0;
    stackBuf[sp++] = b;
    seen[b] = 1;
    while (sp) {
      int c = stackBuf[--sp];
      size++;
      int cx = c % BX, cy = c / BX;
      for (int k = 0; k < 4; k++) {
        int nx = cx + dx[k], ny = cy + dy[k];
        if (nx < 0 || ny < 0 || nx >= BX || ny >= BY) continue;
        int n = ny * BX + nx;
        if (blockActive[n] && !seen[n]) { seen[n] = 1; stackBuf[sp++] = n; }
      }
    }
    if (size > best) best = size;
  }
  return best;
}

bool captureReference() {
  Serial.println("[BOS] capturing reference: keep the scene still and clear of plumes...");
  refValid = false;
  for (int i = 0; i < 3; i++) {                 // flush stale frames
    camera_fb_t* fb = esp_camera_fb_get();
    if (fb) esp_camera_fb_return(fb);
  }

  // 1. Average reference
  memset(refSum, 0, W * H * sizeof(uint16_t));
  int got = 0, attempts = 0;
  while (got < N_REF) {
    if (++attempts > N_REF * 5) return false;
    camera_fb_t* fb = grabFrame();
    if (!fb) continue;
    for (int i = 0; i < W * H; i++) refSum[i] += fb->buf[i];
    esp_camera_fb_return(fb);
    got++;
  }
  uint64_t total = 0;
  for (int i = 0; i < W * H; i++) total += refSum[i];
  refMean = total / (float)(W * H * N_REF);

  // 2. Texture per block
  const float invN = 1.0f / N_REF;
  int usable = 0, textured = 0;
  for (int by = 0; by < BY; by++) {
    for (int bx = 0; bx < BX; bx++) {
      int b = by * BX + bx;
      float g = 0;
      for (int y = by * BS; y < (by + 1) * BS; y++) {
        int yu = max(y - 1, 0), yd = min(y + 1, H - 1);
        for (int x = bx * BS; x < (bx + 1) * BS; x++) {
          int xl = max(x - 1, 0), xr = min(x + 1, W - 1);
          float gx = fabsf((float)refSum[y * W + xr] - refSum[y * W + xl]) * invN * 0.5f;
          float gy = fabsf((float)refSum[yd * W + x] - refSum[yu * W + x]) * invN * 0.5f;
          g += gx + gy;
        }
      }
      blockTextured[b] = (g / (BS * BS)) >= MIN_TEXTURE;
      blockUsable[b] = WATCH_WHOLE_VIEW || blockTextured[b];
      blockG[b] = max(g, 1.0f * BS * BS);   // floor: plain blocks would divide by ~0
      if (blockUsable[b]) usable++;
      if (blockTextured[b]) textured++;
    }
  }
  usableCount = usable;

  // 3. Per-block noise floor
  static float nMean[NB], nSq[NB];
  for (int b = 0; b < NB; b++) { nMean[b] = 0; nSq[b] = 0; }
  got = 0; attempts = 0;
  while (got < N_NOISE) {
    if (++attempts > N_NOISE * 5) return false;
    camera_fb_t* fb = grabFrame();
    if (!fb) continue;
    computeScores(fb->buf);
    esp_camera_fb_return(fb);
    for (int b = 0; b < NB; b++) {
      nMean[b] += blockScore[b];
      nSq[b]   += blockScore[b] * blockScore[b];
    }
    got++;
  }
  for (int b = 0; b < NB; b++) {
    float m = nMean[b] / N_NOISE;
    float var = nSq[b] / N_NOISE - m * m;
    float sd = sqrtf(var > 0 ? var : 0);
    blockThr[b] = max(m + K_SIGMA * sd, MIN_THRESH);
  }

  Serial.printf("[BOS] reference ready. Watching %d / %d blocks (%d textured)\n", usable, NB, textured);
  if (textured < 30) {
    Serial.println("[BOS] WARNING: scene has little texture. BOS needs visible detail behind the plume area.");
  }
  refValid = true;
  return true;
}

// ============================ HTTP SERVER ===========================
#define PART_BOUNDARY "havenframeboundary"
static const char* STREAM_TYPE = "multipart/x-mixed-replace;boundary=" PART_BOUNDARY;
static const char* STREAM_SEP  = "\r\n--" PART_BOUNDARY "\r\n";
static const char* STREAM_PART = "Content-Type: image/jpeg\r\nContent-Length: %u\r\n\r\n";

// The hub keeps this stream open all the time (it runs BOS on it) and relays it to the
// dashboard with the plume overlay. One client at a time on this port.
static esp_err_t streamHandler(httpd_req_t* req) {
  esp_err_t res = httpd_resp_set_type(req, STREAM_TYPE);
  if (res != ESP_OK) return res;
  httpd_resp_set_hdr(req, "Access-Control-Allow-Origin", "*");
  streamClients = streamClients + 1;
  uint32_t lastSeq = viewSeq;
  char part[64];
  while (res == ESP_OK) {
    if (viewSeq == lastSeq) { vTaskDelay(pdMS_TO_TICKS(10)); continue; }
    uint8_t* jpg = nullptr;
    size_t jlen = 0;
    bool ok = false;
    if (xSemaphoreTake(viewMutex, pdMS_TO_TICKS(200)) == pdTRUE) {
      lastSeq = viewSeq;
      ok = fmt2jpg(viewBuf, W * H, W, H, PIXFORMAT_GRAYSCALE, JPEG_QUALITY, &jpg, &jlen);
      xSemaphoreGive(viewMutex);
    }
    if (!ok) { vTaskDelay(pdMS_TO_TICKS(10)); continue; }
    size_t hlen = snprintf(part, sizeof part, STREAM_PART, (unsigned)jlen);
    res = httpd_resp_send_chunk(req, STREAM_SEP, strlen(STREAM_SEP));
    if (res == ESP_OK) res = httpd_resp_send_chunk(req, part, hlen);
    if (res == ESP_OK) res = httpd_resp_send_chunk(req, (const char*)jpg, jlen);
    free(jpg);
  }
  streamClients = streamClients - 1;
  return res;
}

static esp_err_t statusHandler(httpd_req_t* req) {
  char buf[480];
  snprintf(buf, sizeof buf,
           "{\"co\":%.1f,\"co_ok\":%s,\"co_dose\":%.3f,\"co_sustained\":%s,\"ch4_mv\":%.0f,\"ch4_ratio\":%.2f,\"ch4_ready\":%s,"
           "\"hub_level\":%d,\"gas_level\":%d,\"active_level\":%d,\"stream_clients\":%d,"
           "\"camera\":%s,\"mode\":\"%s\",\"bos_usable\":%d,\"bos_active\":%d,\"bos_cluster\":%d,"
           "\"bos_max\":%.2f,\"plume_local\":%s}",
           isnan(coPpm) ? -1.0f : coPpm, coOk ? "true" : "false", (double)coDose,
           coSustained ? "true" : "false", isnan(ch4Mv) ? -1.0f : ch4Mv, isnan(ch4Ratio) ? -1.0f : ch4Ratio,
           ch4Ready ? "true" : "false", hubLevel, gasLevel, currentLevel(), streamClients,
           cameraOk ? "true" : "false", localMode ? "fallback" : "hub", usableCount, statActive,
           statCluster, (double)statMax, plumeLocal ? "true" : "false");
  httpd_resp_set_type(req, "application/json");
  httpd_resp_set_hdr(req, "Access-Control-Allow-Origin", "*");
  return httpd_resp_sendstr(req, buf);
}

// Bench test: GET /alarm?level=2 forces at least that level for 30 s
static esp_err_t alarmHandler(httpd_req_t* req) {
  char q[32], v[8];
  int lvl = -1;
  if (httpd_req_get_url_query_str(req, q, sizeof q) == ESP_OK &&
      httpd_query_key_value(q, "level", v, sizeof v) == ESP_OK) {
    lvl = atoi(v);
  }
  httpd_resp_set_hdr(req, "Access-Control-Allow-Origin", "*");
  if (lvl < 0 || lvl > 2) {
    httpd_resp_send_err(req, HTTPD_400_BAD_REQUEST, "use /alarm?level=0|1|2");
    return ESP_FAIL;
  }
  testLevel = lvl;
  testUntil = millis() + TEST_OVERRIDE_MS;
  return httpd_resp_sendstr(req, "ok");
}

// Re-learn the still scene (fallback detection; the hub has its own re-learn)
static esp_err_t rerefHandler(httpd_req_t* req) {
  rerefRequested = true;
  httpd_resp_set_hdr(req, "Access-Control-Allow-Origin", "*");
  return httpd_resp_sendstr(req, "ok");
}

void startServers() {
  httpd_config_t cfg = HTTPD_DEFAULT_CONFIG();
  cfg.server_port = 80;
  cfg.ctrl_port = 32768;
  if (httpd_start(&ctrlServer, &cfg) == ESP_OK) {
    httpd_uri_t u = {};
    u.method = HTTP_GET;
    u.uri = "/status"; u.handler = statusHandler; httpd_register_uri_handler(ctrlServer, &u);
    u.uri = "/alarm";  u.handler = alarmHandler;  httpd_register_uri_handler(ctrlServer, &u);
    u.uri = "/reref";  u.handler = rerefHandler;  httpd_register_uri_handler(ctrlServer, &u);
  }
  if (!cameraOk) return;
  cfg.server_port = 81;
  cfg.ctrl_port = 32769;
  cfg.stack_size = 8192;                  // JPEG encoding runs in this task
  if (httpd_start(&streamServer, &cfg) == ESP_OK) {
    httpd_uri_t u = {};
    u.method = HTTP_GET;
    u.uri = "/stream"; u.handler = streamHandler; httpd_register_uri_handler(streamServer, &u);
  }
}

// ============================== SENSORS =============================
bool i2cPresent(uint8_t addr) {
  Wire.beginTransmission(addr);
  return Wire.endTransmission() == 0;
}

void readCO() {
  // The library returns 0.0 on a failed read, which would look like clean air.
  // The presence check makes a disconnected sensor report as offline instead.
  coOk = i2cPresent(0x74);
  if (!coOk) { coInit = false; coPpm = NAN; return; }
  if (!coInit) {
    if (gas.begin()) {
      gas.changeAcquireMode(gas.PASSIVITY);
      delay(100);
      gas.setTempCompensation(gas.ON);
      coInit = true;
    } else {
      coOk = false; coPpm = NAN; return;
    }
  }
  coPpm = gas.readGasConcentrationPPM();
}

void readCH4() {
  if (PIN_CH4 < 0) { ch4Mv = NAN; ch4Ready = false; ch4Ratio = NAN; return; }
  uint32_t sum = 0;
  for (int i = 0; i < 16; i++) sum += analogReadMilliVolts(PIN_CH4);
  ch4Mv = (sum / 16.0f) * CH4_DIVIDER;

  if (millis() < SENSOR_WARMUP_MS) { ch4Ready = false; ch4Ratio = NAN; return; }

  // Baseline = mean of the first 5 samples after warm-up (about 10 s), fixed until reboot.
  // Power the node up in clean air.
  if (ch4BaseCount < 5) {
    ch4BaseSum += ch4Mv;
    ch4BaseCount++;
    if (ch4BaseCount == 5) {
      ch4Baseline = ch4BaseSum / 5.0f;
      Serial.printf("[CH4] baseline %.0f mV\n", ch4Baseline);
    }
    ch4Ready = false; ch4Ratio = NAN;
    return;
  }
  ch4Ready = ch4Baseline > 1.0f;
  ch4Ratio = ch4Ready ? ch4Mv / ch4Baseline : NAN;
}

// Minutes of steady exposure at this CO level before GET OUT; NAN below the first point
float coMinutesToDanger(float ppm) {
  if (isnan(ppm) || ppm < CO_DOSE_PPM[0]) return NAN;
  if (ppm >= CO_DOSE_PPM[CO_DOSE_N - 1]) return CO_DOSE_MIN[CO_DOSE_N - 1];
  for (int i = 0; i < CO_DOSE_N - 1; i++) {
    if (ppm < CO_DOSE_PPM[i + 1]) {
      float f = logf(ppm / CO_DOSE_PPM[i]) / logf(CO_DOSE_PPM[i + 1] / CO_DOSE_PPM[i]);
      return expf(logf(CO_DOSE_MIN[i]) + f * (logf(CO_DOSE_MIN[i + 1]) - logf(CO_DOSE_MIN[i])));
    }
  }
  return CO_DOSE_MIN[CO_DOSE_N - 1];
}

// Called after every CO reading
void updateCoDose() {
  uint32_t now = millis();
  float dt = lastDoseMs ? (now - lastDoseMs) / 1000.0f : 0.0f;
  lastDoseMs = now ? now : 1;
  bool valid = coOk && now >= SENSOR_WARMUP_MS && !isnan(coPpm);
  float minutes = valid ? coMinutesToDanger(coPpm) : NAN;
  if (!isnan(minutes)) coDose += min(dt, CO_DOSE_MAX_STEP_S) / (minutes * 60.0f);
  else coDose *= powf(0.5f, dt / (CO_DOSE_HALF_LIFE_MIN * 60.0f));   // below 70 ppm, warming or no reading
  bool was = coSustained;
  coSustained = valid && coDose >= 1.0f && coPpm >= CO_ATTENTION_PPM;
  if (coSustained != was)
    Serial.printf("%s sustained CO %s: %.0f ppm, exposure %.2f\n", coSustained ? ">>>" : "<<<",
                  coSustained ? "GET OUT" : "clear", coPpm, coDose);
}

int computeGasLevel() {
  int lvl = 0;
  bool coWarm = millis() >= SENSOR_WARMUP_MS;
  if (coOk && coWarm && !isnan(coPpm)) {
    if (coPpm >= CO_DANGER_PPM) lvl = 2;
    else if (coPpm >= CO_ATTENTION_PPM) lvl = max(lvl, 1);
  }
  if (ch4Ready && !isnan(ch4Ratio)) {
    if (ch4Ratio >= CH4_DANGER_RATIO) lvl = 2;
    else if (ch4Ratio >= CH4_ATTENTION_RATIO) lvl = max(lvl, 1);
  }
  return lvl;
}

// ============================== NETWORK =============================
void ensureWifi() {
  if (WiFi.status() == WL_CONNECTED) return;
  if (millis() - lastWifiTry < 15000) return;   // give a join time to finish
  lastWifiTry = millis();
  Serial.println("[WiFi] reconnecting...");
  WiFi.disconnect();
  // Show what the board can see, so a wrong name or a 5 GHz-only hotspot is obvious
  int n = WiFi.scanNetworks();
  bool seen = false;
  Serial.printf("[WiFi] looking for \"%s\". Networks this board can see (2.4 GHz only):\n", WIFI_SSID);
  for (int i = 0; i < n; i++) {
    Serial.printf("         \"%s\"  %d dBm\n", WiFi.SSID(i).c_str(), WiFi.RSSI(i));
    if (WiFi.SSID(i) == WIFI_SSID) seen = true;
  }
  if (!seen) Serial.println("[WiFi] NOT FOUND. Check the exact name, and on iPhone turn on Maximize Compatibility.");
  else Serial.println("[WiFi] found it, joining (if this repeats, check the password)");
  WiFi.scanDelete();
  WiFi.begin(WIFI_SSID, WIFI_PASS);
}

// Finds the Pi on whatever network it is on: asks for <HUB_HOST>.local (mDNS),
// or uses HUB_IP when that is filled in. Looks again after 3 failed posts.
String hubUrl;
bool mdnsStarted = false;
uint32_t lastHubLookup = 0;
int hubFails = 0;

bool resolveHub() {
  if (hubUrl.length()) return true;
  if (HUB_IP[0]) {
    hubUrl = String("http://") + HUB_IP + ":" + String(HUB_PORT) + "/api/ingest";
    return true;
  }
  if (WiFi.status() != WL_CONNECTED) return false;
  if (lastHubLookup && millis() - lastHubLookup < 5000) return false;
  lastHubLookup = millis();
  if (!mdnsStarted) mdnsStarted = MDNS.begin(DEVICE_ID);
  IPAddress ip = MDNS.queryHost(HUB_HOST, 2000);
  if (ip == IPAddress(0, 0, 0, 0)) {
    Serial.printf("[HUB] looking for %s.local... (is the Pi on \"%s\"?)\n", HUB_HOST, WIFI_SSID);
    return false;
  }
  hubUrl = "http://" + ip.toString() + ":" + String(HUB_PORT) + "/api/ingest";
  Serial.printf("[HUB] found %s.local at %s\n", HUB_HOST, ip.toString().c_str());
  return true;
}

void hubPostResult(int code) {
  if (code == 200) { hubFails = 0; return; }
  Serial.printf("[HUB] POST failed: %d\n", code);
  if (++hubFails >= 3) { hubFails = 0; hubUrl = ""; }   // the Pi may have a new address
}

static void fmtNum(char* out, size_t n, float v, int decimals) {
  if (isnan(v) || isinf(v)) snprintf(out, n, "null");
  else snprintf(out, n, "%.*f", decimals, v);
}

void postToHub() {
  char sCo[16], sMv[16], sRatio[16];
  bool coWarm = millis() >= SENSOR_WARMUP_MS;
  if (coOk && !coWarm) snprintf(sCo, sizeof sCo, "\"warming\"");
  else fmtNum(sCo, sizeof sCo, coOk ? coPpm : NAN, 1);
  fmtNum(sMv, sizeof sMv, ch4Mv, 0);
  if (PIN_CH4 < 0) snprintf(sRatio, sizeof sRatio, "null");          // not fitted: hub shows "offline"
  else if (!ch4Ready) snprintf(sRatio, sizeof sRatio, "\"warming\"");
  else fmtNum(sRatio, sizeof sRatio, ch4Ratio, 2);

  String ip = WiFi.localIP().toString();
  char stream[48];
  if (cameraOk) snprintf(stream, sizeof stream, "\"http://%s:81/stream\"", ip.c_str());
  else snprintf(stream, sizeof stream, "null");
  char body[700];
  snprintf(body, sizeof body,
           "{\"device\":\"%s\",\"room\":\"%s\",\"kind\":\"gas\",\"ip\":\"%s\","
           "\"stream\":%s,\"streaming\":%d,\"local_level\":%d,\"mode\":\"%s\",\"bos_usable\":%d,"
           "\"metrics\":{\"co\":%s,\"ch4_mv\":%s,\"ch4_ratio\":%s}}",
           DEVICE_ID, ROOM_ID, ip.c_str(), stream, streamClients,
           localLevel(), localMode ? "fallback" : "hub", usableCount,
           sCo, sMv, sRatio);
  Serial.println(body);

  if (WiFi.status() != WL_CONNECTED || !resolveHub()) return;

  HTTPClient http;
  http.setConnectTimeout(1000);
  http.setTimeout(1500);
  http.begin(hubUrl);
  http.addHeader("Content-Type", "application/json");
  int code = http.POST((uint8_t*)body, strlen(body));
  if (code == 200) {
    String resp = http.getString();
    int k = resp.indexOf("\"alarm\"");
    if (k >= 0) {
      int colon = resp.indexOf(':', k);
      if (colon >= 0) {
        int lvl = resp.substring(colon + 1).toInt();
        if (lvl >= 0 && lvl <= 2) {
          hubLevel = lvl;
          lastHubOk = millis() ? millis() : 1;
        }
      }
    }
  }
  hubPostResult(code);
  http.end();
}

// Sensors + hub link on their own task, so a slow or missing hub never stalls the camera
void hubTask(void*) {
  for (;;) {
    uint32_t t0 = millis();
    ensureWifi();
    readCO();
    updateCoDose();
    readCH4();
    gasLevel = computeGasLevel();
    postToHub();
    int32_t wait = (int32_t)POST_INTERVAL_MS - (int32_t)(millis() - t0);
    vTaskDelay(pdMS_TO_TICKS(wait > 50 ? wait : 50));
  }
}

// =============================== MAIN ===============================
void setup() {
  Serial.begin(115200);
  uint32_t t0 = millis();
  while (!Serial && millis() - t0 < 3000) delay(10);
  esp_reset_reason_t rr = esp_reset_reason();
  Serial.printf("\n=== BOOT %s === reset reason %d%s\n", DEVICE_ID, (int)rr,
                rr == ESP_RST_BROWNOUT ? " (BROWNOUT: supply voltage dipped)" :
                rr == ESP_RST_PANIC    ? " (CRASH)" : "");

  // LED
  for (int p : {PIN_LED_R, PIN_LED_G, PIN_LED_B}) if (p >= 0) pinMode(p, OUTPUT);
  setLed(0, false);
  ampEnable(false);

  // Camera first, then Wire (camera has its own SCCB bus on GPIO39/40)
  viewMutex = xSemaphoreCreateMutex();
  cameraOk = initCamera();
  Wire.begin(PIN_SDA, PIN_SCL);

  // Audio
  buildAudio();
  i2s.setPins(PIN_BCLK, PIN_LRC, PIN_DIN);
  i2sOk = i2s.begin(I2S_MODE_STD, SAMPLE_RATE, I2S_DATA_BIT_WIDTH_16BIT, I2S_SLOT_MODE_STEREO);
  Serial.printf("[I2S] %s\n", i2sOk ? "ready" : "init failed");
  xTaskCreatePinnedToCore(alarmTask, "alarm", 4096, NULL, 2, NULL, 0);

  // Wi-Fi
  WiFi.mode(WIFI_STA);
  WiFi.setSleep(false);   // smoother video; costs battery
  WiFi.begin(WIFI_SSID, WIFI_PASS);
  WiFi.setTxPower(WIFI_POWER_8_5dBm);   // camera + amp + full Wi-Fi power can brown out the XIAO;
                                        // raise to WIFI_POWER_15dBm if the Pi is far away
  lastWifiTry = millis();
  uint32_t w0 = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - w0 < 10000) delay(200);
  if (WiFi.status() == WL_CONNECTED) {
    Serial.printf("[WiFi] %s  stream: http://%s:81/stream\n",
                  WiFi.localIP().toString().c_str(), WiFi.localIP().toString().c_str());
  }
  startServers();
  xTaskCreatePinnedToCore(hubTask, "hub", 8192, NULL, 1, NULL, 0);
}

// Camera loop: feeds the stream to the hub, and runs BOS itself while the hub is away
void loop() {
  if (!cameraOk) { delay(100); return; }

  static int hitStreak = 0, clearStreak = 0, disturbStreak = 0;   // hitStreak = missed frames in a row
  static uint32_t hitSince = 0, disturbSince = 0, occlSince = 0, motionUntil = 0;
  static bool prevOccl[NB];
  static bool havePrevOccl = false;
  static uint32_t lastHitMs = 0, lastRefMs = 0, lastViewMs = 0, lastPrintMs = 0, holdUntil = 0;
  uint32_t now = millis();

  // ---- Who detects plumes: hub or this node ----
  bool wantLocal = !hubAlive() && now > BOOT_GRACE_MS;
  if (wantLocal && !localMode) {
    Serial.println("[BOS] hub unreachable: detecting plumes on the node");
    localMode = true;
    // If the hub was alarming when it went away, don't let the new reference (which may
    // contain the plume) silence the alert straight away.
    bool wasDanger = (hubLevel == 2);
    holdUntil = wasDanger ? now + PLUME_HOLD_MS : 0;
    plumeLocal = wasDanger;
    hitStreak = clearStreak = disturbStreak = 0;
    hitSince = disturbSince = occlSince = 0; havePrevOccl = false;
    captureReference();
    lastRefMs = lastHitMs = millis();
  } else if (!wantLocal && localMode) {
    Serial.println("[BOS] hub back: the hub detects plumes again");
    localMode = false;
    refValid = false;
    plumeLocal = false;
  }

  if (localMode && (rerefRequested || (!refValid && millis() - lastRefMs > 5000))) {
    rerefRequested = false;
    captureReference();
    lastRefMs = millis();
    hitStreak = clearStreak = disturbStreak = 0;
    hitSince = disturbSince = occlSince = 0; havePrevOccl = false;
  }
  rerefRequested = false;

  camera_fb_t* fb = grabFrame();
  if (!fb) return;
  now = millis();

  static float prevScore[NB];
  static bool havePrev = false;
  static uint32_t frozenSince = 0;
  int active = 0, cluster = 0;
  float maxRatio = 0;
  bool disturbed = false;
  if (localMode && refValid) {
    computeScores(fb->buf);

    // Something solid moving in view? (see MAX_SHIFT_PX / MAX_BRIGHT_CHANGE)
    static float tmp[NB];
    int nu = 0;
    for (int b = 0; b < NB; b++) if (blockUsable[b]) tmp[nu++] = blockBright[b];
    float med = 0;
    if (nu) { std::nth_element(tmp, tmp + nu / 2, tmp + nu); med = tmp[nu / 2]; }
    int nOcc = 0, nSame = 0, nPrev = 0;
    for (int b = 0; b < NB; b++) {
      blockOccl[b] = blockUsable[b] &&
                     ((blockTextured[b] && blockScore[b] > MAX_SHIFT_PX) ||   // shift is only measurable on texture
                      fabsf(blockBright[b] - med) > MAX_BRIGHT_CHANGE);
      if (blockOccl[b]) nOcc++;
      if (havePrevOccl && prevOccl[b]) { nPrev++; if (blockOccl[b]) nSame++; }
    }
    if (nOcc >= MOTION_BLOCKS) motionUntil = now + MOTION_COOLDOWN_MS;
    bool moving = motionUntil != 0 && (int32_t)(motionUntil - now) > 0;
    // an object that arrived and then stayed put becomes part of the scene
    if (nOcc >= MOTION_BLOCKS && havePrevOccl && nSame >= 0.8f * max(nOcc, nPrev)) {
      if (!occlSince) occlSince = now ? now : 1;
    } else occlSince = 0;
    memcpy(prevOccl, blockOccl, sizeof(prevOccl));
    havePrevOccl = true;
    statMoving = moving;

    for (int b = 0; b < NB; b++) {
      blockActive[b] = false;
      if (!blockUsable[b] || blockOccl[b]) continue;
      float r = blockScore[b] / blockThr[b];
      if (r > 1.0f) { active++; blockActive[b] = true; }
      if (r > maxRatio) maxRatio = r;
    }
    cluster = largestCluster();
    float frac = usableCount ? (active + nOcc) / (float)usableCount : 0;
    disturbed = frac > GLOBAL_FRAC;
    bool hit = !disturbed && !moving && cluster >= MIN_CLUSTER_BLOCKS;

    // Is the change still moving? (see FROZEN_FLUX)
    float flux = 0;
    int nFlux = 0;
    if (hit && havePrev) {
      for (int b = 0; b < NB; b++)
        if (blockActive[b]) { flux += fabsf(blockScore[b] - prevScore[b]) / blockThr[b]; nFlux++; }
    }
    memcpy(prevScore, blockScore, sizeof(prevScore));
    havePrev = true;
    if (nFlux && flux / nFlux < FROZEN_FLUX) { if (!frozenSince) frozenSince = now ? now : 1; }
    else frozenSince = 0;

    if (hit) {
      if (!hitSince) hitSince = now ? now : 1;
      hitStreak = 0; clearStreak = 0; lastHitMs = now;
    } else {
      clearStreak++;
      if (++hitStreak > CONFIRM_GAP_FRAMES) hitSince = 0;
    }
    if (disturbed) { if (!disturbSince) disturbSince = now ? now : 1; }
    else disturbSince = 0;

    if (!plumeLocal && hitSince && now - hitSince >= CONFIRM_MS) {
      plumeLocal = true;
      Serial.printf(">>> PLUME DETECTED on the node (cluster %d blocks, %d active)\n", cluster, active);
    }
    bool held = holdUntil != 0 && (int32_t)(now - holdUntil) < 0;
    if (plumeLocal && clearStreak >= CLEAR_FRAMES && !held && !moving) {
      plumeLocal = false;
      Serial.println("<<< plume clear");
    }
  }

  // Hand the untouched frame to the stream (the hub runs BOS on it)
  if (streamClients > 0 && now - lastViewMs >= VIEW_INTERVAL_MS &&
      xSemaphoreTake(viewMutex, 0) == pdTRUE) {
    memcpy(viewBuf, fb->buf, W * H);
    viewSeq = viewSeq + 1;
    xSemaphoreGive(viewMutex);
    lastViewMs = now;
  }
  esp_camera_fb_return(fb);
  statActive = active;
  statCluster = cluster;
  statMax = maxRatio;

  // Re-reference on a change that never moves, on sustained global change, or
  // periodically when quiet (fallback only)
  bool heldNow = holdUntil != 0 && (int32_t)(now - holdUntil) < 0;
  if (localMode && frozenSince && now - frozenSince > FROZEN_MS && !heldNow) {
    Serial.println("[BOS] change has not moved for 30 s, so it is not gas (camera or object moved). Re-learning the scene.");
    if (plumeLocal) Serial.println("<<< plume clear (scene change)");
    plumeLocal = false;
    captureReference();
    lastRefMs = millis();
    hitStreak = clearStreak = disturbStreak = 0;
    hitSince = disturbSince = occlSince = 0; havePrevOccl = false;
    frozenSince = 0;
    havePrev = false;
  } else if (localMode && occlSince && now - occlSince > STATIC_OCCLUSION_MS) {
    Serial.println("[BOS] something was put in view and stayed. Re-learning the scene.");
    captureReference();   // keeps any alarm already raised
    lastRefMs = millis();
    hitStreak = clearStreak = disturbStreak = 0;
    hitSince = disturbSince = occlSince = 0; havePrevOccl = false;
    havePrev = false;
  } else if (localMode && !plumeLocal && disturbSince && now - disturbSince > DISTURB_MS) {
    Serial.println("[BOS] scene changed (camera moved or lighting). Re-capturing reference.");
    captureReference();
    lastRefMs = millis();
    hitStreak = clearStreak = disturbStreak = 0;
    hitSince = disturbSince = occlSince = 0; havePrevOccl = false;
  } else if (localMode && !plumeLocal && now - lastHitMs > REREF_INTERVAL_MS && now - lastRefMs > REREF_INTERVAL_MS) {
    captureReference();
    lastRefMs = millis();
  }

  if (now - lastPrintMs > (localMode ? 500UL : 5000UL)) {
    lastPrintMs = now;
    if (localMode) {
      Serial.printf("[fallback] usable %d  active %d  cluster %d  maxRatio %.2f  %s%s%s\n",
                    (int)usableCount, active, cluster, maxRatio,
                    plumeLocal ? "PLUME" : "ok", disturbed ? "  (global change)" : "",
                    statMoving ? "  (movement in view, not gas)" : "");
    } else {
      Serial.printf("[hub] wifi %s  hub %s  stream clients %d  level %d\n",
                    WiFi.status() == WL_CONNECTED ? WiFi.localIP().toString().c_str() : "down",
                    hubAlive() ? "ok" : "searching", (int)streamClients, currentLevel());
    }
  }
}
