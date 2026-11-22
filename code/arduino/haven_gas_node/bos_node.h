// =====================================================================
// bos_node.h: the gas node's own plume detector, used only while the hub is away.
//
// A lighter version of the hub's backend/bos.py (which has optical flow, a flow-corrected
// background match and 8 px blocks). The same ideas:
//   - Score per block: sum|frame - ref| / sum|gradient(ref)| ~ apparent shift in px, after taking
//     out the block's own brightness and contrast change (shadows, lamps, thin haze).
//   - Solid objects (a hand, a person, a spray can) are found per block and masked WHERE
//     THEY ARE, grown by one block and held for OCCL_DECAY_MS; the rest of the view stays
//     watched. Detailed blocks: background match (normalised cross-correlation) below
//     NCC_MIN, or a shift too big for gas. Plain blocks: a big brightness change. Only an
//     occluder over BIG_OCCLUDER_FRAC of the view pauses detection.
//   - A plume is a cluster of over-threshold blocks that also SHIMMERS: the picture there
//     keeps changing from frame to frame, more than that block's own noise.
//   - Alarm when hits fill CONFIRM_FRAC of the last CONFIRM_WINDOW_MS and stay in one place (a
//     plume stays near its source; a moving shadow travels); clear after CLEAR_MS
//     without a hit (time when the plume's area is hidden doesn't count).
//   - Objects that stay put, or changes that never shimmer, join the reference for their
//     blocks only, which then re-measure their noise.
//
// Needs, from the sketch: grabFrame(), esp_camera_fb_return(), millis(), Serial, and
// refSum (W*H uint16_t) and prevImg (W*H bytes) allocated in PSRAM. Plain C++ otherwise, so it also builds on a
// laptop for testing (see bos_node_host.cpp).
// =====================================================================
#pragma once
#include <math.h>
#include <string.h>
#include <algorithm>

// ---- tunables (the hub's equivalents are in bos.py DEFAULTS) ----
const int   N_REF               = 16;     // frames averaged into the reference
const int   N_NOISE             = 30;     // frames used to measure per-block noise
const float K_SIGMA             = 5.0f;   // threshold = noise mean + K_SIGMA * noise std (higher = less sensitive)
const float MIN_THRESH          = 0.08f;  // floor on the shift threshold (approx. px)
const float K_SIGMA_FLICKER     = 3.0f;   // flicker threshold = noise mean + this * std (a cluster averages
                                         // many blocks, so it needs less margin than single blocks)
const float MIN_FLICKER_THRESH  = 0.03f;  // floor on the flicker threshold
const bool  WATCH_WHOLE_VIEW    = true;   // watch every block, plain areas too
const float MIN_TEXTURE         = 3.0f;   // mean gradient per pixel that counts as detailed
const int   MIN_CLUSTER_BLOCKS  = 3;      // touching active 16 px blocks for a hit
const float CLUSTER_FLICKER_MIN = 1.0f;   // cluster's mean flicker / its threshold must reach this
const uint32_t FLICKER_LAG_MS   = 100;    // shimmer = change against a frame at least this old (any frame rate)
const float GLOBAL_FRAC         = 0.6f;   // above this fraction active = global change, not a plume
const uint32_t CONFIRM_WINDOW_MS = 2000;
const float CONFIRM_FRAC        = 0.6f;   // share of frames with a hit in the window
const uint32_t CLEAR_MS         = 1500;   // no hit this long = plume clear
const float PLUME_DRIFT_BLOCKS   = 3.0f;   // a plume stays near its source: hits whose centre wanders further
                                          // than this within the window (a moving shadow) don't confirm
const uint32_t DISTURB_MS       = 10000;  // global change this long = camera moved: re-learn all
// Solid objects
const float REF_STD_MIN         = 4.0f;   // block contrast needed for the match test
const float NCC_MIN             = 0.4f;   // looser than the hub's 0.6: the node can't undo the shift first
const float MAX_SHIFT_PX        = 6.0f;   // block shift above this = solid object, not gas
const float MAX_BRIGHT_CHANGE   = 30.0f;  // plain block brightness change (after global match) = solid
const int   OCCL_DILATE_BLOCKS  = 1;      // grow solid areas by this many blocks
const uint32_t OCCL_DECAY_MS    = 700;    // keep a block masked this long after it was last solid
const float BIG_OCCLUDER_FRAC   = 0.6f;   // solid over this fraction of the view = pause detection (a hand
                                          // held up close covers ~50 % and must not pause it)
