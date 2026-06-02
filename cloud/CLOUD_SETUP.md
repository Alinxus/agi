Marrow Cloud setup
==================

This is the Cloudflare-native control plane for Marrow:

- Firebase Auth token exchange for login
- Whop billing/webhook ingestion
- D1 users/devices/sessions/plans/entitlements/usage
- D1 product data for conversations, tasks, tool runs, memory, skills, workflows, integrations, feedback, consent, and releases
- Hosted OpenAI proxy for Marrow Cloud
- Hosted Deepgram voice proxy for Marrow Cloud
- Hybrid mode support: users can still use BYOK/Ollama locally

Initial choices
---------------

- Owner email: alameencodes@gmail.com
- Auth: Firebase
- Billing: Whop only
- Infra: Cloudflare Workers + D1
- First hosted provider: OpenAI
- First hosted voice provider: Deepgram
- Firebase project id: `marrow-8d91e`
- Pricing seed:
  - free: hosted starter
  - starter: $19/mo
  - pro: $49/mo
  - team: $99/mo
- Deployed worker:
  `https://marrow-cloud.alameencodes.workers.dev`
- D1 database:
  `marrow_cloud` / `97a415b9-2964-4803-95a0-1dbdf49148e0`

Create Cloudflare resources
---------------------------

```bash
cd agi/cloud
npm install
npx wrangler login
npx wrangler d1 create marrow_cloud
```

Copy the returned D1 database id into `wrangler.toml`.

Current deployment already created:

```text
database_name = "marrow_cloud"
database_id = "97a415b9-2964-4803-95a0-1dbdf49148e0"
worker_url = "https://marrow-cloud.alameencodes.workers.dev"
```

Add secrets
-----------

```bash
npx wrangler secret put SESSION_SECRET
npx wrangler secret put FIREBASE_WEB_API_KEY
npx wrangler secret put WHOP_WEBHOOK_SECRET
npx wrangler secret put WHOP_API_KEY
npx wrangler secret put OPENAI_API_KEY
npx wrangler secret put DEEPGRAM_API_KEY
```

Already uploaded:

- `SESSION_SECRET`
- `OPENAI_API_KEY`
- `DEEPGRAM_API_KEY`

Still needed before Whop login works:

- Nothing. Whop is not used for login.

Still needed before Firebase desktop login works:

- `FIREBASE_WEB_API_KEY`

Whop billing/webhook secrets:

- `WHOP_WEBHOOK_SECRET`
- `WHOP_API_KEY`

Firebase config:

- `FIREBASE_PROJECT_ID` is set in `wrangler.toml`.
- `FIREBASE_WEB_API_KEY` is a client identifier used by the Worker-hosted
  Firebase sign-in page. It is not a server secret, but keep it out of
  screenshots/logs where possible.

Run migrations and seed plans
-----------------------------

```bash
npm run db:migrate
npm run db:seed
```

Deploy
------

```bash
npm run deploy
```

Whop configuration
------------------

Use your deployed Worker URL for:

- Webhook URL:
  `https://<your-worker-or-api-domain>/webhooks/whop`

After Whop product/plan ids exist, update `plans.whop_product_id` and
`plans.whop_plan_id` in D1 so webhooks map to the correct Marrow plan.

Firebase desktop login flow
---------------------------

1. Desktop calls `POST /v1/device/start`.
2. Worker creates a pending device and returns a Firebase verification URL.
3. User signs in on the Worker-hosted Firebase page.
4. Browser posts the Firebase ID token to `POST /auth/firebase/complete`.
5. Worker verifies the token against Firebase secure token keys.
6. Desktop polls `POST /v1/device/poll`.
7. Worker returns Marrow Cloud access/refresh tokens.
8. Desktop stores `MARROW_CLOUD_TOKEN` and `MARROW_CLOUD_REFRESH_TOKEN`.

Whop billing flow
-----------------

Whop is used for billing entitlement updates, not primary auth:

1. User signs up/logs in through Firebase.
2. User purchases through Whop.
3. Whop posts to `POST /webhooks/whop`.
4. Worker verifies the webhook.
5. Worker maps the Whop event to an existing Marrow user by Whop user id or email.
6. Worker updates `entitlements`.

Removed Whop login flow
-----------------------

Whop is billing only. `/auth/whop/start` and `/auth/whop/callback` must not be
used for sign-in.

Free plan behavior
------------------

Free users are active by default after sign-in. The free plan includes a small
hosted starter allowance so a normal MSI install can work without user-provided
provider keys:

- hosted model proxy: enabled
- hosted voice proxy: enabled
- device/session/account APIs: enabled
- `/v1/plans`, `/v1/me`, `/v1/entitlements`, `/v1/usage`: enabled

Seeded hosted limits:

| Plan | Hosted | Model credit | Input tokens/mo | Output tokens/mo | Model req/day | Voice chars/mo | Voice req/day |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| free | yes | 300 cents | 2,000,000 | 250,000 | 100 | 25,000 | 60 |
| starter | yes | 1,200 cents | 2,000,000 | 300,000 | 500 | 250,000 | 500 |
| pro | yes | 3,500 cents | 10,000,000 | 1,500,000 | 2,000 | 1,000,000 | 2,000 |
| team | yes | 8,000 cents | 25,000,000 | 4,000,000 | 8,000 | 3,000,000 | 8,000 |

