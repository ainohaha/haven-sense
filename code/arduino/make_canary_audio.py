#!/usr/bin/env python3
"""Turn a real canary recording into the gas node's alarm sounds.

Source: Atlantic canary (Serinus canaria) song, Tero Linjama, XC347441,
www.xeno-canto.org/347441, licensed CC BY-NC-SA 4.0 (see audio_src/ATTRIBUTION.md).
The sounds this script makes are derived from it and carry the same licence.

  pip install numpy scipy soundfile matplotlib

  1. Listen and pick:
       python make_canary_audio.py preview
     writes audio_src/preview/: spectrogram.png (phrases numbered) and phrase_NN.wav files,
     and prints a table of phrases with their start and end times.

  2. Build the node's sounds from the passages you chose (seconds in the recording):
       python make_canary_audio.py build --attention 3.2-5.1 --getout 12.0-17.5
     Without --attention/--getout it picks them automatically (and prints what it chose):
       attention = the clearest phrase of 1.5-2.5 s, getout = the densest 5 s of song.
     Writes:
       haven_gas_node/canary_audio.h   the samples, compiled into the sketch (flash)
       audio_src/built/attention.wav   exactly what the node plays for Attention
       audio_src/built/getout.wav      the GET OUT loop (getout_x3.wav: three loops, to
                                       hear the seam)

Processing: band-pass ~1-7.5 kHz (wind and handling noise go, the song stays), a gentle
noise gate between phrases, short fades, 16 kHz 16-bit mono. Attention is normalised to
-1 dBFS. GET OUT is compressed and soft-limited so it is as loud as the speaker allows,
and its end is cross-faded into its start so it loops without a click.
"""
import argparse
import os
import sys

import numpy as np
import soundfile as sf
from scipy import signal

HERE = os.path.dirname(os.path.abspath(__file__))
SRC_DEFAULT = os.path.join(HERE, "audio_src", "XC347441.mp3")
HEADER = os.path.join(HERE, "haven_gas_node", "canary_audio.h")
BUILT = os.path.join(HERE, "audio_src", "built")
PREVIEW = os.path.join(HERE, "audio_src", "preview")
OUT_RATE = 16000
BAND = (1000.0, 7500.0)


def load(path):
    x, sr = sf.read(path, dtype="float32", always_2d=True)
    return x.mean(axis=1), sr


def bandpass(x, sr, lo=BAND[0], hi=BAND[1]):
    sos = signal.butter(4, [lo, min(hi, sr / 2 * 0.95)], btype="band", fs=sr, output="sos")
    return signal.sosfiltfilt(sos, x).astype(np.float32)


def envelope_db(x, sr, win_s=0.02):
    n = max(1, int(win_s * sr))
    frames = len(x) // n
    rms = np.sqrt(np.mean(x[: frames * n].reshape(frames, n) ** 2, axis=1) + 1e-12)
    return 20 * np.log10(rms), n


def find_phrases(x, sr, min_len=0.35, merge_gap=0.25, above_floor_db=12):
    """Song phrases = stretches where the band-passed level is well above the noise floor."""
    env, hop = envelope_db(bandpass(x, sr), sr)
    floor = np.percentile(env, 20)
    on = env > floor + above_floor_db
    phrases, start = [], None
    for i, v in enumerate(np.append(on, False)):
        if v and start is None:
            start = i
        elif not v and start is not None:
            phrases.append([start * hop / sr, i * hop / sr])
            start = None
    merged = []
    for p in phrases:
        if merged and p[0] - merged[-1][1] < merge_gap:
            merged[-1][1] = p[1]
        else:
            merged.append(p)
    out = []
    for a, b in merged:
        if b - a < min_len:
            continue
        seg = env[int(a * sr / hop): int(b * sr / hop)]
        out.append(dict(start=round(a, 2), end=round(b, 2), dur=round(b - a, 2),
                        peak_db=round(float(seg.max()), 1), snr_db=round(float(np.median(seg) - floor), 1)))
    return out, floor


def peak_freq(x, sr):
    f, p = signal.welch(bandpass(x, sr), fs=sr, nperseg=2048)
    return float(f[np.argmax(p)])


def gate(x, sr, floor_db, open_db=8, depth_db=-18, win_s=0.01):
    """Lower the level between phrases (by depth_db) without chopping the song."""
    env, hop = envelope_db(x, sr, win_s)
    g = np.where(env > floor_db + open_db, 0.0, depth_db)
    g = signal.medfilt(g, 5)
    g = np.convolve(g, np.ones(5) / 5, mode="same")          # smooth the gain changes
    centres = (np.arange(len(g)) + 0.5) * hop          # one gain value per frame, at its centre
    gain = 10 ** (np.interp(np.arange(len(x)), centres, g) / 20)   # smooth per sample: no clicks
    return (x * gain).astype(np.float32)


