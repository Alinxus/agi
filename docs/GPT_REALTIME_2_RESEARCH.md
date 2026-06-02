# GPT Realtime 2 Research

Date researched: 2026-05-31

## Short Answer

`gpt-realtime-2` would matter for Marrow because it turns voice from a stitched pipeline into a single realtime voice agent loop. Today Marrow uses Deepgram for streaming STT, Deepgram/OpenAI for TTS, and a separate text model call for reasoning. GPT Realtime 2 could collapse much of that into native speech-to-speech with stronger instruction following, configurable reasoning effort, image input, and tool calling.

The likely product gain is a more natural, lower-latency, interruptible voice experience that can reason over voice, screen images, and tools in the same session. The engineering cost is not a model-name swap; it needs a new Realtime session layer, auth/session brokering, event handling, transcript persistence, tool-call bridging, and quota accounting.

## What OpenAI Currently Says

Official model name: `gpt-realtime-2`.

Key properties from OpenAI docs:

- Reasoning model for realtime voice interactions.
- Supports speech-to-speech interactions.
- Supports configurable reasoning effort.
- Advertised improvements: stronger instruction following and more reliable tool use for complex voice-agent workflows.
- Inputs: text, audio, image.
- Outputs: text, audio.
- Context window: 128,000 tokens.
- Max output: 32,000 tokens.
- Knowledge cutoff: 2024-09-30.
- Function calling: supported.
- Structured outputs: not supported.
- Fine-tuning: not supported.
- Text pricing: $4.00 / 1M input tokens, $0.40 / 1M cached input tokens, $24.00 / 1M output tokens.
- Audio pricing: $32.00 / 1M audio input tokens, $0.40 / 1M cached input tokens, $64.00 / 1M audio output tokens.
- Image input pricing: $5.00 / 1M input tokens, $0.50 / 1M cached input tokens.

Compared with `gpt-realtime-1.5`:

| Capability | `gpt-realtime-1.5` | `gpt-realtime-2` | Meaning for Marrow |
|---|---:|---:|---|
| Positioning | Flagship audio model | Reasoning realtime voice model | Better fit for agentic desktop workflows |
| Context window | 32,000 | 128,000 | Longer live sessions, more screen/audio context |
| Max output | 4,096 | 32,000 | Better for long spoken plans, summaries, and tool traces |
| Reasoning effort | Not highlighted | Configurable | Can trade latency/cost for harder tasks |
| Text input | $4 / 1M | $4 / 1M | Same text input cost |
| Text output | $16 / 1M | $24 / 1M | Higher text-output cost |
| Audio input | $32 / 1M | $32 / 1M | Same audio input cost |
| Audio output | $64 / 1M | $64 / 1M | Same audio output cost |

## Current Marrow Voice Stack

Marrow currently has a three-part voice path:

- Shell sends `audio_chunk` events to the brain over Marrow's local WebSocket.
- Brain streams PCM audio to `RealtimeSTT`, which is currently Deepgram WebSocket STT when available.
- Brain speaks responses through `synthesizeStream`, preferring Deepgram cloud/local TTS and falling back to OpenAI `tts-1`.

Relevant files:

- `brain/src/server.ts`: handles wake word, push-to-talk, `audio_chunk`, STT lifecycle, typed messages, and speech cancellation.
- `brain/src/voice/stt.ts`: Deepgram streaming STT plus OpenAI Whisper fallback.
- `brain/src/voice/tts.ts`: Deepgram TTS plus OpenAI TTS fallback.
- `cloud/src/index.ts`: Marrow Cloud proxies Deepgram listen/speak and currently calls OpenAI via chat completions/responses style paths, not Realtime sessions.

## Improvements GPT Realtime 2 Could Bring

1. More natural voice loop

   GPT Realtime 2 can consume audio and generate audio directly. That would reduce the STT -> text model -> TTS handoff, which is where voice assistants often feel delayed or clipped.

2. Better instruction-following for voice behavior

   Marrow has careful voice behavior rules: when to listen, when to stay quiet, when to ask approval, when to avoid acting on background speech. A stronger realtime instruction follower should help the assistant obey those policies during spoken interaction.

