#!/usr/bin/env python3
"""
faster-whisper transcription worker.
Called by stt.ts: python3 transcribe.py <wav_path>
Prints JSON to stdout: {"text": "...", "language": "en", "confidence": 0.95}

Install deps once:
  pip install faster-whisper

Model is cached in ~/.cache/huggingface/ after first download.
medium.en is the sweet spot: excellent accuracy, ~500MB, runs real-time on CPU.
Upgrade to large-v3 if GPU is available.
"""

import sys
import json

def transcribe(audio_path: str) -> dict:
    from faster_whisper import WhisperModel

    # Lazy import so the error surfaces cleanly if not installed
    model = WhisperModel(
        "medium.en",
        device="auto",   # uses CUDA if available, CPU otherwise
        compute_type="int8",  # int8 = fast and accurate on CPU
    )

    segments, info = model.transcribe(
        audio_path,
        beam_size=5,
        language="en",         # hardcode for now; detect if you add multilingual support
        vad_filter=True,       # built-in VAD: ignores silence, prevents hallucination
        vad_parameters={
            "min_silence_duration_ms": 300,
            "threshold": 0.5,
        },
        condition_on_previous_text=False,  # prevents context bleed between utterances
        temperature=0.0,       # deterministic; raises to [0.2, 0.4, 0.6, 0.8, 1.0] on fallback
    )

    text_parts = []
    avg_confidence = 0.0
    count = 0

    for segment in segments:
        text_parts.append(segment.text.strip())
        # avg_logprob is negative; convert to 0–1 confidence
        confidence = min(1.0, max(0.0, 1.0 + segment.avg_logprob))
        avg_confidence += confidence
        count += 1

    text = " ".join(text_parts).strip()
    confidence = (avg_confidence / count) if count > 0 else 0.0

    return {
        "text": text,
        "language": info.language,
        "confidence": round(confidence, 3),
    }

if __name__ == "__main__":
    if len(sys.argv) < 2:
        print(json.dumps({"error": "Usage: transcribe.py <wav_path>"}))
        sys.exit(1)

    try:
        result = transcribe(sys.argv[1])
        print(json.dumps(result))
    except Exception as e:
        print(json.dumps({"error": str(e), "text": "", "language": "en", "confidence": 0}))
        sys.exit(1)