def fade(x, sr, ms=15):
    n = int(sr * ms / 1000)
    r = np.linspace(0, 1, n, dtype=np.float32)
    x = x.copy()
    x[:n] *= r
    x[-n:] *= r[::-1]
    return x


def to_rate(x, sr, rate=OUT_RATE):
    from math import gcd
    g = gcd(int(sr), rate)
    return signal.resample_poly(x, rate // g, int(sr) // g).astype(np.float32)


def normalise_peak(x, dbfs=-1.0):
    return x * (10 ** (dbfs / 20) / (np.abs(x).max() + 1e-9))


def make_loud(x, target_rms_dbfs=-11.0):
    """Compress and soft-limit: as loud as possible without hard clipping."""
    x = x * (10 ** (target_rms_dbfs / 20) / (np.sqrt(np.mean(x ** 2)) + 1e-9))
    y = np.tanh(1.6 * x) / np.tanh(1.6)            # soft limiter
    return normalise_peak(y, -0.5)


def loop_crossfade(x, sr, ms=120):
    """Overlap the clip's end onto its start so playing it on repeat has no seam."""
    n = int(sr * ms / 1000)
    r = np.linspace(0, 1, n, dtype=np.float32)
    head, body, tail = x[:n], x[n:-n], x[-n:]
    return np.concatenate([tail * (1 - r) + head * r, body]).astype(np.float32)


def pick_auto(x, sr, phrases):
    total = len(x) / sr
    whole = [p for p in phrases if p["start"] > 0.2 and p["end"] < total - 0.2] or phrases  # not cut off
    good = [p for p in whole if 1.2 <= p["dur"] <= 2.8] or whole
    att = max(good, key=lambda p: p["snr_db"])
    a0 = max(0.0, att["start"] - 0.05)
    a1 = min(len(x) / sr, a0 + min(2.5, att["dur"] + 0.1))
    env, hop = envelope_db(bandpass(x, sr), sr)
    win = int(5.0 * sr / hop)
    lin = 10 ** (env / 10)
    dens = np.convolve(lin, np.ones(win), mode="valid")
    g0 = int(np.argmax(dens)) * hop / sr
    return (round(a0, 2), round(a1, 2)), (round(g0, 2), round(g0 + 5.0, 2))


def parse_span(s):
    a, b = s.split("-")
    a, b = float(a), float(b)
    if b <= a:
        raise argparse.ArgumentTypeError("end must be after start")
    return a, b


def cut(x, sr, span):
    a, b = span
    return x[int(a * sr): int(b * sr)]


def write_header(clips, path, src_note):
    lines = [
        "// Generated by make_canary_audio.py. Do not edit: run the script again.",
        f"// Source: {src_note}",
        "// Atlantic canary (Serinus canaria) song by Tero Linjama, XC347441, www.xeno-canto.org/347441",
        "// Licence CC BY-NC-SA 4.0 (attribution, non-commercial, share-alike); these sounds are derived from it.",
        "#pragma once",
        "#include <stdint.h>",
        "",
        f"const uint32_t CANARY_RATE = {OUT_RATE};",
    ]
    for name, (data, span) in clips.items():
        pcm = np.clip(np.round(data * 32767), -32768, 32767).astype(np.int16)
        lines.append("")
        lines.append(f"// {name}: {len(pcm) / OUT_RATE:.2f} s, from {span[0]:.2f}-{span[1]:.2f} s of the recording")
        lines.append(f"const uint32_t CANARY_{name}_LEN = {len(pcm)};")
        lines.append(f"const int16_t CANARY_{name}[{len(pcm)}] = {{")
        for i in range(0, len(pcm), 16):
            lines.append("  " + ",".join(str(v) for v in pcm[i: i + 16]) + ",")
        lines.append("};")
    with open(path, "w") as f:
        f.write("\n".join(lines) + "\n")


def cmd_preview(a):
    x, sr = load(a.src)
    phrases, floor = find_phrases(x, sr)
    os.makedirs(PREVIEW, exist_ok=True)
    print(f"{a.src}: {len(x) / sr:.1f} s at {sr} Hz, noise floor {floor:.1f} dB, {len(phrases)} phrases\n")
    print(" #   start    end   dur  peak dB  above floor  main freq")
    for i, p in enumerate(phrases, 1):
        seg = cut(x, sr, (p["start"], p["end"]))
        fpk = peak_freq(seg, sr)
        sf.write(os.path.join(PREVIEW, f"phrase_{i:02d}_{p['start']:.2f}-{p['end']:.2f}.wav"),
                 fade(bandpass(seg, sr), sr), sr)
        print(f"{i:2d}  {p['start']:6.2f} {p['end']:6.2f} {p['dur']:5.2f}  {p['peak_db']:7.1f}  {p['snr_db']:11.1f}  {fpk:7.0f} Hz")
    att, go = pick_auto(x, sr, phrases)
    print(f"\nAutomatic choice: --attention {att[0]}-{att[1]} --getout {go[0]}-{go[1]}")
    try:
        import matplotlib
        matplotlib.use("Agg")
        import matplotlib.pyplot as plt
        f, t, S = signal.spectrogram(x, fs=sr, nperseg=1024, noverlap=768)
        fig, ax = plt.subplots(figsize=(max(12, len(x) / sr * 0.6), 4.5), dpi=110)
        ax.pcolormesh(t, f / 1000, 10 * np.log10(S + 1e-12), shading="auto", cmap="magma",
                      vmin=np.percentile(10 * np.log10(S + 1e-12), 50))
        for i, p in enumerate(phrases, 1):
            ax.axvspan(p["start"], p["end"], color="cyan", alpha=0.12)
            ax.text((p["start"] + p["end"]) / 2, 11.3, str(i), color="cyan", ha="center", fontsize=9)
        for (s0, s1), c, lbl in ((att, "lime", "attention"), (go, "red", "getout")):
            ax.axvspan(s0, s1, ymin=0, ymax=0.04, color=c)
            ax.text(s0, 0.3, lbl, color=c, fontsize=8)
        ax.set_ylim(0, 12)
        ax.set_xlabel("seconds")
        ax.set_ylabel("kHz")
        ax.set_title("XC347441 canary song: numbered phrases; bottom bars = automatic choice")
        fig.tight_layout()
        fig.savefig(os.path.join(PREVIEW, "spectrogram.png"))
        print(f"Spectrogram and phrase WAVs in {PREVIEW}")
    except ImportError:
        print("(install matplotlib for the spectrogram picture)")


def cmd_build(a):
    x, sr = load(a.src)
    phrases, floor = find_phrases(x, sr)
    auto_att, auto_go = pick_auto(x, sr, phrases)
    att_span = a.attention or auto_att
    go_span = a.getout or auto_go
    print(f"attention {att_span[0]}-{att_span[1]} s{'' if a.attention else ' (automatic)'}, "
          f"getout {go_span[0]}-{go_span[1]} s{'' if a.getout else ' (automatic)'}")

    clean = gate(bandpass(x, sr), sr, floor)
    att = fade(to_rate(cut(clean, sr, att_span), sr), OUT_RATE)
    att = normalise_peak(att, -1.0)
    go = to_rate(cut(clean, sr, go_span), sr)
    go = make_loud(loop_crossfade(go, OUT_RATE))

    os.makedirs(BUILT, exist_ok=True)
    sf.write(os.path.join(BUILT, "attention.wav"), att, OUT_RATE, subtype="PCM_16")
    sf.write(os.path.join(BUILT, "getout.wav"), go, OUT_RATE, subtype="PCM_16")
    sf.write(os.path.join(BUILT, "getout_x3.wav"), np.tile(go, 3), OUT_RATE, subtype="PCM_16")
    write_header({"ATTENTION": (att, att_span), "GETOUT": (go, go_span)}, HEADER, os.path.basename(a.src))
    kb = (len(att) + len(go)) * 2 / 1024
    rms = lambda v: 20 * np.log10(np.sqrt(np.mean(v ** 2)) + 1e-9)
    print(f"attention {len(att) / OUT_RATE:.2f} s (RMS {rms(att):.1f} dBFS), "
          f"getout loop {len(go) / OUT_RATE:.2f} s (RMS {rms(go):.1f} dBFS)")
    print(f"{kb:.0f} KB of flash. Wrote {HEADER} and {BUILT}/")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    for name in ("preview", "build"):
        p = sub.add_parser(name)
        p.add_argument("--src", default=SRC_DEFAULT, help="recording (mp3/wav/flac)")
        if name == "build":
            p.add_argument("--attention", type=parse_span, metavar="START-END")
            p.add_argument("--getout", type=parse_span, metavar="START-END")
    a = ap.parse_args()
    {"preview": cmd_preview, "build": cmd_build}[a.cmd](a)


if __name__ == "__main__":
    sys.exit(main())
