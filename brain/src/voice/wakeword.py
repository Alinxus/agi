#!/usr/bin/env python3
"""
Wake word detector — listens for "Hey Marrow" continuously.
Prints "DETECTED" to stdout when triggered. Shell reads stdout.

Install:
  pip install openwakeword pyaudio

openwakeword ships with pre-trained models including "hey_jarvis" which
we use as a stand-in. For "hey_marrow" specifically, train a custom model
using openwakeword's training pipeline or use Picovoice Porcupine with
a custom wake word (requires API key for custom words).
"""

import sys
import struct
import pyaudio
from openwakeword.model import Model

CHUNK = 1280  # 80ms at 16kHz
FORMAT = pyaudio.paInt16
CHANNELS = 1
RATE = 16000
COOLDOWN_FRAMES = 50  # ~4 seconds between detections

def main():
    # Load model — use hey_jarvis as proxy until hey_marrow custom model is trained
    # To train custom: https://github.com/dscripka/openWakeWord#training-new-models
    model = Model(wakeword_models=["hey_jarvis"], inference_framework="onnx")

    audio = pyaudio.PyAudio()
    stream = audio.open(
        format=FORMAT,
        channels=CHANNELS,
        rate=RATE,
        input=True,
        frames_per_buffer=CHUNK,
    )

    cooldown = 0

    try:
        while True:
            data = stream.read(CHUNK, exception_on_overflow=False)
            samples = struct.unpack(f"{CHUNK}h", data)

            prediction = model.predict(samples)

            if cooldown > 0:
                cooldown -= 1
                continue

            # Check all loaded models
            for name, score in prediction.items():
                if score > 0.5:
                    print("DETECTED", flush=True)
                    cooldown = COOLDOWN_FRAMES
                    break

    except KeyboardInterrupt:
        pass
    finally:
        stream.stop_stream()
        stream.close()
        audio.terminate()

if __name__ == "__main__":
    main()
