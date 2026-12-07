#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""听个大概：从 wav 里量出音乐/环境音的几个数字（不联网、不靠大模型）。

用法: python music_features.py <wav>
输出: {"ok": true, "bpm": 128, "rms_db": -14.2, "band_low": 0.42, ...}

算的是：节拍、响度、动态范围、频谱亮度、低/中/高频占比、人声频段占比、静音比。
这些足够拼出一句「这是什么感觉的声响」，但认不出具体是哪首歌。
"""
import json
import math
import sys
import wave

import numpy as np


def fail(msg):
    print(json.dumps({"ok": False, "error": msg}, ensure_ascii=False))
    sys.exit(0)


def read_wav(path):
    with wave.open(path, "rb") as wf:
        channels = wf.getnchannels()
        width = wf.getsampwidth()
        rate = wf.getframerate()
        raw = wf.readframes(wf.getnframes())
    if width != 2:
        fail("只支持 16bit PCM，收到 sampwidth=%d" % width)
    data = np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0
    if channels > 1:
        data = data.reshape(-1, channels).mean(axis=1)
    return data, rate


def band_ratio(freqs, power, lo, hi, total):
    if total <= 0:
        return 0.0
    mask = (freqs >= lo) & (freqs < hi)
    return float(power[mask].sum() / total)


def main():
    if len(sys.argv) < 2:
        fail("用法: music_features.py <wav>")
    path = sys.argv[1]
    data, rate = read_wav(path)
    if data.size < rate * 0.3:
        fail("音频太短")

    n = 1024
    hop = 512
    window = np.hanning(n).astype(np.float32)

    # 用 stride 一次切出所有帧，别在 Python 里逐帧循环（5 分钟音频要几千帧）
    count = 1 + (data.size - n) // hop if data.size >= n else 0
    if count <= 0:
        fail("切不出帧")
    idx = np.arange(n)[None, :] + hop * np.arange(count)[:, None]
    frames = data[idx] * window
    spec = np.abs(np.fft.rfft(frames, axis=1))
    energies = np.sqrt(np.mean(frames ** 2, axis=1))

    freqs = np.fft.rfftfreq(n, 1.0 / rate)
    power = (spec.mean(axis=0)) ** 2
    total = float(power.sum()) or 1.0

    # 频谱质心：越高越"亮"（镲片/齿音/电子音）
    centroid = float((freqs * power).sum() / total)

    rms = float(np.sqrt(np.mean(data ** 2)) + 1e-9)
    peak = float(np.abs(data).max() + 1e-9)
    rms_db = 20 * math.log10(rms)
    peak_db = 20 * math.log10(peak)

    # 节拍：对能量包络做自相关，在 60~180 BPM 里找最像的周期
    env = energies - energies.mean()
    best = 0.0
    best_lag = 0
    bpm = 0.0
    if float(env.std()) > 1e-6:
        ac = np.correlate(env, env, mode="full")[len(env) - 1:]
        ac = ac / (ac[0] + 1e-9)
        frame_rate = rate / hop
        for lag in range(1, len(ac)):
            guess = 60.0 * frame_rate / lag
            if guess < 60 or guess > 180:
                continue
            if ac[lag] > best:
                best = float(ac[lag])
                best_lag = lag
        if best_lag:
            bpm = round(60.0 * frame_rate / best_lag, 1)

    silent = float((energies < 0.01).mean())

    print(json.dumps({
        "ok": True,
        "duration": round(data.size / rate, 1),
        "bpm": bpm,
        "bpm_confidence": round(best, 2),
        "rms_db": round(rms_db, 1),
        "peak_db": round(peak_db, 1),
        "dynamic_db": round(peak_db - rms_db, 1),
        "centroid_hz": round(centroid),
        "band_low": round(band_ratio(freqs, power, 20, 200, total), 3),
        "band_mid": round(band_ratio(freqs, power, 200, 2000, total), 3),
        "band_high": round(band_ratio(freqs, power, 2000, 8000, total), 3),
        "band_voice": round(band_ratio(freqs, power, 300, 3400, total), 3),
        "silent_ratio": round(silent, 3),
    }, ensure_ascii=False))


if __name__ == "__main__":
    main()