3. Better tool use in voice sessions

   Marrow's identity depends on using tools: reading the screen, controlling apps, staging approvals, saving memory, and running background tasks. GPT Realtime 2's stated tool-use improvements are directly relevant, but Marrow would need to expose existing tools through Realtime function calls or a server-side control channel.

4. More context in long ambient sessions

   The move from 32K to 128K context is significant for Marrow's "ambient desktop operator" model. It could keep more recent audio, screen context, task state, and approval history in one live voice session before compaction.

5. Screen-grounded voice

   Image input means Marrow could send screenshots or selected screen regions into the same realtime conversation instead of routing screen understanding through a separate text/image model path.

6. Configurable reasoning effort

   Simple voice commands could run with lower reasoning effort for speed. Harder tasks, like "listen to this meeting and extract commitments" or "walk me through this multi-app workflow," could use higher reasoning effort. The tradeoff is latency and output-token usage.

7. Cleaner telephony path later

   The Realtime API supports SIP. Marrow's telephony skill notes that live conversational calls are better handled by voice-agent platforms today; Realtime SIP could eventually make native Marrow phone agents more plausible.

## Realtime Laptop / OS Control

For controlling a laptop or OS, GPT Realtime 2 is best understood as the live intent, reasoning, and tool-calling layer, not the actuator. It does not directly move the cursor, press keys, read private windows, or execute shell commands by itself. Marrow's desktop shell still needs to own those capabilities.

The important improvement is that the control loop can become conversational and continuous:

```text
user voice + screen image/context
        -> GPT Realtime 2 session
        -> tool call: inspect screen / click / type / run / ask approval
        -> Marrow brain risk gate
        -> macOS or Windows shell executes
        -> result/screenshot/audio state returns to the same Realtime session
        -> assistant speaks the next step or continues acting
```

What gets better:

- Lower command latency: the user can say "open downloads, find the installer, and run it" without waiting for a full STT -> text-chat -> TTS round trip after each phrase.
- Better interruption handling: the user can cut in with "stop", "not that one", or "wait, use the other window" while the session is still live.
- Better multi-step grounding: screenshots or selected screen regions can be added to the same session, so the model can reason about what the user is seeing while it asks for tool calls.
- Better follow-through during tool waits: the model can keep the spoken interaction alive while long-running actions are pending.
- Better micro-confirmations: the model can ask "approve sending this?" or "do you mean the left Chrome window?" at the moment of ambiguity instead of after a delayed text turn.

What does not magically get solved:

- Reliable OS control still depends on the shell. macOS accessibility, Windows UI Automation, OCR, screenshot capture, app focus, and keyboard/mouse injection remain Marrow responsibilities.
- Safety still depends on Marrow. The realtime model should request actions; Marrow should decide whether to execute, stage, ask approval, or refuse.
- Deterministic UI state still needs feedback. After every action, Marrow should send back the result and likely a fresh screenshot or accessibility tree summary.
- Fast voice does not equal fast automation. OS APIs, app launch time, web page loading, permission prompts, and modal dialogs will dominate many tasks.
- Realtime function-call arguments are still model output. They should go through the same validation and risk tiers as typed commands.

Best tool design for OS control:

| Tool | Risk | Notes |
|---|---:|---|
| `screen_snapshot` | low | Return OCR/accessibility tree and optional screenshot/image input. |
| `active_app` / `window_list` | low | Let the model orient before acting. |
| `click_target` | medium | Prefer semantic target IDs over raw coordinates when possible. |
| `type_text` | medium | Require destination/focused field confirmation for sensitive fields. |
| `hotkey` | medium | Useful for OS-native workflows, but validate combinations. |
| `open_app` / `open_file` | medium | Good first automation targets. |
| `run_shell` | high | Keep behind existing command risk review. |
| `send_email` / `submit_form` / `purchase` | high | Always stage and require explicit approval. |

Recommended architecture for Marrow:

- Keep the Realtime session connected to the brain, not directly to privileged OS APIs.
- Expose OS actions as function tools whose handlers call existing Marrow bridges.
- Use server-side control/sideband for hosted/cloud sessions so sensitive tools, approvals, and business logic stay on Marrow's server or local brain.
- For desktop-native shells, prefer a local WebSocket Realtime connection from the brain for the control plane, while the shell continues sending audio/screen/action results to the brain.
- Treat Realtime as an event loop: tool call, action result, screenshot, user interruption, approval, and speech output should all be first-class events.

The highest-value first demo would be:

1. User says: "Marrow, open Downloads and install the newest package, but ask before clicking through anything."
2. Realtime model asks for `open_file_manager` and `screen_snapshot`.
3. Marrow shell opens Downloads and returns visible files.
4. Model selects the likely package and asks for `open_file`.
5. Marrow stages approval before installer clicks.
6. User interrupts or approves by voice.
7. Marrow continues and reports status out loud.

This is where GPT Realtime 2 could feel meaningfully different: less like dictating commands to an assistant, more like sharing a live control session with one.

## Caveats

- This is not just an upgrade from `tts-1` or Deepgram. It changes the architecture from transcript-first to event/session-first.
- Marrow still needs trustworthy transcripts for memory, audits, passive listening, and user-visible history. Realtime input audio transcription is asynchronous guidance rather than the exact native audio understanding of the model, so transcript persistence needs its own design.
- `gpt-realtime-2` has higher text-output pricing than `gpt-realtime-1.5`.
- Higher reasoning effort can increase latency and output token usage.
- Structured outputs are not supported, so Marrow should not depend on strict JSON from the realtime model for approvals, memory writes, or risky actions.
- Local/offline and BYOK fallback still matter. Keep Deepgram, Whisper, Kokoro, and text-model paths as fallback modes.

## Recommended Marrow Path

Phase 1: Add a Realtime provider behind a feature flag.

- New config: `OPENAI_REALTIME_MODEL=gpt-realtime-2`.
- New config: `VOICE_ENGINE=deepgram|openai_realtime|local`.
- Preserve current Deepgram STT/TTS defaults until the new path is tested.

Phase 2: Implement session brokering.

- For local desktop: brain can connect server-side over WebSocket to OpenAI Realtime.
- For cloud/hosted: add a secure endpoint that creates Realtime sessions or ephemeral client secrets without exposing the OpenAI key.
- Record usage separately from chat completions because realtime audio tokens and duration behave differently.

Phase 3: Bridge Marrow tools.

- Map safe read-only tools first: screen summary, context fetch, memory recall, current app/window.
- Keep risky tools behind existing approval flows.
- Treat function-call arguments as untrusted and pass them through Marrow's existing risk gates.

Phase 4: Preserve transcripts and memory.

- Store user-visible transcript deltas/finals separately from the model's native audio reasoning.
- Continue feeding trusted transcript snippets into `context/buffer.ts`, scene model, passive listen, and life capture.
- Add tests for hallucinated short transcripts and interruption handling.

Phase 5: Evaluate.

- Measure push-to-talk latency, interruption responsiveness, transcript quality, tool-call precision, memory capture quality, and per-session cost.
- Compare against current Deepgram + text model + TTS on the existing `eval:voice` path.

## Sources

- OpenAI model docs: `https://developers.openai.com/api/docs/models/gpt-realtime-2`
- OpenAI model docs: `https://developers.openai.com/api/docs/models/gpt-realtime-1.5`
- OpenAI Realtime overview: `https://developers.openai.com/api/docs/guides/realtime`
- OpenAI WebRTC guide: `https://developers.openai.com/api/docs/guides/realtime-webrtc`
- OpenAI Realtime tools guide: `https://developers.openai.com/api/docs/guides/realtime-mcp`
- OpenAI Realtime server-side controls guide: `https://developers.openai.com/api/docs/guides/realtime-server-controls`
- OpenAI launch post for original GA Realtime model/API: `https://openai.com/index/introducing-gpt-realtime/`
