# Marrow

Marrow is an ambient desktop operator: a personal AI that can understand what is happening on your laptop, talk naturally, use tools, control apps, browse the internet, and carry tasks forward with approval boundaries.

The long-term ambition is personal AGI for your computer. The launch wedge is sharper: make laptop control trustworthy, useful, inspectable, and good enough that people can hand Marrow real work without feeling like they are babysitting a demo.

## What Marrow Does

Marrow connects a TypeScript "brain" to a native desktop shell. The shell sees and acts on the operating system; the brain reasons, plans, uses tools, asks for approval, and verifies outcomes.

In the current beta, Marrow can:

- Read the active screen, OCR text, app/window state, and recent context.
- Click, type, scroll, launch apps, focus windows, and recover when a click misses.
- Prefer verified app/window automation and grid/selector-based screen control before blind coordinates.
- Browse the web through a browser operator with durable browser state.
- Run web research as search -> open -> extract -> compare -> evidence.
- Read/write files, run shell commands, inspect codebases, and run tests.
- Use skills, memory, task runtime, operators, and subagents for longer workflows.
- Listen and speak through voice, with wake/direct-address logic and push-to-talk.
- Surface proactive observations when the context is strong enough.
- Show approval cards with risk, side effects, rollback, and verification.
- Show task evidence and a timeline of what was inspected, acted on, and verified.

Marrow is not a toy chat overlay. It is meant to be an operating layer for getting things done on a real machine.

## Trust Model

Marrow should never ask users to blindly trust it.

Every meaningful action is wrapped in an action contract:

- Preconditions: what must be true before acting.
- Side effects: what may change.
- Risk tier: low, medium, or high.
- Undo/rollback strategy: how the action can be reversed or recovered.
- Verification strategy: how Marrow should prove it worked.
- Evidence: paths, URLs, command output, screenshots, diagnostics, or browser state.

High-risk actions are approval-gated. External sends, production deploys, purchases, legal/financial submissions, account deletion, publishing, and irreversible changes must stop at an approval boundary.

For screen control, Marrow checks what changed after actions. If a click or type action does not visibly change the screen, the result is marked as needing verification instead of pretending success.

## Architecture

```text
brain/              TypeScript brain, agent runtime, tools, memory, evals
shells/windows/     Native Windows shell (WPF/.NET), screen, audio, automation
shells/macos/       Native macOS shell (SwiftUI), screen, audio, automation
protocol/           Shared event and tool-result types
cloud/              Cloudflare control plane for hosted auth/billing/proxy
convex/             Experimental Convex sync/backend work
docs/               Release and research notes
packaging/          Platform packaging templates
```

The runtime shape is:

```text
User or context signal
  -> BrainInput
  -> router
  -> turn plan
  -> task/conversation/runtime
  -> tools and shell actions
  -> evidence
  -> response, memory, and learning
```

The native shell owns OS permissions and device interaction. The brain owns planning, tool routing, policy, and response generation.

## Requirements

| Area | Requirement |
| --- | --- |
| Brain | Node.js 20+ |
| Windows shell | Windows 10/11, .NET SDK 10, microphone/screen permissions |
| macOS shell | macOS 13+, Xcode 15+ or Swift 5.9+ |
| Browser operator | Python 3.10+ for the managed browser-use sidecar |
| Voice | Deepgram or local/standard STT path; optional TTS provider setup |
| Models | OpenAI, Anthropic, Gemini, DeepSeek, OpenRouter, Groq, Mistral, Ollama, or Marrow Cloud |

## Quick Start

Clone the repo and install the brain dependencies:

```bash
cd agi/brain
npm install
```

Create a local configuration file:

```bash
mkdir -p ~/.marrow
cp .env.example ~/.marrow/.env
```

Edit `~/.marrow/.env` and add at least one model provider:

```env
OPENAI_API_KEY=sk-...
# or
ANTHROPIC_API_KEY=sk-ant-...

DEFAULT_MODEL=gpt-4o-mini
AGENT_MODEL=gpt-4o
BRAIN_PORT=7700
```

