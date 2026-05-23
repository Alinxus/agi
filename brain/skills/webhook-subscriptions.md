---
name: "webhook-subscriptions"
description: "Event-driven automation in Marrow: cron jobs, delegate tasks, and message triggers."
tags: ["webhook", "events", "automation", "cron", "notifications"]
created: "2026-05-19"
last_used: "2026-05-19"
use_count: 0
---

# Event-Driven Automation

Marrow does not have a webhook platform or CLI gateway. Event-driven work is handled via cron jobs, delegate tasks, and message listeners.

## Cron jobs

Schedule recurring tasks with `cronjob()`:

```
cronjob(action="create", schedule="30m", task="Check email and summarize unread messages")
cronjob(action="list")
cronjob(action="delete", id="<id>")
```

Schedule formats: `"30m"`, `"1h"`, `"daily at 9am"`, cron expressions like `"0 9 * * 1-5"`

## Delegating background tasks

For one-off async work:

```
delegate_task("Monitor the build and notify me when it completes", context="CI URL: ...")
```

## Sending notifications

Push a message to the user:

```
send_message("telegram", "Build completed successfully")
```

## Polling external state

For watching external services (CI, APIs, queues):

```python
# Example: check build status every 5 minutes
cronjob(action="create", schedule="5m", task="Check https://ci.example.com/builds/latest — if completed, send_message me the result and delete this cron")
```

## Notes

- Hermes had a webhook gateway (`marrow gateway`, `marrow webhook subscribe`). This does not exist in Marrow.
- For receiving external webhooks, run a local HTTP server via `run_shell("npx http-server ...")` or expose via ngrok.
- Use `cronjob()` for all time-based triggers.
- Use `send_message()` for all notifications.