const uint32_t MOTION_COOLDOWN_MS = 1500;
// Upkeep
const uint32_t STATIC_OCCLUSION_MS = 15000;  // object that stays put this long joins the reference
const uint32_t FROZEN_MS        = 30000;  // change that never shimmers this long joins the reference
const uint32_t REREF_INTERVAL_MS = 10UL * 60UL * 1000UL;  // full refresh when quiet this long

// ---- frame geometry ----
const int W = 240, H = 240, BS = 16;     // square frame (FRAMESIZE_240X240)
const int BX = W / BS, BY = H / BS, NB = BX * BY;

camera_fb_t* grabFrame();                 // in the sketch

uint16_t* refSum = nullptr;              // sum of N_REF frames, allocated by the sketch (PSRAM)
uint8_t*  prevImg = nullptr;             // previous frame, allocated by the sketch (PSRAM)
float prevScale = 1.0f;
bool  havePrevImg = false;
uint32_t prevImgMs = 0;
float refMean = 0;
bool  refValid = false;
float blockG[NB], blockThr[NB], blockFlickThr[NB], blockScore[NB], blockFlick[NB];
float blockBright[NB], blockNcc[NB], refMeanB[NB], refVarB[NB], blockStd[NB];
bool  blockUsable[NB], blockTextured[NB], blockStrong[NB];
bool  blockSolid[NB], blockMasked[NB], blockActive[NB], plumeBlocks[NB];
uint32_t maskedUntil[NB], solidSince[NB], frozenSince[NB];
bool  rlMask[NB];                        // re-measuring noise after joining the reference
uint16_t rlN[NB], rlFN[NB];
float rlS[NB], rlS2[NB], rlF[NB], rlF2[NB];
int   usableCount = 0, texturedCount = 0;
bool  bosAlarm = false;
uint32_t bosLastHitMs = 0, bosMotionUntil = 0, bosDisturbSince = 0, bosLastRefMs = 0;
const int HIST = 64;                      // sliding confirmation window (>= 2 s at 30 fps)
uint32_t histT[HIST];
bool  histHit[HIST];
float histCx[HIST], histCy[HIST];       // centre of the hit cluster, in blocks
int   histHead = 0, histLen = 0;

struct BosStat {
  int active, cluster, solid, masked;
  float maxRatio, flicker;
  bool disturbed, moving, hit, hidden;
};
BosStat bosStat = {};

enum BosAction { BOS_OK = 0, BOS_RELEARN = 1 };

static inline float refPx(int i) { return refSum[i] * (1.0f / N_REF); }
static inline bool msBefore(uint32_t now, uint32_t until) { return (int32_t)(until - now) > 0; }
static inline uint32_t stampMs(uint32_t now) { return now ? now : 1; }   // 0 means "not set"

// Reference statistics for one block: detail (gradient), mean and contrast
void blockRefStats(int b) {
  int bx = b % BX, by = b / BX;
  float g = 0, s = 0, s2 = 0;
  for (int y = by * BS; y < (by + 1) * BS; y++) {
    int yu = std::max(y - 1, 0), yd = std::min(y + 1, H - 1);
    for (int x = bx * BS; x < (bx + 1) * BS; x++) {
      int xl = std::max(x - 1, 0), xr = std::min(x + 1, W - 1);
      g += fabsf(refPx(y * W + xr) - refPx(y * W + xl)) * 0.5f
         + fabsf(refPx(yd * W + x) - refPx(yu * W + x)) * 0.5f;
      float v = refPx(y * W + x);
      s += v;
      s2 += v * v;
    }
  }
  const float n = BS * BS;
  blockTextured[b] = (g / n) >= MIN_TEXTURE;
  blockUsable[b] = WATCH_WHOLE_VIEW || blockTextured[b];
  blockG[b] = std::max(g, 1.0f * n);       // floor: plain blocks would divide by ~0
  refMeanB[b] = s / n;
  refVarB[b] = std::max(s2 / n - refMeanB[b] * refMeanB[b], 0.0f);
  blockStrong[b] = sqrtf(refVarB[b]) >= REF_STD_MIN;
}

void countBlocks() {
  usableCount = texturedCount = 0;
  for (int b = 0; b < NB; b++) { usableCount += blockUsable[b]; texturedCount += blockTextured[b]; }
}

