// =====================================================================
// Haven nest (air-quality unit): XIAO ESP32-S3 + Sensirion SEN6x (Adafruit breakout)
// Reads the SEN6x every 2 s and POSTs JSON to the Pi hub. Drives the room light (RGB LED) from
// the hub's reply: {"alarm": 0|1|2, "light": 0|1|2, "win": 0|1|2, ...} for this room. Colours: led_state.h
//
// Arduino IDE settings
//   Board: XIAO_ESP32S3 (arduino-esp32 core 3.x)
//   Tools > USB CDC On Boot: Enabled
// Library: "Sensirion I2C SEN66" (Library Manager, click "Install all")
// Wiring: VIN -> 3V3, GND -> GND, SDA -> D4, SCL -> D5
// Room light (RGB modules, common cathode, "-" to GND):
//   first module   R -> D6, G -> D3, B -> D1
//   second module  R -> D2, G -> D7, B -> D1 (shared with the first)
// Sketch folder: haven_aqi_unit/ with haven_aqi_unit.ino and led_state.h
// =====================================================================

#include <Arduino.h>
#include <WiFi.h>
#include <HTTPClient.h>
#include <ESPmDNS.h>
#include <Wire.h>
#include <SensirionI2cSen66.h>
#include <esp_system.h>
#include "led_state.h"

#ifdef NO_ERROR
#undef NO_ERROR
#endif
#define NO_ERROR 0

// ---------------- CONFIG: edit these ----------------
// Wi-Fi name and password live in wifi_secrets.h next to this file, which git ignores. First time:
// copy wifi_secrets.example.h to wifi_secrets.h and put in the HavenHub password (pi/setup.sh).
#if __has_include("wifi_secrets.h")
#include "wifi_secrets.h"
#else
#error "No wifi_secrets.h: copy wifi_secrets.example.h to wifi_secrets.h in this sketch folder and set the Wi-Fi password"
#endif
const char* HUB_HOST  = "haven";                             // the Pi's hostname: found as haven.local
const char* HUB_IP    = "10.42.0.1";                         // the Pi on HavenHub is always 10.42.0.1 (set "" to find it as haven.local)
const uint16_t HUB_PORT = 5000;
const char* DEVICE_ID = "aqi-kitchen";                        // unique per board
const char* ROOM_ID   = "kitchen";                           // must match a room id in haven_hub.py
const uint32_t POST_INTERVAL_MS = 2000;
// Room light. Set a pin to -1 if that leg is not wired (without blue, no window colours).
const int PIN_LED_R  = D6;
const int PIN_LED_G  = D3;
const int PIN_LED_B  = D1;    // both modules' blue
const int PIN_LED2_R = D2;    // second module; -1 if not fitted
const int PIN_LED2_G = D7;
const bool LED_COMMON_ANODE = false;
const uint32_t HUB_TIMEOUT_MS = 15000;   // no answer this long: light blinks green (no hub)
// Start-up times from the SEN6x datasheet (v1.0, Oct 2026); readings before them are sent as
// "warming", never as values. VOC and NOx are shown as soon as the rest is live (team choice),
// although Table 4 gives < 1 h (VOC) and < 6 h (NOx) until they meet their specification.
const uint32_t PM_STARTUP_MS  = 30000UL;            // Table 2: 30 s until a stable PM measurement
const uint32_t VOC_STARTUP_MS = 60UL * 60UL * 1000UL;   // Table 4: < 1 h (only for out-of-range)
const uint32_t NOX_STARTUP_MS = 6UL * 60UL * 60UL * 1000UL;  // Table 4: < 6 h (only for out-of-range)
// ----------------------------------------------------

SensirionI2cSen66 sensor;
bool sensorRunning = false;
int readFailures = 0;
uint32_t measStart = 0;      // millis() when continuous measurement last started
uint32_t lastPost = 0;
uint32_t lastWifiTry = 0;

// The room's state from the hub's last reply
int hubLevel = 0;            // 0 clear, 1 attention, 2 danger
int hubWindow = 0;           // 0 none, 1 open a window, 2 close the window
uint32_t lastHubOk = 0;      // millis() of the last good reply (0 = never)

bool hubAlive() {
  return lastHubOk != 0 && (millis() - lastHubOk) < HUB_TIMEOUT_MS;
}

// v: 0 off .. 255 full. Fully on and fully off are plain steady outputs; only an in-between value
// (the little green in orange) uses PWM. Constant PWM on every leg made the SEN6x readings fail
// (sensor restarting: "Warming up" / "Offline"), most likely switching noise reaching its I2C wires.
// A pin is only touched when its value changes.
void ledPin(int pin, uint8_t v) {
  static int16_t last[64];
  static bool init = false;
  if (!init) { for (auto& x : last) x = -1; init = true; }
  if (pin < 0 || pin >= 64 || last[pin] == v) return;
  uint8_t out = LED_COMMON_ANODE ? 255 - v : v;
  uint8_t was = (last[pin] < 0) ? 0 : (LED_COMMON_ANODE ? 255 - last[pin] : last[pin]);
  bool wasPwm = last[pin] >= 0 && was != 0 && was != 255;
  if (out != 0 && out != 255) {
    analogWrite(pin, out);
  } else {
    if (wasPwm) ledcDetach(pin);
    pinMode(pin, OUTPUT);
    digitalWrite(pin, out ? HIGH : LOW);
  }
  last[pin] = v;
}

