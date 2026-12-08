#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""SenseVoice 离线语音识别（sherpa-onnx）：wav -> 文本 JSON。

用法: python asr_sensevoice.py <wav> <模型目录> [每段秒数]
输出: {"ok": true, "text": "...", "segments": [{"start": 0.0, "end": 20.0, "text": "..."}]}
      / {"ok": false, "error": "..."}

模型目录里要有 model.int8.onnx + tokens.txt（sherpa-onnx-sense-voice-int8 解压即可）。
长音频按固定段切开识别（默认 20 秒一段），这样文本还能带上粗粒度时间戳。
"""
import json
import os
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


def clean_tag(value):
    """'<|HAPPY|>' → 'HAPPY'；没有就返回空串。"""
    text = str(value or "").strip()
    if text.startswith("<|") and text.endswith("|>"):
        return text[2:-2]
    return text


def split_by_silence(data, rate, max_sec):
    """
    按静音把音频切成「一句一段」。

    做法很朴素：25ms 一帧算 RMS，低于「全段峰值 8%」且持续 300ms 以上就算一个 gap，
    从 gap 正中切；切完再把过短的碎块并回去，单片不超过 max_sec 秒（防长语音爆内存）。

    为什么不用 sherpa-onnx 的 VAD：那要多下一个 silero_vad.onnx 模型文件，这台机器上
    没有，HuggingFace 又不通。能量法对群里的语音条够用，也不用额外依赖。
    """
    hop = max(1, int(rate * 0.025))
    frames = []
    for i in range(0, data.size - hop, hop):
        chunk = data[i:i + hop]
        frames.append(float(np.sqrt(np.mean(chunk * chunk))))
    if not frames:
        return [(0.0, data.size / rate)]

    peak = max(frames) or 1.0
    silence_level = peak * 0.08
    min_gap = 0.45  # 秒：太短的停顿不算句子边界（实测 0.3 会把「早上9点」和「至下午5点」切成两句）
    min_gap_frames = max(2, int(min_gap / 0.025))

    # 找出连续静音区间，记录它们的中点（秒）
    cuts = []
    run = 0
    for idx, level in enumerate(frames):
        if level < silence_level:
            run += 1
        else:
            if run >= min_gap_frames:
                mid = (idx - run + idx) / 2.0 * 0.025
                cuts.append(mid)
            run = 0
    if run >= min_gap_frames:
        cuts.append((len(frames) - run + len(frames)) / 2.0 * 0.025)

    total = data.size / rate
    bounds = [0.0] + [c for c in cuts if 0.2 < c < total - 0.2] + [total]

    # 过短的块并到前一块：切太碎会让标签在碎片上乱猜
    merged = []
    for start, end in zip(bounds, bounds[1:]):
        if merged and (end - start) < 0.9:
            merged[-1] = (merged[-1][0], end)
        else:
            merged.append((start, end))

    # 再按最长时长硬切（极少触发，长语音才用得上）
    out = []
    for start, end in merged:
        while end - start > max_sec:
            out.append((start, start + max_sec))
            start += max_sec
        if end - start > 0.2:
            out.append((start, end))
    return out


def main():
    if len(sys.argv) < 3:
        fail("用法: asr_sensevoice.py <wav> <模型目录> [每段秒数]")
    wav_path = sys.argv[1]
    model_dir = sys.argv[2]
    chunk_sec = float(sys.argv[3]) if len(sys.argv) > 3 else 20.0

    model_file = os.path.join(model_dir, "model.int8.onnx")
    if not os.path.exists(model_file):
        alt = os.path.join(model_dir, "model.onnx")
        if os.path.exists(alt):
            model_file = alt
        else:
            fail("模型目录里没有 model.int8.onnx / model.onnx：%s" % model_dir)
    tokens = os.path.join(model_dir, "tokens.txt")
    if not os.path.exists(tokens):
        fail("模型目录里没有 tokens.txt：%s" % model_dir)
    if not os.path.exists(wav_path):
        fail("wav 不存在：%s" % wav_path)

    try:
        import sherpa_onnx
    except Exception as e:  # noqa: BLE001
        fail("sherpa_onnx 没装好：%s" % e)

    data, rate = read_wav(wav_path)
    if data.size == 0:
        fail("音频是空的")

    # 太安静就不用识别了（省时间，也免得模型硬编出内容）
    peak = float(np.abs(data).max()) if data.size else 0.0
    if peak < 0.002:
        print(json.dumps({"ok": True, "text": "", "segments": [], "note": "静音"}, ensure_ascii=False))
        return

    try:
        rec = sherpa_onnx.OfflineRecognizer.from_sense_voice(
            model=model_file,
            tokens=tokens,
            use_itn=True,
            num_threads=4,
        )
    except Exception as e:  # noqa: BLE001
        fail("加载模型失败：%s" % e)

    # ── 按静音切句 ──
    # 为什么不是固定 20 秒一刀：SenseVoice 的情绪/事件标签是**每次解码给一个**，
    # 藏在结果开头的元数据里，不会逐词出现。想做到「逐句」只能自己切段、逐段解码。
    # 固定时长切会把一句话拦腰砍断（前后半句各给一个标签，都不对），
    # 所以先按能量找静音gap，再从gap处切——一句一解，标签才落到句子上。
    segments = []
    for piece_start, piece_end in split_by_silence(data, rate, chunk_sec):
        piece = data[int(piece_start * rate):int(piece_end * rate)]
        if piece.size < rate * 0.5:
            # 太短的碎片（0.5 秒以内）经常被模型硬编出一句 "Yeah." 之类的幻觉，直接丢
            continue
        if float(np.abs(piece).max()) < 0.002:
            continue
        try:
            stream = rec.create_stream()
            stream.accept_waveform(rate, piece)
            rec.decode_stream(stream)
            res = stream.result
            text = (res.text or "").strip()
        except Exception as e:  # noqa: BLE001
            fail("识别失败（%.0fs 起）：%s" % (piece_start, e))
        if not text:
            continue
        segments.append({
            "start": round(piece_start, 1),
            "end": round(piece_end, 1),
            "text": text,
            # 2026-12-08：sherpa-onnx 2.0.3 把 SenseVoice 的三类标签单独暴露出来，
            # 以前只取了 text，标签全丢了。
            "lang": clean_tag(getattr(res, "lang", "")),
            "emotion": clean_tag(getattr(res, "emotion", "")),
            "event": clean_tag(getattr(res, "event", "")),
        })

    full = " ".join(s["text"] for s in segments).strip()
    emotions = [s["emotion"] for s in segments if s.get("emotion") and s["emotion"] != "NEUTRAL"]
    events = [s["event"] for s in segments if s.get("event") and s["event"] != "Speech"]
    print(json.dumps({
        "ok": True,
        "text": full,
        "segments": segments,
        "emotions": sorted(set(emotions)),
        "events": sorted(set(events)),
    }, ensure_ascii=False))


if __name__ == "__main__":
    main()
