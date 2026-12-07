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

    step = int(chunk_sec * rate)
    segments = []
    for start in range(0, data.size, step):
        piece = data[start:start + step]
        if piece.size < rate * 0.3:
            continue
        # 整段都接近静音就跳过，减少误识别
        if float(np.abs(piece).max()) < 0.002:
            continue
        try:
            stream = rec.create_stream()
            stream.accept_waveform(rate, piece)
            rec.decode_stream(stream)
            text = (stream.result.text or "").strip()
        except Exception as e:  # noqa: BLE001
            fail("识别失败（%.0fs 起）：%s" % (start / rate, e))
        if text:
            segments.append({
                "start": round(start / rate, 1),
                "end": round((start + piece.size) / rate, 1),
                "text": text,
            })

    full = " ".join(s["text"] for s in segments).strip()
    print(json.dumps({"ok": True, "text": full, "segments": segments}, ensure_ascii=False))


if __name__ == "__main__":
    main()