Paid Whop entitlements raise the hosted limits.

Hosted model tiers:

- Free users are routed to `gpt-4o-mini` by default. The free tier may also use
  `gpt-4o` for hosted calls when explicitly requested.
- Paid users are routed to `gpt-5.4` for hosted Marrow Cloud calls.
- The Worker returns `hosted_model_tier`, `hosted_model_default`, and
  `hosted_model_allowed` from `/v1/entitlements`, and adds
  `x-marrow-hosted-model` / `x-marrow-hosted-model-tier` headers on hosted model
  proxy responses.

Rate limiting
-------------

Current limits are enforced in Worker/D1:

- `POST /v1/device/start`: 10 per IP per hour.
- Hosted model proxy: daily request caps by plan.
- Hosted model proxy: monthly input token, output token, and credit caps by plan.
- Hosted voice proxy: daily voice request and monthly TTS character caps by plan.
- Usage is recorded in `usage_events`.

Later, we can add Cloudflare edge Rate Limiting bindings/WAF rules in front of
these app-level limits for extra abuse protection.

Database map
------------

Auth, billing, and access:

- `users`
- `devices`
- `sessions`
- `oauth_states`
- `plans`
- `entitlements`
- `whop_events`
- `usage_events`
- `rate_limit_events`

Actual Marrow functionality:

- `organizations`
- `organization_members`
- `user_preferences`
- `app_installations`
- `client_events`
- `conversations`
- `messages`
- `tool_runs`
- `tasks`
- `task_steps`
- `memory_items`
- `skills`
- `skill_installs`
- `workflow_templates`
- `workflow_runs`
- `integration_accounts`
- `notifications`
- `release_channels`
- `app_releases`

Privacy, feedback, and opt-in learning:

- `consent_records`
- `data_contributions`
- `feedback_events`
- `redaction_runs`
- `eval_examples`
- `eval_runs`
- `model_improvement_queue`
- `privacy_requests`
- `audit_events`

Important policy: training/improvement data must be opt-in. The API will reject
`POST /v1/contributions` unless the user has a granted `training`,
`training_data`, or `model_improvement` consent record.

Product data APIs
-----------------

Public:

- `GET /v1/plans`
- `GET /v1/releases?platform=windows&channel=stable`
- Release rows are generated by the desktop packaging scripts as
  `*.release.sql`; see `docs/RELEASE_DISTRIBUTION.md`.

Authenticated:

- `GET /v1/me`
- `GET /v1/entitlements`
- `GET /v1/usage`
- `GET /v1/consent`
- `POST /v1/consent`
- `POST /v1/feedback`
- `POST /v1/telemetry`
- `POST /v1/contributions`
- `POST /v1/privacy-requests`

Telemetry is on by default for Marrow-owned operational events: app version,
platform, feature usage, crash/error classes, latency, and tool success/failure
counts. The telemetry endpoint strips obvious private-content keys such as
prompts, responses, screenshots, OCR, clipboard, file contents, email bodies,
tokens, API keys, passwords, and secrets.

Training, memory sync, conversation sync, screenshots, file contents, and raw
tool traces are not telemetry. They require explicit user consent and must go
through the contribution/privacy pipeline.

Default desktop data policy:

- Memory: `MARROW_MEMORY_SYNC=local`
- Conversations/messages: `MARROW_CONVERSATION_SYNC=local`
- Training contribution: `MARROW_TRAINING_OPT_IN=0`
- Operational telemetry: `MARROW_TELEMETRY=1`

Cloud unavailable behavior:

- Desktop should continue in local/BYOK mode if Marrow Cloud is unavailable.
- Fully no-auth/free mode uses local providers such as Ollama.
- Centrally managed OpenAI/Deepgram require a Marrow Cloud token so API keys are
  not exposed as an unauthenticated public proxy.

Suggested consent payload:

```json
{
  "consent_type": "training_data",
  "status": "granted",
  "policy_version": "2026-05-22",
  "source": "settings"
}
```

Suggested feedback payload:

```json
{
  "rating": 2,
  "failure_type": "did_not_execute",
  "correction": "The assistant described the action but never opened the app."
}
```

Hosted model flow
-----------------

Desktop sends OpenAI-compatible calls to:

`POST /v1/proxy/openai/chat/completions`

with:

`Authorization: Bearer <marrow-cloud-access-token>`

The Worker checks entitlement, rate limits, proxies to OpenAI using the server-side
OpenAI key, and records usage.

Hosted voice flow
-----------------

Desktop voice can also use Marrow Cloud instead of asking each user for a
Deepgram key:

- `GET /v1/proxy/deepgram/listen?...` is a WebSocket proxy for realtime STT.
- `POST /v1/proxy/deepgram/speak?model=aura-2-luna-en` proxies Deepgram TTS
  through Marrow Cloud.

The Worker checks entitlement, rate limits, uses the server-side Deepgram key,
records usage, and sends `mip_opt_out=true` for Deepgram voice calls.
