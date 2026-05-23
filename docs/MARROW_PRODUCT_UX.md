# Marrow Interface Blueprint

This document describes the actual product UI Marrow should ship with: every visible surface, what it looks like, what it says, how it moves, and how it behaves.

Marrow is not a chat app. Marrow is an ambient desktop operator. The interface should feel like a small piece of serious system software: calm, precise, fast, and trustworthy.

## Product Metaphor

Marrow should be a **presence that unfolds**, not a permanent sidebar.

The right shape is closer to a desktop dynamic island than a chatbot:

- Tiny when idle.
- Slightly larger when listening/thinking/executing.
- Expanded only when the user asks, when Marrow needs approval, or when a proactive card is relevant.
- Contextual cards appear near the thing Marrow noticed, like a professional onboarding tooltip.

The interface stack:

- **Presence Pill**: always-available anchor.
- **Command Island**: expanded ask/chat/action surface.
- **Execution Strip**: compact live status while tools run.
- **Context Cards**: proactive anchored guidance.
- **Review Sheets**: approvals, drafts, staged artifacts, risky actions.
- **Settings**: account, plan, privacy, local fallback, advanced config.

## Visual Direction

Marrow should feel premium, friendly, and consumer-ready.

Visual language:

- Background: warm off-white, not sterile white.
- Panels: clean white surfaces with a 1px soft blue-gray border.
- Accent: clear trustworthy blue for primary actions, warm orange for approachable attention, plus green/yellow/red for state.
- Corners: 8px for controls and cards, 12px max for the main island.
- Type: system UI font, compact, no oversized SaaS hero text inside the app.
- Density: closer to Linear/Raycast/Arc command surfaces than consumer chat bubbles.
- Motion: short, useful transitions only; no decorative bounce.

Avoid:

- Huge rounded chat bubbles.
- Purple gradient cards or dark gamer-style glows.
- Floating marketing-style cards.
- Repeated “Marrow” labels everywhere.
- Overexplaining what buttons do.
- Showing raw provider/API-key complexity to normal users.

## Surface 1: Presence Pill

Current problem: the UI reads like a hobby floating widget. It should become a small, high-confidence operating indicator.

Default shape:

- Width: 34-44px when idle.
- Height: 34px.
- Shape: capsule/pill, not a circle-only dot.
- Position: bottom-right by default, draggable, remembers location.
- Surface: clean white/translucent pill with a 1px soft blue-gray border and subtle shadow.
- Content: status glyph/dot only, no text unless active.

States:

- Idle: tiny dim dot, no pulse.
- Listening: blue ring, subtle audio-level fill.
- Thinking: indeterminate 3-dot motion inside the pill.
- Executing: pill expands to show a short verb, e.g. `Opening`, `Reading`, `Clicking`.
- Speaking: green audio waveform/minimal bars.
- Blocked: amber edge and short label `Needs approval`.
- Error/offline: red edge, label `Offline` only if expanded.

Interactions:

- Click: expand Command Island.
- Right click: menu with Settings, Mute voice, Snooze nudges, Quit.
- Drag: move anchor.
- Hover: show tooltip with state, e.g. `Marrow is idle`, `Listening`, `Using browser`.
- Hotkey: expands and focuses input.

The presence pill should never cover important UI for long. If the cursor is near it or a target is behind it, it should gently shift.

## Surface 2: Command Island

This is the primary expanded UI. It should feel like a command surface, not a chat website.

Shape:

- Width: 420-520px desktop.
- Min height: 88px.
- Max height: 560px.
- Anchored to Presence Pill unless opened by hotkey, then centered near bottom.
- 12px radius, 1px border, soft light material.
- No nested cards inside the island.

Header:

- Left: small Marrow mark/status dot.
- Center/left text:
  - Idle: `Ask Marrow`
  - Listening: `Listening`
  - Thinking: `Thinking`
  - Executing: current operation
  - Blocked: `Approval needed`