Start the brain:

```bash
cd agi/brain
npm run dev
```

The brain listens on:

```text
ws://localhost:7700
```

Then start a desktop shell for your platform.

## Run Everything Locally

For a full local development stack, run the pieces in separate terminals.

Terminal 1, brain:

```bash
cd agi/brain
npm install
npm run dev
```

Terminal 2, desktop shell on Windows:

```powershell
cd agi\shells\windows
dotnet run --project .\Marrow.csproj
```

Terminal 2, desktop shell on macOS:

```bash
cd agi/shells/macos
swift run Marrow
```

Terminal 3, optional Cloudflare cloud control plane:

```bash
cd agi/cloud
npm install
npm run db:migrate:local
npm run db:seed:local
npm run dev
```

Terminal 4, optional Convex backend experiments:

```bash
cd agi/convex
npm install
npm run dev
```

Browser operator runtime is installed from inside Marrow by asking:

```text
Run browser_use_health, then browser_use_setup if needed.
```

That creates the managed browser runtime under:

```text
~/.marrow/browser-use
```

For local-only mode, you do not need Marrow Cloud, Convex, billing, or hosted provider keys. Run the brain plus one native shell and use BYOK provider keys or Ollama in `~/.marrow/.env`.

## Windows Shell

Build and run:

```powershell
cd agi\shells\windows
dotnet build .\Marrow.csproj -c Debug
dotnet run --project .\Marrow.csproj
```

Windows will request the permissions needed for microphone, screen/context capture, and automation. Marrow cannot control or understand the desktop well without those permissions.

## macOS Shell

Open the Swift package in Xcode:

```bash
cd agi/shells/macos
open Package.swift
```

Or build from terminal:

```bash
cd agi/shells/macos
swift build -c release
.build/release/Marrow
```

Grant these permissions when prompted:

- Accessibility
- Screen Recording
- Microphone

macOS may require restarting the app after permissions are granted.

## Browser and Internet

Marrow has two internet paths:

- `web_research`: public research pipeline for search, source opening, extraction, comparison, and evidence.
- `browser_use`: real browser operator for live websites, forms, dashboards, auth flows, and JS-heavy pages.

Browser tasks keep durable state:

- Current URL and title.
- Goal.
- Extracted facts.
- Forms filled.
- Pending auth/input boundary.
- Pending approval boundary.
- Last evidence.

Use approval boundaries for irreversible actions:

```text
Fill the checkout form, but stop before submitting payment.
```

Marrow should stop at passwords, 2FA, captchas, OAuth approval, purchases, sends, publishing, production deploys, legal/financial forms, and destructive account changes unless explicitly approved.

## Voice

Voice is optional, but it is a core part of the product direction.

Relevant `.env` values:

```env
VOICE_ENGINE=standard
DEEPGRAM_API_KEY=...
DEEPGRAM_MODEL=nova-3
STT_PYTHON_BIN=python3
TTS_PYTHON_BIN=python3
```

The standard voice path is the default. Realtime voice/control experiments can be enabled separately:

```env
VOICE_ENGINE=realtime
OPENAI_REALTIME_MODEL=gpt-realtime-2
```

Realtime mode is treated as a premium/experimental path because live multimodal control is more expensive and should be gated behind clear product value.

## Configuration

The brain reads credentials and runtime settings from:

```text
~/.marrow/.env
```

Start from:

```text
brain/.env.example
```

Common settings:

