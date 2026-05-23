---
name: "marrow-agent"
description: "Configure, extend, or work with Marrow Agent — setup, skills, sessions, cron."
tags: ["marrow", "setup", "configuration", "multi-agent"]
created: "2026-05-19"
last_used: "2026-05-19"
use_count: 0
---

# Marrow Agent

Marrow is an autonomous AI agent framework that runs in your run_shell, messaging platforms, and desktop. It supports any LLM provider (OpenAI, Anthropic, Gemini, DeepSeek, local models, and more) and runs on Linux, macOS, and Windows.

## Key Paths & Config

```
~/.marrow/.env              API keys and secrets
agi/brain/skills/           Bundled and learned skills
agi/brain/skills/.archive/  Archived skills
```

## Config (.env)

```env
# Model settings
DEFAULT_MODEL=gpt-5.4-mini     # Background tasks, skill gen, self-improver
AGENT_MODEL=gpt-5.4            # Main agent loop (heavy reasoning)

# API Keys
OPENAI_API_KEY=sk-...
ANTHROPIC_API_KEY=sk-ant-...
GEMINI_API_KEY=AIza...
DEEPSEEK_API_KEY=sk-...
OPENROUTER_API_KEY=sk-or-...
GROQ_API_KEY=gsk_...
MISTRAL_API_KEY=...

# Memory
RETAINDB_API_KEY=...
RETAINDB_BASE_URL=https://api.retaindb.com

# Server
BRAIN_PORT=7700
```

## Supported Model Providers

| Provider | Key Env Var | Example Models |
|----------|-------------|----------------|
| OpenAI | `OPENAI_API_KEY` | gpt-5.4, gpt-4o, gpt-4o-mini |
| Anthropic | `ANTHROPIC_API_KEY` | claude-opus-4-7, claude-sonnet-4-6 |
| Google | `GEMINI_API_KEY` | gemini-2.0-flash, gemini-1.5-pro |
| DeepSeek | `DEEPSEEK_API_KEY` | deepseek-chat, deepseek-coder |
| OpenRouter | `OPENROUTER_API_KEY` | openrouter/meta-llama/... |
| Groq | `GROQ_API_KEY` | groq/llama-3.3-70b-versatile |
| Mistral | `MISTRAL_API_KEY` | mistral-large-latest |
| Ollama | `OLLAMA_BASE_URL` | ollama/llama3.3, ollama/qwen2.5-coder |

## Skills System

Skills are stored in `agi/brain/skills/<slug>.md` with YAML frontmatter so clones inherit the library:

```yaml
---
name: "skill-name"
description: "One-line description"
tags: ["tag1", "tag2"]
created: "2026-05-19"
last_used: "2026-05-19"
use_count: 0
---
```

- Agent-generated skills accumulate from experience (auto-saved after 4+ distinct tools used)
- Archived skills go to `agi/brain/skills/.archive/`
- Skills are retrieved semantically based on the task at hand

## Multi-Agent Spawning

### One-Shot Mode (Background)

```bash
# Quick background task
# use send_message() or delegate_task() 'Research GRPO papers and write summary to ~/research/grpo.md'
```

### Interactive PTY Mode (via tmux)

```bash
# Start
tmux new-session -d -s agent1 -x 120 -y 40

# Send a task
sleep 5 && tmux send-keys -t agent1 'Build a FastAPI auth service' Enter

# Read output
sleep 20 && tmux capture-pane -t agent1 -p

# Exit
tmux send-keys -t agent1 '/exit' Enter && sleep 2 && tmux kill-session -t agent1
```

### Multi-Agent Coordination

```bash
# Agent A: backend
tmux new-session -d -s backend -x 120 -y 40
tmux send-keys -t backend 'Build REST API for user management' Enter

# Agent B: frontend
tmux new-session -d -s frontend -x 120 -y 40
tmux send-keys -t frontend 'Build React dashboard for user management' Enter

# Relay context between them
tmux capture-pane -t backend -p | tail -30
tmux send-keys -t frontend 'Here is the API schema from the backend agent: ...' Enter
```

## Cron Jobs (Scheduled Tasks)

Use the `cronjob` tool to schedule recurring tasks:

```
cronjob(schedule="30m", prompt="Check emails and summarize unread")
cronjob(schedule="0 9 * * *", prompt="Morning standup summary")
cronjob(schedule="every monday 9am", prompt="Weekly review")
```

## Troubleshooting

### Tool not available
1. Check if the API key is set in `~/.marrow/.env`
2. Restart the brain server after changing .env

### Model/provider issues
1. Check `~/.marrow/.env` has the right API key
2. Verify the model ID matches the provider's format

### Skills not showing
1. Check `agi/brain/skills/` for the skill file
2. Verify YAML frontmatter is valid

## Key Rules

- Config values go in `~/.marrow/.env`
- Skills belong in `agi/brain/skills/<slug>.md`
- Use `AGENT_MODEL` for main reasoning, `DEFAULT_MODEL` for background tasks
- Never break prompt caching — don't change context or tools mid-conversation