- Right: compact icon buttons only:
  - mute voice
  - snooze
  - settings
  - quit

Input:

- Single command field at the bottom.
- Placeholder:
  - local/no auth: `Ask Marrow. Local mode active.`
  - signed in: `Ask Marrow`
  - voice active: `Listening...`
- Send button should be an arrow icon, not a text “Send” button.
- Attach/context button optional, but compact.

Chat transcript:

- Default collapsed mode shows only the latest exchange.
- Full transcript appears after scroll or explicit expand.
- User turns are compact right-aligned text rows, not large bubbles.
- Marrow responses are left-aligned plain text with subtle sectioning.
- Tool actions are separate execution rows, not mixed into prose.
- Code blocks and file paths must be selectable/copyable.

Response layout:

- Short answer first.
- Then action/status rows if Marrow did anything.
- If blocked: show exactly what is needed, with primary approve button.

Empty state:

- No marketing copy.
- Three compact suggestions max, based on current capability:
  - `Summarize this screen`
  - `Open my last download`
  - `Plan next steps`

## Surface 3: Execution Strip

Current problem: Marrow often says it will do something, but the UI does not make execution feel real.

Every tool/action should create a visible execution strip.

Format:

```text
Reading screen          done
Opening browser         running
Clicking button         waiting
Sending email           approval needed
```

Visual:

- Lives between response area and input.
- Each row height 24-30px.
- Left: tiny state icon.
- Middle: verb + target.
- Right: state text or spinner.

States:

- queued
- running
- waiting for approval
- completed
- failed
- canceled

Failure row:

- Red/amber icon.
- One-line cause.
- Button: `Retry` or `Show details`.

Approval row:

- Primary button: `Approve`
- Secondary: `Cancel`
- Tertiary text link: `Review`

The assistant should not say “I can do this” if the execution strip has no matching tool run.

## Surface 4: Context Cards

These are Marrow’s proactive cards. They should feel like intelligent onboarding tooltips attached to the thing Marrow noticed.

Shape:

- Small anchored card, 280-360px wide.
- Appears near target UI element or screen region.
- Arrow/pointer toward target when possible.
- If target is unknown, anchor near Presence Pill.
- 8px radius, 1px border, compact shadow.

Card anatomy:

- Top row:
  - tiny source/status dot
  - label: `Suggestion`, `Risk`, `Reminder`, `Draft`, `Blocked`
  - confidence/risk indicator only when useful
- Body:
  - one sentence, max two lines
- Action row:
  - one primary button
  - one secondary button or dismiss

Examples:

```text
Risk
This command will delete 42 files in the release folder.
[Review] [Dismiss]
```

```text
Suggestion
This looks like a staged Codex patch. I can run the checks.
[Run checks] [Not now]
```

```text
Draft
There is a reply opportunity in this email thread.
[Draft reply] [Dismiss]
```

Rules:

- One card at a time unless the user opens the card stack.
- Cards auto-expire unless blocked/risky.
- Cards never cover the exact target they reference.
- Repeated suggestions should collapse into a quiet badge.
- Voice should read proactive cards if voice is enabled.

## Surface 5: Review Sheets

Use review sheets for anything risky, external, or long-form.

Examples:

- Email drafts.
- Shell commands with medium/high risk.
- File deletion/move.
- Billing/payment actions.
- Cloud deployment.
- Training data opt-in.

Shape:

- Opens from Command Island.
- Width: 520-680px.
- Structured sections:
  - Summary
  - What will happen
  - Data involved
  - Risk
  - Buttons

Buttons:

- Primary: approve exact action.
- Secondary: edit/stage.
- Destructive: red and separate.

Never ask for approval with vague text. Approval copy must name the action.

## Surface 6: Settings

Settings should be serious and product-like.

Top-level layout:

- Account
- Plan
- Local fallback
- Privacy and sync
- Voice
- Integrations
- Advanced BYOK

Normal users should not see provider key fields first.

Account:

- Signed out:
  - `Local/free mode`
  - Button: `Sign in`
  - Secondary: `Continue locally`
- Signed in:
  - email/name
  - plan badge
  - usage summary
  - manage billing
  - sign out

Plan:

- Free local mode:
  - local providers only
  - no cloud sync
  - no hosted voice/model proxy
- Cloud free:
  - signed in
  - limited hosted use if enabled by plan
- Paid:
  - hosted model/voice
  - usage/rate limits
  - sync options

Privacy:

- Memory sync: local by default.
- Conversation sync: local by default.
- Training opt-in: off by default.
- Telemetry: on by default, operational only.

Advanced BYOK:

- OpenAI
- Anthropic
- OpenRouter
- Gemini
- Groq
- DeepSeek
- Mistral
- Deepgram
- Ollama

## Surface 7: Onboarding

First run should not be a giant settings page.

Step 1: Choose mode

- `Use Marrow Cloud`
- `Run locally`

Step 2: Privacy defaults

- Memory: local
- Conversations: local
- Training: off
- Telemetry: on

Step 3: Voice

- push-to-talk default
- always-listening optional
- microphone permission

Step 4: Ready

- one hotkey
- one example command

Onboarding should take under 60 seconds.

## Surface 8: Voice UI

Voice should be clear but not theatrical.

Push-to-talk:

- Presence Pill expands to `Listening`.
- Audio-level ring shows input.
- When released, pill says `Thinking`.

Always-listening:

- Off by default.
- If enabled, indicator must be persistent.
- Wake-word state should be visually distinct from recording/transcribing.

TTS:

- Speaking state uses green waveform/bars.
- Stop button appears while speaking.
- Muted state is visible.

Voice failure:

- If STT fails, show `Voice unavailable. Text still works.`
- Never block typed chat because voice failed.

## Surface 9: Cloud/Local Fallback UI

Marrow should never feel broken because cloud is unavailable.

If cloud fails:

- Show small status: `Cloud unavailable, using local fallback`
- Continue if Ollama/BYOK exists.
- If no fallback exists, show:
  - `Cloud unavailable`
  - `Add local model`
  - `Retry`

No-auth free version:

- Must run with Ollama/local providers.
- Does not require Firebase/Whop.
- Should not use centrally managed OpenAI/Deepgram because that would expose paid keys through public unauthenticated access.

## Surface 10: Visual Component Inventory

Required components:

- PresencePill
- CommandIsland
- IslandHeader
- CommandInput
- TranscriptList
- MessageRow
- ExecutionStrip
- ToolRunRow
- ContextCard
- ReviewSheet
- ApprovalButtons
- SettingsSection
- PlanBadge
- SyncToggle
- VoiceStateIndicator
- OfflineFallbackNotice

Every surface should use the same tokens:

- `bg.app`: #F7F8FB
- `bg.panel`: #FFFFFF
- `bg.panelElevated`: #F1F5F9
- `border.subtle`: #DDE4EE
- `text.primary`: #172033
- `text.secondary`: #56657A
- `text.muted`: #8792A2
- `accent.primary`: #2F6BFF
- `accent.warm`: #FF8A3D
- `state.success`: #18A058
- `state.warning`: #D97706
- `state.danger`: #DC2626

## Implementation Order

1. Settings hierarchy and privacy defaults.
2. Presence Pill redesign.
3. Command Island redesign.
4. Execution Strip.
5. Context Cards as anchored tooltips.
6. Review Sheets.
7. Onboarding.
8. Brand polish and motion pass.

## Design Acceptance Criteria

The UI is ready when:

- A first-time user understands cloud vs local in 10 seconds.
- Provider keys are not the first thing they see.
- Marrow can be used fully locally without auth.
- Hosted providers require auth.
- Memory/conversation sync is local by default.
- Training data is explicitly opt-in.
- Every tool action creates visible execution state.
- Proactive cards feel anchored and contextual, not random floating notifications.
- The expanded chat looks like a desktop command surface, not a web chatbot.