```env
# Model providers
OPENAI_API_KEY=
ANTHROPIC_API_KEY=
GEMINI_API_KEY=
DEEPSEEK_API_KEY=
OPENROUTER_API_KEY=
GROQ_API_KEY=
MISTRAL_API_KEY=
OLLAMA_BASE_URL=http://localhost:11434/v1

# Model routing
DEFAULT_MODEL=gpt-4o-mini
AGENT_MODEL=gpt-4o
BRAIN_PORT=7700

# Web research
EXA_API_KEY=
BRAVE_API_KEY=
TAVILY_API_KEY=

# Hosted Marrow Cloud
MARROW_CLOUD_API_URL=
MARROW_CLOUD_TOKEN=
MARROW_CLOUD_REFRESH_TOKEN=

# Voice
VOICE_ENGINE=standard
DEEPGRAM_API_KEY=
STT_PYTHON_BIN=python3
TTS_PYTHON_BIN=python3

# Email/calendar/media integrations
EMAIL_ADDRESS=
EMAIL_PASSWORD=
GOOGLE_CALENDAR_CLIENT_ID=
GOOGLE_CALENDAR_CLIENT_SECRET=
GOOGLE_CALENDAR_REFRESH_TOKEN=
SPOTIFY_CLIENT_ID=
SPOTIFY_CLIENT_SECRET=
SPOTIFY_REFRESH_TOKEN=
```

Do not commit real secrets. Keep user-owned config in `~/.marrow/.env`.

## Cloud Mode

Marrow can run locally with bring-your-own-key providers, or connect to Marrow Cloud for hosted auth, billing, model proxying, voice proxying, devices, sessions, usage, and release metadata.

Cloud code lives in:

```text
cloud/
```

The Cloudflare setup guide is:

```text
cloud/CLOUD_SETUP.md
```

Cloud mode is optional for local development. It becomes important for a real startup launch because it gives Marrow account management, hosted keys, quotas, billing, sync policy, and release distribution.

## Development

Useful brain commands:

```bash
cd agi/brain
npm run dev
npm run check
npm run build
npm run scorecard
npm run eval:all
```

Focused evals:

```bash
npm run eval:turn-router
npm run eval:tool-runner
npm run eval:tool-evidence
npm run eval:screen-grid
npm run eval:browser-use
npm run eval:voice
npm run eval:proactivity-controller
```

Windows shell check:

```powershell
cd agi\shells\windows
dotnet build .\Marrow.csproj -c Debug
```

macOS shell check:

```bash
cd agi/shells/macos
swift build -c release
```

## Release

Release notes and distribution strategy live in:

```text
docs/RELEASE_DISTRIBUTION.md
```

Packaging scripts:

```text
package-windows.ps1
package-windows-msix.ps1
package-macos.sh
package-macos-builder.ps1
```

Production distribution targets:

- Windows: signed MSIX/App Installer, with transitional zip/setup artifacts for testers.
- macOS: signed app bundle with Sparkle appcast updates.

Release channels:

- `stable`
- `beta`
- `dev`

## Data and Privacy

Marrow is local-first. The native shell and local brain run on the user's machine.

Local data is stored under:

```text
~/.marrow/
```

Examples include:

- SQLite spine and runtime records.
- Staged artifacts.
- Local settings.
- Browser operator runtime.
- Context, memory, and audit data depending on configuration.

Data leaves the machine when:

- A configured AI provider receives prompts/tool context.
- Marrow Cloud is enabled for hosted model/voice/auth/sync.
- A user explicitly asks Marrow to use external services such as email, calendar, Slack, Telegram, browser websites, or cloud APIs.

Sensitive actions should be staged, previewed, approved, and verified.

## Product Principles

Marrow should be:

- Useful before it is flashy.
- Honest when context is weak.
- Fast for simple tasks and persistent for hard tasks.
- Conversational without becoming vague.
- Proactive only when the signal is strong.
- Excellent at laptop control as the wedge.
- Evidence-driven whenever it claims completion.
- Reversible where possible and approval-gated where necessary.

## Current Beta Limits

Marrow is under active development. The strongest areas are the brain/tool spine, desktop control infrastructure, eval harness, and trust model. The areas that still need hardening before a broad public launch are:

- Live long-horizon reliability across arbitrary websites and desktop apps.
- Polished review sheets and task timeline UI.
- Release signing and automatic updates.
- Memory quality at scale.
- Proactivity precision in messy real-world environments.
- Cost control for premium realtime voice/control models.
- More site-specific browser skills and regression traces.

The goal is not to claim magic. The goal is to make the machine feel meaningfully more capable every week, with proof attached.