// Per block: shift score, brightness change and background match against the reference
// Brightness match: the median of the per-block brightness ratios, so a bright patch of mist
// or a dark coat doesn't shift the whole frame (a global mean would).
// Blocks a solid object covered in the last frame are left out: a hand covering half the view
// would otherwise decide the median and make the whole background look changed.
float brightnessScale(const uint8_t* img) {
  static float ratio[NB];
  int open = 0;
  for (int b = 0; b < NB; b++) open += blockUsable[b] && !blockMasked[b];
  bool skipMasked = open >= NB / 5;           // enough clear background left to judge by
  int k = 0;
  for (int b = 0; b < NB; b++) {
    if (!blockUsable[b] || refMeanB[b] < 2.0f || (skipMasked && blockMasked[b])) continue;
    int bx = b % BX, by = b / BX;
    uint32_t s = 0;
    for (int y = by * BS; y < (by + 1) * BS; y++)
      for (int x = bx * BS; x < (bx + 1) * BS; x++) s += img[y * W + x];
    float m = s / (float)(BS * BS);
    if (m > 1.0f) ratio[k++] = refMeanB[b] / m;
  }
  if (!k) return 1.0f;
  std::nth_element(ratio, ratio + k / 2, ratio + k);
  return ratio[k / 2];
}

void computeScores(const uint8_t* img, uint32_t now) {
  float scale = brightnessScale(img);
  const float n = BS * BS;
  for (int b = 0; b < NB; b++) {
    if (!blockUsable[b]) { blockScore[b] = 0; blockBright[b] = 0; blockNcc[b] = 1; blockFlick[b] = 0; continue; }
    int bx = b % BX, by = b / BX;
    // pass 1: brightness, contrast, match with the reference, change since the last frame
    float sd = 0, sc = 0, sc2 = 0, scr = 0, df = 0;
    for (int y = by * BS; y < (by + 1) * BS; y++) {
      int row = y * W;
      for (int x = bx * BS; x < (bx + 1) * BS; x++) {
        float v = img[row + x] * scale, r = refPx(row + x);
        if (havePrevImg) df += fabsf(v - prevImg[row + x] * prevScale);
        sd += v - r;
        sc += v;
        sc2 += v * v;
        scr += v * r;
      }
    }
    float mc = sc / n, vc = std::max(sc2 / n - mc * mc, 0.0f), cov = scr / n - mc * refMeanB[b];
    blockNcc[b] = cov / sqrtf(std::max(vc * refVarB[b], 1e-6f));
    blockStd[b] = sqrtf(vc);
    blockBright[b] = sd / n;
    blockFlick[b] = df / blockG[b];          // shimmer: how much the picture changed since the last frame
    // pass 2: shift score on the block's texture alone. Its own brightness and contrast change
    // (a shadow, a lamp, thin haze) is taken out first, so only a real shift of the pattern counts.
    float g = sqrtf(refVarB[b]) / std::max(sqrtf(vc), 1.0f);
    g = std::min(std::max(g, 0.5f), 2.0f);
    float d = 0;
    for (int y = by * BS; y < (by + 1) * BS; y++) {
      int row = y * W;
      for (int x = bx * BS; x < (bx + 1) * BS; x++)
        d += fabsf((img[row + x] * scale - mc) * g - (refPx(row + x) - refMeanB[b]));
    }
    blockScore[b] = d / blockG[b];
  }
  if (prevImg && (!havePrevImg || now - prevImgMs >= FLICKER_LAG_MS)) {
    memcpy(prevImg, img, W * H);
    prevScale = scale;
    prevImgMs = now;
    havePrevImg = true;
  }
}

void bosClearState(uint32_t now) {
  for (int b = 0; b < NB; b++) {
    maskedUntil[b] = now;
    solidSince[b] = frozenSince[b] = 0;
    rlMask[b] = false;
    plumeBlocks[b] = false;
  }
  histHead = histLen = 0;
  bosMotionUntil = now;
  bosDisturbSince = 0;
  bosLastHitMs = bosLastRefMs = now;
}