// Without the hub the nest knows nothing about the room: level 0, green with a short dark blink
// every 2 s (the same pattern as the bird's fallback).
void updateLed() {
  bool ok = hubAlive();
  bool blinkOff = !ok && (millis() % 2000) < 100;
  int win = (PIN_LED_B >= 0) ? hubWindow : 0;   // purple would look red without the blue leg
  LedRGB c = ledColour(ok ? hubLevel : 0, win, ok, blinkOff);
  ledPin(PIN_LED_R, c.r);
  ledPin(PIN_LED_G, c.g);
  ledPin(PIN_LED_B, c.b);
  ledPin(PIN_LED2_R, c.r);
  ledPin(PIN_LED2_G, c.g);
}

// Reads "key": <int> from the hub's JSON reply; def when the key is missing.
int replyInt(const String& resp, const char* key, int def) {
  int k = resp.indexOf(key);
  if (k < 0) return def;
  int colon = resp.indexOf(':', k);
  return colon >= 0 ? resp.substring(colon + 1).toInt() : def;
}

void readReply(const String& resp) {
  int lvl = replyInt(resp, "\"alarm\"", -1);
  if (lvl < 0 || lvl > 2) return;            // not a hub reply: keep the light as it was
  // "light": the worst sensor in the room as it is (any reading at its danger level = red). The
  // room's "alarm" is capped at attention for one signal (siren rule); an older hub sends no "light".
  int light = replyInt(resp, "\"light\"", -1);
  hubLevel = (light >= 0 && light <= 2 && light > lvl) ? light : lvl;
  int w = replyInt(resp, "\"win\"", 0);       // an older hub sends no "win"
  hubWindow = (w == 1 || w == 2) ? w : 0;
  lastHubOk = millis() ? millis() : 1;
}

// Writes a float as JSON (null when invalid)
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

// One metric as JSON: "warming" (sensor still starting), null (no value), or the number
static void fmtMetric(char* out, size_t n, float v, int decimals, bool warming) {
  if (warming) snprintf(out, n, "\"warming\"");
  else fmtNum(out, n, v, decimals);
}

// VOC and NOx indices run 1-500 (datasheet Table 4); anything else has no documented meaning
static bool indexValid(float v) {
  return !isnan(v) && v >= 1.0f && v <= 500.0f;
}

// Prints a Sensirion error with its number and meaning, e.g. "[SEN6x] reset failed: error 527 (...)"
void sensorError(const char* what, int16_t err) {
  char msg[64];
  errorToString(err, msg, sizeof msg);
  Serial.printf("[SEN6x] %s: error %d (%s); SDA %s, SCL %s\n", what, (int)err, msg,
                digitalRead(D4) ? "high" : "LOW (bus stuck)", digitalRead(D5) ? "high" : "LOW");
}

// Frees an I2C bus a device is holding (SDA stuck low after a reset mid-transfer): up to 9 clock
// pulses, then the bus starts again. A board reset does not power-cycle the sensor, so it can be
// left halfway through a reply.
void i2cRecover() {
  Wire.end();
  pinMode(D4, INPUT_PULLUP);
  pinMode(D5, OUTPUT_OPEN_DRAIN);
  digitalWrite(D5, HIGH);
  delayMicroseconds(10);
  for (int i = 0; i < 9 && digitalRead(D4) == LOW; i++) {
    digitalWrite(D5, LOW);
    delayMicroseconds(10);
    digitalWrite(D5, HIGH);
    delayMicroseconds(10);
  }
  Wire.begin(D4, D5);
  sensor.begin(Wire, SEN66_I2C_ADDR_6B);
}

bool startSensor() {
  static int attempts = 0;
  if (attempts++ > 0) i2cRecover();   // every retry after the first: free the bus first
  int16_t err = sensor.deviceReset();
  if (err != NO_ERROR) {
    sensorError("reset failed (check wiring and JST GH cable)", err);
    return false;
  }
  delay(1200);
  err = sensor.startContinuousMeasurement();
  if (err != NO_ERROR) {
    sensorError("startContinuousMeasurement failed", err);
    return false;
  }
  Serial.println("[SEN6x] measuring");
  measStart = millis();
  return true;
}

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

void setup() {
  Serial.begin(115200);
  uint32_t t0 = millis();
  while (!Serial && millis() - t0 < 3000) delay(10);
  // Why the board (re)started: 1 power-on, 3 software, 4 crash, 6/7 watchdog, 9 brownout (power dip)
  int rr = (int)esp_reset_reason();
  Serial.printf("[BOOT] reset reason %d%s\n", rr, rr == ESP_RST_BROWNOUT ? " (BROWNOUT: power dipped)" : "");

  for (int p : {PIN_LED_R, PIN_LED_G, PIN_LED_B, PIN_LED2_R, PIN_LED2_G}) if (p >= 0) pinMode(p, OUTPUT);
  updateLed();

  Wire.begin(D4, D5);
  sensor.begin(Wire, SEN66_I2C_ADDR_6B);
  sensorRunning = startSensor();

  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_SSID, WIFI_PASS);
  lastWifiTry = millis();
}

