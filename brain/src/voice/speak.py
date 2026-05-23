#!/usr/bin/env python3
"""
Kokoro TTS worker.
Called by tts.ts: python3 speak.py "text to speak"
Writes WAV bytes to stdout.

Install deps once:
  pip install kokoro-onnx soundfile numpy

Kokoro voices: af_heart (default), af_bella, am_michael, bf_emma, bm_george
"""

import sys
import io
import struct

def speak(text: str) -> bytes:
    from kokoro_onnx import Kokoro
    import soundfile as sf
    import numpy as np

    kokoro = Kokoro("kokoro-v1.0.onnx", "voices-v1.0.bin")
    samples, sample_rate = kokoro.create(
        text,
        voice="af_heart",
        speed=1.0,
        lang="en-us",
    )

    buf = io.BytesIO()
    sf.write(buf, samples, sample_rate, format="WAV", subtype="PCM_16")
    return buf.getvalue()

if __name__ == "__main__":
    if len(sys.argv) < 2:
        sys.exit(1)

    text = " ".join(sys.argv[1:])
    try:
        wav_bytes = speak(text)
        sys.stdout.buffer.write(wav_bytes)
    except Exception as e:
        sys.stderr.write(str(e) + "\n")
        sys.exit(1)