bool captureReference() {
  Serial.println("[BOS] capturing reference: keep the scene still and clear of plumes...");
  refValid = false;
  havePrevImg = false;
  memset(blockMasked, 0, sizeof(blockMasked));   // last run's mask doesn't apply to a new reference
  for (int i = 0; i < 3; i++) {                 // flush stale frames
    camera_fb_t* fb = grabFrame();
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

  // 2. Detail and contrast per block
  for (int b = 0; b < NB; b++) blockRefStats(b);
  countBlocks();

  // 3. Per-block noise: shift score and its frame-to-frame flicker
  static float nMean[NB], nSq[NB], fMean[NB], fSq[NB];
  for (int b = 0; b < NB; b++) nMean[b] = nSq[b] = fMean[b] = fSq[b] = 0;
  got = 0; attempts = 0;
  while (got < N_NOISE) {
    if (++attempts > N_NOISE * 5) return false;
    camera_fb_t* fb = grabFrame();
    if (!fb) continue;
    computeScores(fb->buf, millis());
    esp_camera_fb_return(fb);
    for (int b = 0; b < NB; b++) {
      nMean[b] += blockScore[b];
      nSq[b]   += blockScore[b] * blockScore[b];
      if (got) {
        fMean[b] += blockFlick[b];
        fSq[b] += blockFlick[b] * blockFlick[b];
      }
    }
    got++;
  }
  for (int b = 0; b < NB; b++) {
    float m = nMean[b] / N_NOISE, var = nSq[b] / N_NOISE - m * m;
    blockThr[b] = std::max(m + K_SIGMA * sqrtf(var > 0 ? var : 0), MIN_THRESH);
    float fm = fMean[b] / (N_NOISE - 1), fvar = fSq[b] / (N_NOISE - 1) - fm * fm;
    blockFlickThr[b] = std::max(fm + K_SIGMA_FLICKER * sqrtf(fvar > 0 ? fvar : 0), MIN_FLICKER_THRESH);
  }
  bosClearState(millis());
  Serial.printf("[BOS] reference ready. Watching %d / %d blocks (%d detailed)\n", usableCount, NB, texturedCount);
  if (texturedCount < 30) {
    Serial.println("[BOS] WARNING: scene has little detail. BOS needs a textured background behind the gas.");
  }
  refValid = true;
  return true;
}

// Copy the current picture into the reference for these blocks only; they re-measure noise
void absorbBlocks(const bool* blk, const uint8_t* img, uint32_t now, const char* why) {
  float scale = brightnessScale(img);
  int n = 0;
  for (int b = 0; b < NB; b++) {
    if (!blk[b]) continue;
    int bx = b % BX, by = b / BX;
    for (int y = by * BS; y < (by + 1) * BS; y++)
      for (int x = bx * BS; x < (bx + 1) * BS; x++)
        refSum[y * W + x] = (uint16_t)std::min(255.0f, img[y * W + x] * scale) * N_REF;
    blockRefStats(b);
    rlMask[b] = true;
    rlN[b] = rlFN[b] = 0;
    rlS[b] = rlS2[b] = rlF[b] = rlF2[b] = 0;
    solidSince[b] = frozenSince[b] = 0;
    n++;
  }
  countBlocks();
  Serial.printf("[BOS] %s: %d blocks joined the reference\n", why, n);
}

static void growBlocks(const bool* in, bool* out, int r) {
  for (int b = 0; b < NB; b++) out[b] = false;
  for (int b = 0; b < NB; b++) {
    if (!in[b]) continue;
    int bx = b % BX, by = b / BX;
    for (int dy = -r; dy <= r; dy++)
      for (int dx = -r; dx <= r; dx++) {
        int nx = bx + dx, ny = by + dy;
        if (nx >= 0 && ny >= 0 && nx < BX && ny < BY) out[ny * BX + nx] = true;
      }
  }
}

// One frame of fallback detection. Updates bosAlarm and bosStat.
// Returns BOS_RELEARN when the whole reference should be captured again.
int bosProcess(const uint8_t* img, uint32_t now) {
  computeScores(img, now);

  // frame-to-frame flicker, in units of each block's own flicker noise
  static float flick[NB];
  for (int b = 0; b < NB; b++) {
    float raw = blockFlick[b];
    flick[b] = raw / blockFlickThr[b];
    if (rlMask[b]) {                     // re-measuring this block's noise
      rlN[b]++;
      rlS[b] += blockScore[b];
      rlS2[b] += blockScore[b] * blockScore[b];
      rlFN[b]++; rlF[b] += raw; rlF2[b] += raw * raw;
      if (rlN[b] >= N_NOISE && rlFN[b] >= 2) {
        float m = rlS[b] / rlN[b], v = rlS2[b] / rlN[b] - m * m;
        float fm = rlF[b] / rlFN[b], fv = rlF2[b] / rlFN[b] - fm * fm;
        blockThr[b] = std::max(m + K_SIGMA * sqrtf(v > 0 ? v : 0), MIN_THRESH);
        blockFlickThr[b] = std::max(fm + K_SIGMA_FLICKER * sqrtf(fv > 0 ? fv : 0), MIN_FLICKER_THRESH);
        rlMask[b] = false;
      }
    }
  }

  // ---- solid objects, handled where they are ----
  static float tmp[NB];
  int nu = 0;
  for (int b = 0; b < NB; b++) if (blockUsable[b]) tmp[nu++] = blockBright[b];
  float med = 0;
  if (nu) { std::nth_element(tmp, tmp + nu / 2, tmp + nu); med = tmp[nu / 2]; }
  int nSolid = 0;
  for (int b = 0; b < NB; b++) {
    // plain block: solid if its brightness jumps or texture appears on it (a hand over a bare wall)
    blockSolid[b] = blockUsable[b] &&
                    (blockStrong[b] ? (blockNcc[b] < NCC_MIN || blockScore[b] > MAX_SHIFT_PX)
                                    : (fabsf(blockBright[b] - med) > MAX_BRIGHT_CHANGE ||
                                       blockStd[b] > std::max(2.0f * sqrtf(refVarB[b]), REF_STD_MIN)));
    if (blockSolid[b]) {
      nSolid++;
      if (!solidSince[b]) solidSince[b] = stampMs(now);
    } else solidSince[b] = 0;
  }
  if (usableCount && nSolid > BIG_OCCLUDER_FRAC * usableCount) bosMotionUntil = now + MOTION_COOLDOWN_MS;
  bool moving = msBefore(now, bosMotionUntil);
  static bool grown[NB];
  growBlocks(blockSolid, grown, OCCL_DILATE_BLOCKS);
  int nMasked = 0;
  for (int b = 0; b < NB; b++) {
    if (grown[b]) maskedUntil[b] = now + OCCL_DECAY_MS;
    blockMasked[b] = blockUsable[b] && (msBefore(now, maskedUntil[b]) || rlMask[b]);
    nMasked += blockMasked[b];
  }

  // ---- plume candidates: clusters that also shimmer ----
  int nActive = 0;
  float maxRatio = 0;
  for (int b = 0; b < NB; b++) {
    blockActive[b] = false;
    // a shift can only be measured where the background has detail; plain blocks are only
    // watched for solid objects
    if (!blockUsable[b] || blockMasked[b] || !blockStrong[b]) continue;
    float r = blockScore[b] / blockThr[b];
    if (r > 1.0f) { blockActive[b] = true; nActive++; }
    if (r > maxRatio) maxRatio = r;
  }
  static uint8_t label[NB];
  static int16_t stackBuf[NB];
  memset(label, 0, sizeof(label));
  const int dxs[4] = {1, -1, 0, 0}, dys[4] = {0, 0, 1, -1};
  int bestLabel = 0, bestArea = 0, largestArea = 0, nextLabel = 0;
  float bestFlick = 0, largestFlick = 0;
  for (int b = 0; b < NB && nextLabel < 250; b++) {
    if (!blockActive[b] || label[b]) continue;
    int lab = ++nextLabel, sp = 0, area = 0;
    float fsum = 0;
    stackBuf[sp++] = b;
    label[b] = lab;
    while (sp) {
      int c = stackBuf[--sp];
      area++;
      fsum += flick[c];
      int cx = c % BX, cy = c / BX;
      for (int k = 0; k < 4; k++) {
        int nx = cx + dxs[k], ny = cy + dys[k];
        if (nx < 0 || ny < 0 || nx >= BX || ny >= BY) continue;
        int nb = ny * BX + nx;
        if (blockActive[nb] && !label[nb]) { label[nb] = lab; stackBuf[sp++] = nb; }
      }
    }
    float f = fsum / area;
    if (area > largestArea) { largestArea = area; largestFlick = f; }
    if (area >= MIN_CLUSTER_BLOCKS && f >= CLUSTER_FLICKER_MIN && area > bestArea) {
      bestArea = area; bestFlick = f; bestLabel = lab;
    }
  }
  bool disturbed = usableCount && (nActive + nSolid) > GLOBAL_FRAC * usableCount;
  bool hit = bestLabel && !disturbed && !moving;

  // ---- confirm / clear ----
  bool hidden = false;
  if (hit) {
    bosLastHitMs = now;
    for (int b = 0; b < NB; b++) plumeBlocks[b] = (label[b] == bestLabel);
  } else if (bosAlarm) {
    // something solid is in front of the plume's area: can't tell, so it doesn't count as clear
    int np = 0, nh = 0;
    for (int b = 0; b < NB; b++) if (plumeBlocks[b]) { np++; nh += blockSolid[b]; }
    hidden = moving || (np && nh * 2 >= np);
    if (hidden) bosLastHitMs = now;
  }
  float cx = 0, cy = 0;
  if (hit) {
    int np = 0;
    for (int b = 0; b < NB; b++) if (plumeBlocks[b]) { cx += b % BX; cy += b / BX; np++; }
    cx /= np; cy /= np;
  }
  histT[histHead] = now;
  histHit[histHead] = hit;
  histCx[histHead] = cx;
  histCy[histHead] = cy;
  histHead = (histHead + 1) % HIST;
  if (histLen < HIST) histLen++;
  int inWin = 0, hits = 0;
  uint32_t oldest = now;
  float minX = 1e9f, maxX = -1e9f, minY = 1e9f, maxY = -1e9f;
  for (int i = 0; i < histLen; i++) {
    int k = (histHead - 1 - i + HIST) % HIST;
    if (now - histT[k] > CONFIRM_WINDOW_MS) break;
    inWin++;
    oldest = histT[k];
    if (!histHit[k]) continue;
    hits++;
    minX = std::min(minX, histCx[k]); maxX = std::max(maxX, histCx[k]);
    minY = std::min(minY, histCy[k]); maxY = std::max(maxY, histCy[k]);
  }
  bool stays = hits && (maxX - minX) <= PLUME_DRIFT_BLOCKS && (maxY - minY) <= PLUME_DRIFT_BLOCKS;
  if (!bosAlarm && hit && stays && (now - oldest) >= CONFIRM_WINDOW_MS * 9 / 10 && hits >= CONFIRM_FRAC * inWin) {
    bosAlarm = true;
    Serial.printf(">>> PLUME DETECTED on the node (cluster %d blocks)\n", bestArea);
  }
  if (bosAlarm && now - bosLastHitMs >= CLEAR_MS) {
    bosAlarm = false;
    Serial.println("<<< plume clear");
  }

  // ---- steady changes that never shimmer ----
  static bool steady[NB];
  for (int b = 0; b < NB; b++) {
    steady[b] = blockActive[b] && flick[b] < CLUSTER_FLICKER_MIN;
    if (!steady[b]) frozenSince[b] = 0;
    else if (!frozenSince[b]) frozenSince[b] = stampMs(now);
  }

  if (disturbed) { if (!bosDisturbSince) bosDisturbSince = stampMs(now); }
  else bosDisturbSince = 0;

  bosStat.active = nActive;
  bosStat.cluster = bestLabel ? bestArea : largestArea;
  bosStat.flicker = bestLabel ? bestFlick : largestFlick;
  bosStat.solid = nSolid;
  bosStat.masked = nMasked;
  bosStat.maxRatio = maxRatio;
  bosStat.disturbed = disturbed;
  bosStat.moving = moving;
  bosStat.hit = hit;
  bosStat.hidden = hidden;

  // ---- upkeep ----
  if (!bosAlarm && bosDisturbSince && now - bosDisturbSince > DISTURB_MS) {
    Serial.println("[BOS] most of the view changed (camera moved?). Re-learning the scene.");
    return BOS_RELEARN;
  }
  static bool sel[NB];
  bool any = false;
  for (int b = 0; b < NB; b++) {
    sel[b] = blockSolid[b] && solidSince[b] && now - solidSince[b] > STATIC_OCCLUSION_MS;
    any |= sel[b];
  }
  if (any) {
    static bool g2[NB];
    growBlocks(sel, g2, OCCL_DILATE_BLOCKS);   // its soft edges were hidden too
    for (int b = 0; b < NB; b++) g2[b] = g2[b] && blockUsable[b] && !(hit && plumeBlocks[b]);
    absorbBlocks(g2, img, now, "something was put in view and stayed");
    return BOS_OK;
  }
  for (int b = 0; b < NB; b++) {
    sel[b] = steady[b] && frozenSince[b] && now - frozenSince[b] > FROZEN_MS && !(hit && plumeBlocks[b]);
    any |= sel[b];
  }
  if (any) {
    absorbBlocks(sel, img, now, "a change that does not shimmer (not gas)");
    return BOS_OK;
  }
  if (!bosAlarm && now - bosLastHitMs > REREF_INTERVAL_MS && now - bosLastRefMs > REREF_INTERVAL_MS)
    return BOS_RELEARN;
  return BOS_OK;
}