void loop() {
  updateLed();
  ensureWifi();

  if (millis() - lastPost < POST_INTERVAL_MS) {
    delay(10);
    return;
  }
  lastPost = millis();

  if (!sensorRunning) sensorRunning = startSensor();

  float pm1 = NAN, pm25 = NAN, pm4 = NAN, pm10 = NAN;
  float rh = NAN, temp = NAN, voc = NAN, nox = NAN;
  uint16_t co2 = 0xFFFF;
  bool ok = false;

  if (sensorRunning) {
    int16_t err = sensor.readMeasuredValues(pm1, pm25, pm4, pm10, rh, temp, voc, nox, co2);
    ok = (err == NO_ERROR);
    if (!ok) sensorError("read failed", err);
    if (ok) {
      readFailures = 0;
      // The SEN6x answers 0xFFFF / 0x7FFF ("no value yet", e.g. right after a start); after
      // scaling these look like readings (PM 6553.5, RH 327.7, temp 163.8, VOC/NOx 3276.7)
      if (pm1 >= 6553.0f) pm1 = NAN;
      if (pm25 >= 6553.0f) pm25 = NAN;
      if (pm4 >= 6553.0f) pm4 = NAN;
      if (pm10 >= 6553.0f) pm10 = NAN;
      if (rh >= 327.0f) rh = NAN;
      if (temp >= 163.0f) temp = NAN;
      if (voc >= 3276.0f) voc = NAN;
      if (nox >= 3276.0f) nox = NAN;
    } else if (++readFailures >= 3) {
      sensorRunning = false;  // re-initialise on the next cycle
      readFailures = 0;
    }
  }
  if (!ok) {
    pm1 = pm25 = pm4 = pm10 = rh = temp = voc = nox = NAN;
    co2 = 0xFFFF;
  }

  // Start-up: PM until 30 s; anything still unknown in those 30 s (RH, T, CO2 take a few s) is
  // warming too. VOC and NOx once the rest is live, warming while outside 1-500 (VOC up to 1 h,
  // NOx up to 6 h).
  uint32_t up = millis() - measStart;
  bool live = ok && up >= PM_STARTUP_MS;
  bool starting = ok && !live;
  float co2f = (co2 == 0xFFFF) ? NAN : (float)co2;
  char sPm1[16], sPm25[16], sPm4[16], sPm10[16], sRh[16], sT[16], sVoc[16], sNox[16], sCo2[16];
  fmtMetric(sPm1, sizeof sPm1, pm1, 1, starting);
  fmtMetric(sPm25, sizeof sPm25, pm25, 1, starting);
  fmtMetric(sPm4, sizeof sPm4, pm4, 1, starting);
  fmtMetric(sPm10, sizeof sPm10, pm10, 1, starting);
  fmtMetric(sRh, sizeof sRh, rh, 1, starting && isnan(rh));
  fmtMetric(sT, sizeof sT, temp, 1, starting && isnan(temp));
  fmtMetric(sCo2, sizeof sCo2, co2f, 0, starting && isnan(co2f));
  bool vocWarm = starting || (live && !indexValid(voc) && up < VOC_STARTUP_MS);
  fmtMetric(sVoc, sizeof sVoc, indexValid(voc) ? voc : NAN, 0, vocWarm);
  bool noxWarm = starting || (live && !indexValid(nox) && up < NOX_STARTUP_MS);
  fmtMetric(sNox, sizeof sNox, indexValid(nox) ? nox : NAN, 0, noxWarm);

  char body[600];
  snprintf(body, sizeof body,
           "{\"device\":\"%s\",\"room\":\"%s\",\"kind\":\"aqi\",\"ip\":\"%s\",\"rssi\":%d,\"fw\":\"2.5.0\",\"sensor_ok\":%s,"
           "\"metrics\":{\"pm1\":%s,\"pm25\":%s,\"pm4\":%s,\"pm10\":%s,\"rh\":%s,\"temp\":%s,"
           "\"voc\":%s,\"nox\":%s,\"co2\":%s}}",
           DEVICE_ID, ROOM_ID, WiFi.localIP().toString().c_str(), (int)WiFi.RSSI(), ok ? "true" : "false",
           sPm1, sPm25, sPm4, sPm10, sRh, sT, sVoc, sNox, sCo2);

  Serial.println(body);

  if (WiFi.status() != WL_CONNECTED || !resolveHub()) return;

  HTTPClient http;
  http.setTimeout(1500);
  http.begin(hubUrl);
  http.addHeader("Content-Type", "application/json");
  int code = http.POST((uint8_t*)body, strlen(body));
  if (code == 200) readReply(http.getString());
  hubPostResult(code);
  http.end();
}
