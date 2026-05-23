export interface Env {
  DB: D1Database
  APP_ORIGIN: string
  PUBLIC_BASE_URL: string
  OPENAI_BASE_URL: string
  DEEPGRAM_BASE_URL: string
  DEFAULT_PLAN_SLUG: string
  FIREBASE_PROJECT_ID: string
  FIREBASE_WEB_API_KEY: string
  SESSION_SECRET: string
  WHOP_WEBHOOK_SECRET: string
  WHOP_API_KEY: string
  OPENAI_API_KEY: string
  DEEPGRAM_API_KEY: string
}

interface AuthContext {
  sessionId: string
  userId: string
}

const ACCESS_TOKEN_TTL_SECONDS = 60 * 60 * 24 * 7
const REFRESH_TOKEN_TTL_SECONDS = 60 * 60 * 24 * 60
const DEVICE_CODE_TTL_SECONDS = 60 * 10
const OAUTH_STATE_TTL_SECONDS = 60 * 10
const DEVICE_START_LIMIT_PER_HOUR = 10
const FIREBASE_JWKS_URL = "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com"

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url)
    try {
      if (request.method === "OPTIONS") return cors(env, new Response(null, { status: 204 }))

      if (request.method === "GET" && url.pathname === "/health") {
        return json(env, { ok: true, service: "marrow-cloud", time: new Date().toISOString() })
      }

      if (request.method === "POST" && url.pathname === "/v1/device/start") return await startDevice(request, env)
      if (request.method === "POST" && url.pathname === "/v1/device/poll") return await pollDevice(request, env)
      if (request.method === "POST" && url.pathname === "/v1/auth/firebase") return await firebaseAuth(request, env)
      if (request.method === "POST" && url.pathname === "/v1/session/refresh") return await refreshSession(request, env)
      if (request.method === "POST" && url.pathname === "/v1/session/logout") return await logout(request, env)

      if (request.method === "GET" && url.pathname === "/auth/firebase/start") return await startFirebaseDeviceAuth(request, env)
      if (request.method === "POST" && url.pathname === "/auth/firebase/complete") return await completeFirebaseDeviceAuth(request, env)
      if (request.method === "GET" && (url.pathname === "/auth/whop/start" || url.pathname === "/auth/whop/callback")) {
        throw new HttpError(410, "whop_auth_removed_use_firebase")
      }
      if (request.method === "POST" && url.pathname === "/webhooks/whop") return await whopWebhook(request, env)

      if (request.method === "GET" && url.pathname === "/v1/me") {
        const auth = await requireAuth(request, env)
        return json(env, await loadAccount(env, auth.userId))
      }

      if (request.method === "GET" && url.pathname === "/v1/entitlements") {
        const auth = await requireAuth(request, env)
        return json(env, await loadEntitlement(env, auth.userId))
      }

      if (request.method === "GET" && url.pathname === "/v1/plans") return await listPlans(env)
      if (request.method === "GET" && url.pathname === "/v1/releases") return await listReleases(request, env)

      if (request.method === "GET" && url.pathname === "/v1/usage") {
        const auth = await requireAuth(request, env)
        return json(env, await loadUsageSummary(env, auth.userId))
      }

      if (request.method === "GET" && url.pathname === "/v1/consent") {
        const auth = await requireAuth(request, env)
        return json(env, await listConsent(env, auth.userId))
      }

      if (request.method === "POST" && url.pathname === "/v1/consent") {
        const auth = await requireAuth(request, env)
        return await recordConsent(request, env, auth)
      }

      if (request.method === "POST" && url.pathname === "/v1/feedback") {
        const auth = await requireAuth(request, env)
        return await recordFeedback(request, env, auth)
      }

      if (request.method === "POST" && url.pathname === "/v1/telemetry") {
        const auth = await requireAuth(request, env)
        return await recordTelemetry(request, env, auth)
      }

      if (request.method === "POST" && url.pathname === "/v1/contributions") {
        const auth = await requireAuth(request, env)
        return await recordContribution(request, env, auth)
      }

      if (request.method === "POST" && url.pathname === "/v1/privacy-requests") {
        const auth = await requireAuth(request, env)
        return await recordPrivacyRequest(request, env, auth)
      }

      if (request.method === "POST" && url.pathname === "/v1/proxy/openai/chat/completions") {
        return await proxyOpenAI(request, env, "/chat/completions")
      }

      if (request.method === "POST" && url.pathname === "/v1/proxy/openai/responses") {
        return await proxyOpenAI(request, env, "/responses")
      }

      if (request.method === "GET" && url.pathname === "/v1/proxy/deepgram/listen") {
        return await proxyDeepgramListen(request, env)
      }

      if (request.method === "POST" && url.pathname === "/v1/proxy/deepgram/speak") {
        return await proxyDeepgramSpeak(request, env)
      }

      return json(env, { error: "not_found" }, 404)
    } catch (err) {
      const message = err instanceof HttpError ? err.message : "internal_error"
      const status = err instanceof HttpError ? err.status : 500
      return json(env, { error: message }, status)
    }
  },
}

async function startDevice(request: Request, env: Env): Promise<Response> {
  requireFirebaseWebAuthConfig(env)
  await enforceIpLimit(env, request, "device_start", DEVICE_START_LIMIT_PER_HOUR, "1 hour")
  const body = await readJson(request)
  const deviceCode = randomToken(32)
  const deviceId = crypto.randomUUID()
  const expiresAt = dateAfter(DEVICE_CODE_TTL_SECONDS)
  await env.DB.prepare(
    `INSERT INTO devices (id, device_code_hash, device_name, platform, status, expires_at)
     VALUES (?, ?, ?, ?, 'pending', ?)`
  )
    .bind(deviceId, await sha256Hex(deviceCode), text(body.device_name, "Marrow Desktop"), text(body.platform, "desktop"), expiresAt)
    .run()

  const verificationUri = `${baseUrl(env)}/auth/firebase/start?device_code=${encodeURIComponent(deviceCode)}`
  return json(env, {
    device_code: deviceCode,
    verification_uri: verificationUri,
    expires_in: DEVICE_CODE_TTL_SECONDS,
    interval: 3,
  })
}

async function pollDevice(request: Request, env: Env): Promise<Response> {
  const body = await readJson(request)
  const deviceCode = requiredString(body.device_code, "device_code")
  const row = await env.DB.prepare(
    `SELECT id, user_id, status, expires_at FROM devices WHERE device_code_hash = ?`
  )
    .bind(await sha256Hex(deviceCode))
    .first<{ id: string; user_id: string | null; status: string; expires_at: string }>()

  if (!row) throw new HttpError(404, "device_not_found")
  if (new Date(row.expires_at).getTime() < Date.now()) throw new HttpError(410, "device_expired")
  if (row.status !== "approved" || !row.user_id) {
    return json(env, { status: row.status, approved: false })
  }

  const tokens = await issueSession(env, row.user_id, row.id)
  return json(env, { status: "approved", approved: true, ...tokens })
}

async function firebaseAuth(request: Request, env: Env): Promise<Response> {
  if (!env.FIREBASE_PROJECT_ID) throw new HttpError(500, "firebase_not_configured")
  const body = await readJson(request)
  const decoded = await verifyFirebaseIdToken(env, requiredString(body.id_token, "id_token"))
  const user = await upsertUserFromFirebase(env, decoded.payload)
  await ensureDefaultEntitlement(env, user.id)

  const deviceId = optionalString(body.device_id) ?? crypto.randomUUID()
  await env.DB.prepare(
    `INSERT INTO devices (id, user_id, device_code_hash, device_name, platform, status, expires_at, approved_at)
     VALUES (?, ?, ?, ?, ?, 'approved', ?, CURRENT_TIMESTAMP)
     ON CONFLICT(id) DO UPDATE SET
       user_id = excluded.user_id,
       device_name = excluded.device_name,
       platform = excluded.platform,
       status = 'approved',
       approved_at = CURRENT_TIMESTAMP`
  )
    .bind(
      deviceId,
      user.id,
      await sha256Hex(`firebase:${deviceId}`),
      text(body.device_name, "Marrow Desktop"),
      text(body.platform, "desktop"),
      dateAfter(REFRESH_TOKEN_TTL_SECONDS)
    )
    .run()

  return json(env, { ok: true, user_id: user.id, ...await issueSession(env, user.id, deviceId) })
}

async function startFirebaseDeviceAuth(request: Request, env: Env): Promise<Response> {
  requireFirebaseWebAuthConfig(env)
  const url = new URL(request.url)
  const deviceCode = url.searchParams.get("device_code")
  if (!deviceCode) throw new HttpError(400, "missing_device_code")

  const device = await env.DB.prepare(
    `SELECT id, expires_at FROM devices WHERE device_code_hash = ?`
  )
    .bind(await sha256Hex(deviceCode))
    .first<{ id: string; expires_at: string }>()
  if (!device) throw new HttpError(404, "device_not_found")
  if (new Date(device.expires_at).getTime() < Date.now()) throw new HttpError(410, "device_expired")

  return html(firebaseDeviceAuthPage(env, deviceCode))
}

async function completeFirebaseDeviceAuth(request: Request, env: Env): Promise<Response> {
  requireFirebaseWebAuthConfig(env)
  const body = await readJson(request)
  const deviceCode = requiredString(body.device_code, "device_code")
  const idToken = requiredString(body.id_token, "id_token")

  const device = await env.DB.prepare(
    `SELECT id, expires_at FROM devices WHERE device_code_hash = ?`
  )
    .bind(await sha256Hex(deviceCode))
    .first<{ id: string; expires_at: string }>()
  if (!device) throw new HttpError(404, "device_not_found")
  if (new Date(device.expires_at).getTime() < Date.now()) throw new HttpError(410, "device_expired")

  const decoded = await verifyFirebaseIdToken(env, idToken)
  const user = await upsertUserFromFirebase(env, decoded.payload)
  await ensureDefaultEntitlement(env, user.id)
  await env.DB.prepare(
    `UPDATE devices SET user_id = ?, status = 'approved', approved_at = CURRENT_TIMESTAMP WHERE id = ?`
  )
    .bind(user.id, device.id)
    .run()

  return json(env, { ok: true })
}

async function refreshSession(request: Request, env: Env): Promise<Response> {
  const body = await readJson(request)
  const refreshToken = requiredString(body.refresh_token, "refresh_token")
  const refreshHash = await sha256Hex(refreshToken)
  const row = await env.DB.prepare(
    `SELECT id, user_id, device_id, expires_at, revoked_at FROM sessions WHERE refresh_hash = ?`
  )
    .bind(refreshHash)
    .first<{ id: string; user_id: string; device_id: string | null; expires_at: string; revoked_at: string | null }>()

  if (!row || row.revoked_at) throw new HttpError(401, "invalid_refresh_token")
  if (new Date(row.expires_at).getTime() < Date.now()) throw new HttpError(401, "refresh_token_expired")

  await env.DB.prepare(`UPDATE sessions SET revoked_at = CURRENT_TIMESTAMP WHERE id = ?`).bind(row.id).run()
  return json(env, await issueSession(env, row.user_id, row.device_id))
}

async function logout(request: Request, env: Env): Promise<Response> {
  const auth = await requireAuth(request, env)
  await env.DB.prepare(`UPDATE sessions SET revoked_at = CURRENT_TIMESTAMP WHERE id = ?`).bind(auth.sessionId).run()
  return json(env, { ok: true })
}

async function startWhopOAuth(request: Request, env: Env): Promise<Response> {
  throw new HttpError(410, "whop_auth_removed_use_firebase")
}

async function whopCallback(request: Request, env: Env): Promise<Response> {
  throw new HttpError(410, "whop_auth_removed_use_firebase")
}

function firebaseDeviceAuthPage(env: Env, deviceCode: string): string {
  const apiKey = JSON.stringify(env.FIREBASE_WEB_API_KEY)
  const code = JSON.stringify(deviceCode)
  return `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Sign in to Marrow</title>
<style>
  :root {
    color-scheme: light;
    font-family: Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    background: #f4f7fb;
    color: #172033;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    min-height: 100vh;
    display: grid;
    place-items: center;
    background: #f4f7fb;
    background-image:
      linear-gradient(rgba(47,107,255,.045) 1px, transparent 1px),
      linear-gradient(90deg, rgba(47,107,255,.045) 1px, transparent 1px),
      linear-gradient(180deg, #fbfcff 0%, #f4f7fb 62%, #eef3f8 100%);
    background-size: 32px 32px, 32px 32px, auto;
    padding: 28px;
  }
  main {
    width: min(940px, 100%);
    display: grid;
    grid-template-columns: minmax(310px, .9fr) minmax(380px, 1fr);
    background: white;
    border: 1px solid #d9e2ef;
    border-radius: 22px;
    box-shadow: 0 28px 90px rgba(23,32,51,.18);
    overflow: hidden;
  }
  .story {
    position: relative;
    min-height: 566px;
    padding: 30px;
    color: #f8fbff;
    background:
      linear-gradient(135deg, #101827 0%, #172033 56%, #24304b 100%);
    overflow: hidden;
  }
  .story::after {
    content: "";
    position: absolute;
    inset: 0;
    background-image:
      linear-gradient(rgba(255,255,255,.055) 1px, transparent 1px),
      linear-gradient(90deg, rgba(255,255,255,.045) 1px, transparent 1px);
    background-size: 28px 28px;
    mask-image: linear-gradient(180deg, rgba(0,0,0,.55), transparent 80%);
    pointer-events: none;
  }
  .brand {
    position: relative;
    z-index: 1;
    display: flex;
    align-items: center;
    gap: 10px;
    margin-bottom: 70px;
  }
  .mark {
    width: 34px;
    height: 34px;
    display: grid;
    place-items: center;
    border-radius: 11px;
    background: linear-gradient(180deg, #5b8cff, #2f6bff);
    color: white;
    font-weight: 800;
    letter-spacing: 0;
    box-shadow: 0 12px 28px rgba(47,107,255,.34);
  }
  .brand-name { font-weight: 760; font-size: 15px; }
  .badge {
    margin-left: auto;
    border: 1px solid rgba(255,255,255,.18);
    background: rgba(255,255,255,.10);
    color: #dce8ff;
    border-radius: 999px;
    padding: 5px 9px;
    font-size: 11.5px;
    font-weight: 650;
  }
  .story-copy {
    position: relative;
    z-index: 1;
    max-width: 320px;
  }
  .eyebrow {
    color: #9fb7ff;
    font-size: 12px;
    font-weight: 760;
    letter-spacing: .08em;
    text-transform: uppercase;
    margin-bottom: 12px;
  }
  h1 {
    font-size: clamp(30px, 4vw, 43px);
    line-height: 1.02;
    margin: 0 0 16px;
    letter-spacing: 0;
  }
  .story p {
    margin: 0;
    color: #c5d1e5;
    line-height: 1.55;
    font-size: 14.5px;
  }
  .status-card {
    position: relative;
    z-index: 1;
    margin-top: 48px;
    border: 1px solid rgba(255,255,255,.16);
    background: rgba(255,255,255,.08);
    border-radius: 16px;
    padding: 14px;
    backdrop-filter: blur(14px);
  }
  .status-row {
    display: grid;
    grid-template-columns: 9px 1fr auto;
    align-items: center;
    gap: 10px;
    color: #dce8ff;
    font-size: 12.5px;
    padding: 8px 2px;
  }
  .dot {
    width: 8px;
    height: 8px;
    border-radius: 99px;
    background: #34d399;
    box-shadow: 0 0 0 4px rgba(52,211,153,.12);
  }
  .status-row:nth-child(2) .dot { background: #ffb86b; box-shadow: 0 0 0 4px rgba(255,184,107,.12); }
  .status-row:nth-child(3) .dot { background: #7aa2ff; box-shadow: 0 0 0 4px rgba(122,162,255,.14); }
  .status-row strong { font-weight: 720; }
  .status-row span:last-child { color: #9fb0c9; font-size: 11.5px; }
  .panel {
    padding: 34px;
    display: flex;
    align-items: center;
  }
  .auth {
    width: 100%;
    max-width: 430px;
    margin: 0 auto;
  }
  .mobile-brand { display: none; }
  h2 {
    color: #172033;
    font-size: 26px;
    line-height: 1.15;
    margin: 0 0 8px;
    letter-spacing: 0;
  }
  .subcopy {
    margin: 0 0 22px;
    color: #637189;
    line-height: 1.5;
    font-size: 14px;
  }
  .mode-switch {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 4px;
    background: #edf2f8;
    border: 1px solid #dce5f0;
    border-radius: 12px;
    padding: 4px;
    margin-bottom: 20px;
  }
  .mode {
    border: 0;
    background: transparent;
    color: #637189;
    box-shadow: none;
    padding: 9px 10px;
    border-radius: 9px;
    font-size: 13px;
  }
  .mode.active {
    background: white;
    color: #172033;
    box-shadow: 0 8px 18px rgba(23,32,51,.08);
  }
  label { display: block; color: #56657a; font-size: 12px; font-weight: 720; margin: 14px 0 7px; }
  input {
    width: 100%;
    border: 1px solid #cfd8e6;
    border-radius: 11px;
    padding: 12px 13px;
    font: inherit;
    color: #172033;
    background: #fbfcfe;
    outline: none;
    transition: border-color .12s ease, box-shadow .12s ease, background .12s ease;
  }
  input:focus {
    border-color: #2f6bff;
    box-shadow: 0 0 0 4px rgba(47,107,255,.12);
    background: white;
  }
  .password-wrap {
    position: relative;
  }
  .password-wrap input {
    padding-right: 78px;
  }
  .reveal {
    position: absolute;
    right: 8px;
    top: 50%;
    transform: translateY(-50%);
    border: 0;
    border-radius: 8px;
    background: #eef3fb;
    color: #3f5877;
    padding: 6px 9px;
    font-size: 12px;
    font-weight: 760;
    box-shadow: none;
  }
  .reveal:active { transform: translateY(-50%); }
  .confirm-field {
    display: none;
  }
  .confirm-field.visible {
    display: block;
  }
  button {
    border: 1px solid transparent;
    border-radius: 11px;
    padding: 11px 13px;
    font: inherit;
    font-weight: 720;
    cursor: pointer;
    transition: transform .08s ease, box-shadow .12s ease, background .12s ease;
  }
  button:active { transform: translateY(1px); }
  button:disabled { cursor: default; opacity: .7; transform: none; }
  .primary {
    width: 100%;
    margin-top: 18px;
    background: #2f6bff;
    color: white;
    box-shadow: 0 14px 30px rgba(47,107,255,.25);
  }
  .primary:hover { background: #285fe6; }
  .helper {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    margin-top: 14px;
    color: #6b7890;
    font-size: 12.5px;
  }
  .link {
    appearance: none;
    background: transparent;
    border: 0;
    box-shadow: none;
    color: #2f6bff;
    padding: 0;
    font-size: 12.5px;
    font-weight: 680;
  }
  .notice {
    margin-top: 20px;
    min-height: 46px;
    border: 1px solid #dbe4f0;
    background: #f8fafd;
    border-radius: 12px;
    padding: 11px 12px;
    color: #56657a;
    font-size: 13px;
    line-height: 1.4;
  }
  .notice.ok { border-color: #b7e4c7; background: #ecfdf3; color: #166534; }
  .notice.error { border-color: #fecaca; background: #fff1f2; color: #b42318; }
  .fine-print {
    margin-top: 18px;
    color: #8792a2;
    font-size: 12px;
    line-height: 1.45;
  }
  @media (max-width: 820px) {
    body { padding: 16px; place-items: start center; }
    main { grid-template-columns: 1fr; }
    .story { display: none; }
    .panel { padding: 24px; min-height: calc(100vh - 32px); align-items: flex-start; }
    .mobile-brand {
      display: flex;
      align-items: center;
      gap: 10px;
      margin-bottom: 24px;
    }
    .mobile-brand .mark { width: 32px; height: 32px; }
  }
  @media (max-width: 460px) {
    .panel { padding: 20px; }
    h2 { font-size: 23px; }
    .helper { align-items: flex-start; flex-direction: column; }
  }
</style>
<main>
  <section class="story" aria-hidden="true">
    <div class="brand">
      <div class="mark">M</div>
      <div class="brand-name">Marrow</div>
      <div class="badge">Firebase auth</div>
    </div>
    <div class="story-copy">
      <div class="eyebrow">Desktop link</div>
      <h1>Bring Marrow Cloud to this machine.</h1>
      <p>Hosted models and voice turn on after sign-in. Your local memory and conversations stay local unless you choose cloud sync.</p>
    </div>
    <div class="status-card">
      <div class="status-row"><span class="dot"></span><strong>Authentication</strong><span>Firebase</span></div>
      <div class="status-row"><span class="dot"></span><strong>Billing</strong><span>Whop</span></div>
      <div class="status-row"><span class="dot"></span><strong>Desktop session</strong><span>10 min</span></div>
    </div>
  </section>
  <section class="panel">
    <form class="auth" id="authForm">
      <div class="mobile-brand">
        <div class="mark">M</div>
        <div class="brand-name">Marrow</div>
      </div>
      <h2 id="formTitle">Sign in to Marrow</h2>
      <p class="subcopy" id="formCopy">Connect this desktop to Marrow Cloud with your Firebase account.</p>
      <div class="mode-switch" role="tablist" aria-label="Authentication mode">
        <button class="mode active" id="signIn" type="button">Sign in</button>
        <button class="mode" id="create" type="button">Create account</button>
      </div>
      <label for="email">Email</label>
      <input id="email" type="email" autocomplete="email" required autofocus>
      <label for="password">Password</label>
      <div class="password-wrap">
        <input id="password" type="password" autocomplete="current-password" minlength="6" required>
        <button class="reveal" id="togglePassword" type="button" aria-controls="password" aria-pressed="false">Show</button>
      </div>
      <div class="confirm-field" id="confirmField">
        <label for="confirmPassword">Confirm password</label>
        <div class="password-wrap">
          <input id="confirmPassword" type="password" autocomplete="new-password" minlength="6">
          <button class="reveal" id="toggleConfirmPassword" type="button" aria-controls="confirmPassword" aria-pressed="false">Show</button>
        </div>
      </div>
      <button class="primary" id="continueButton" type="submit">Continue</button>
      <div class="helper">
        <span>Use the account you want attached to Marrow Cloud.</span>
        <button class="link" id="reset" type="button">Reset password</button>
      </div>
      <div id="status" class="notice">Waiting for sign-in.</div>
      <div class="fine-print">Whop manages billing only. This page never receives your provider keys or local Marrow data.</div>
    </form>
  </section>
</main>
<script>
const apiKey = ${apiKey};
const deviceCode = ${code};
const status = document.getElementById("status");
const email = document.getElementById("email");
const password = document.getElementById("password");
const confirmPassword = document.getElementById("confirmPassword");
const confirmField = document.getElementById("confirmField");
const signInMode = document.getElementById("signIn");
const createMode = document.getElementById("create");
const continueButton = document.getElementById("continueButton");
const resetButton = document.getElementById("reset");
const togglePassword = document.getElementById("togglePassword");
const toggleConfirmPassword = document.getElementById("toggleConfirmPassword");
const formTitle = document.getElementById("formTitle");
const formCopy = document.getElementById("formCopy");
const buttons = [signInMode, createMode, continueButton, resetButton];
let connected = false;
let mode = "signin";

function setStatus(message, kind) {
  status.textContent = message;
  status.className = "notice" + (kind ? " " + kind : "");
}

function setBusy(busy) {
  buttons.forEach((button) => button.disabled = busy);
}

function setMode(nextMode) {
  if (connected) return;
  mode = nextMode;
  const creating = mode === "create";
  signInMode.classList.toggle("active", !creating);
  createMode.classList.toggle("active", creating);
  formTitle.textContent = creating ? "Create your Marrow account" : "Sign in to Marrow";
  formCopy.textContent = creating
    ? "Create the Firebase account that will connect this desktop to Marrow Cloud."
    : "Connect this desktop to Marrow Cloud with your Firebase account.";
  continueButton.textContent = creating ? "Create account and connect" : "Sign in and connect";
  password.autocomplete = creating ? "new-password" : "current-password";
  confirmField.classList.toggle("visible", creating);
  confirmPassword.required = creating;
  setStatus(creating ? "Choose an email and password to create your Marrow account." : "Waiting for sign-in.");
}

function setPasswordVisible(input, button, visible) {
  input.type = visible ? "text" : "password";
  button.textContent = visible ? "Hide" : "Show";
  button.setAttribute("aria-pressed", visible ? "true" : "false");
}

function togglePasswordVisible(input, button) {
  setPasswordVisible(input, button, input.type === "password");
  input.focus();
}

function cleanFirebaseMessage(message) {
  const raw = String(message || "Firebase sign-in failed");
  const code = raw.toUpperCase();
  if (code.includes("INVALID_LOGIN_CREDENTIALS") || code.includes("INVALID_PASSWORD")) {
    return "No matching email and password were found. Try Create account or Reset password.";
  }
  if (code.includes("EMAIL_EXISTS")) {
    return "An account already exists for this email. Use Sign in or Reset password.";
  }
  if (code.includes("EMAIL_NOT_FOUND")) {
    return "No account exists for this email yet. Use Create account.";
  }
  if (code.includes("WEAK_PASSWORD")) {
    return "Use a stronger password with at least 6 characters.";
  }
  if (code.includes("OPERATION_NOT_ALLOWED")) {
    return "Email/password sign-in is not enabled for this Firebase project.";
  }
  if (code.includes("TOO_MANY_ATTEMPTS")) {
    return "Too many attempts. Wait a moment, then try again.";
  }
  return raw
    .replace(/^auth\\//, "")
    .replaceAll("_", " ")
    .replaceAll("-", " ")
    .toLowerCase();
}

function validateEmail() {
  email.value = email.value.trim();
  if (!email.value || !email.checkValidity()) {
    email.focus();
    throw new Error("enter a valid email address");
  }
}

function validatePassword() {
  if (!password.value || password.value.length < 6) {
    password.focus();
    throw new Error("password must be at least 6 characters");
  }
  if (mode === "create" && password.value !== confirmPassword.value) {
    confirmPassword.focus();
    throw new Error("passwords do not match");
  }
}

async function firebaseAuth(path) {
  validateEmail();
  validatePassword();
  setStatus(path === "accounts:signUp" ? "Creating your Marrow account..." : "Signing in to Marrow Cloud...");
  const res = await fetch("https://identitytoolkit.googleapis.com/v1/" + path + "?key=" + encodeURIComponent(apiKey), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: email.value.trim(), password: password.value, returnSecureToken: true })
  });
  const data = await res.json();
  if (!res.ok || !data.idToken) {
    const message = data && data.error && data.error.message ? data.error.message : "Firebase sign-in failed";
    throw new Error(cleanFirebaseMessage(message));
  }
  return data.idToken;
}

async function complete(idToken) {
  setStatus("Connecting this desktop to Marrow...");
  const res = await fetch("/auth/firebase/complete", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ device_code: deviceCode, id_token: idToken })
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.ok) throw new Error(data.error || "Marrow connection failed");
  connected = true;
  setStatus("Marrow is connected. You can close this tab.", "ok");
}

async function run(path) {
  if (connected) return;
  setBusy(true);
  try {
    path = path || (mode === "create" ? "accounts:signUp" : "accounts:signInWithPassword");
    const idToken = await firebaseAuth(path);
    await complete(idToken);
  } catch (err) {
    setStatus(err instanceof Error ? err.message : String(err), "error");
  } finally {
    if (!connected) setBusy(false);
  }
}

async function resetPassword() {
  if (connected) return;
  setBusy(true);
  try {
    validateEmail();
    setStatus("Sending password reset email...");
    const res = await fetch("https://identitytoolkit.googleapis.com/v1/accounts:sendOobCode?key=" + encodeURIComponent(apiKey), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ requestType: "PASSWORD_RESET", email: email.value.trim() })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(cleanFirebaseMessage(data && data.error && data.error.message));
    setStatus("Password reset email sent.", "ok");
  } catch (err) {
    setStatus(err instanceof Error ? err.message : String(err), "error");
  } finally {
    setBusy(false);
  }
}

signInMode.addEventListener("click", () => setMode("signin"));
createMode.addEventListener("click", () => setMode("create"));
resetButton.addEventListener("click", resetPassword);
togglePassword.addEventListener("click", () => togglePasswordVisible(password, togglePassword));
toggleConfirmPassword.addEventListener("click", () => togglePasswordVisible(confirmPassword, toggleConfirmPassword));
document.getElementById("authForm").addEventListener("submit", (event) => {
  event.preventDefault();
  run();
});
</script>
</html>`
}

async function whopWebhook(request: Request, env: Env): Promise<Response> {
  const raw = await request.text()
  await verifyWhopWebhook(request, env, raw)
  const event = JSON.parse(raw) as Record<string, unknown>
  const eventId = String(event.id ?? event.event_id ?? crypto.randomUUID())
  const eventType = String(event.type ?? event.event ?? "unknown")

  await env.DB.prepare(
    `INSERT OR IGNORE INTO whop_events (id, event_type, payload_json) VALUES (?, ?, ?)`
  )
    .bind(eventId, eventType, raw)
    .run()

  try {
    await processWhopEvent(env, event)
    await env.DB.prepare(`UPDATE whop_events SET processed_at = CURRENT_TIMESTAMP WHERE id = ?`).bind(eventId).run()
  } catch (err) {
    await env.DB.prepare(`UPDATE whop_events SET error = ? WHERE id = ?`).bind(String(err), eventId).run()
    throw err
  }

  return json(env, { ok: true })
}

async function proxyOpenAI(request: Request, env: Env, path: string): Promise<Response> {
  const auth = await requireAuth(request, env)
  const entitlement = await loadEntitlement(env, auth.userId)
  if (!entitlement.hosted_model_enabled || entitlement.status !== "active") {
    throw new HttpError(402, "hosted_model_not_enabled")
  }
  await enforceDailyRequestLimit(env, auth.userId, entitlement.daily_requests)
  await enforceMonthlyUsageLimit(env, auth.userId, entitlement)

  const bodyText = await request.text()
  let parsed: Record<string, unknown> = {}
  try {
    parsed = bodyText ? (JSON.parse(bodyText) as Record<string, unknown>) : {}
  } catch {
    throw new HttpError(400, "invalid_json")
  }

  const upstream = await fetch(`${env.OPENAI_BASE_URL}${path}`, {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${env.OPENAI_API_KEY}`,
      "Content-Type": "application/json",
    },
    body: bodyText,
  })

  const contentType = upstream.headers.get("content-type") ?? "application/json"
  if (contentType.includes("text/event-stream")) {
    await recordUsage(env, {
      userId: auth.userId,
      sessionId: auth.sessionId,
      eventType: upstream.ok ? "openai_proxy_stream" : "openai_proxy_error",
      provider: "openai",
      model: String(parsed.model ?? ""),
      metadata: { status: upstream.status, streamed: true },
    })
    const headers = new Headers(upstream.headers)
    headers.set("access-control-allow-origin", env.APP_ORIGIN || "*")
    headers.set("cache-control", "no-store")
    return new Response(upstream.body, { status: upstream.status, statusText: upstream.statusText, headers })
  }

  const responseText = await upstream.text()
  if (contentType.includes("application/json")) {
    await recordOpenAIUsage(env, auth.userId, auth.sessionId, parsed, responseText, upstream.ok)
  } else {
    await recordUsage(env, {
      userId: auth.userId,
      sessionId: auth.sessionId,
      eventType: upstream.ok ? "openai_proxy_stream" : "openai_proxy_error",
      provider: "openai",
      model: String(parsed.model ?? ""),
      metadata: { status: upstream.status },
    })
  }

  return cors(env, new Response(responseText, {
    status: upstream.status,
    headers: { "content-type": contentType },
  }))
}

async function proxyDeepgramListen(request: Request, env: Env): Promise<Response> {
  if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
    throw new HttpError(426, "websocket_required")
  }
  const auth = await requireAuth(request, env)
  const entitlement = await requireHostedEntitlement(env, auth.userId)
  await enforceDailyRequestLimit(env, auth.userId, entitlement.daily_requests)
  await recordUsage(env, {
    userId: auth.userId,
    sessionId: auth.sessionId,
    eventType: "deepgram_stt_session",
    provider: "deepgram",
    model: new URL(request.url).searchParams.get("model") ?? "",
    metadata: { transport: "websocket" },
  })

  const pair = new WebSocketPair()
  const client = pair[0]
  const server = pair[1]
  server.accept()

  const upstreamUrl = deepgramListenUrl(request, env)
  const upstream = new WebSocket(upstreamUrl, ["token", env.DEEPGRAM_API_KEY])
  const pending: Array<string | ArrayBuffer> = []

  upstream.addEventListener("open", () => {
    while (pending.length && upstream.readyState === WebSocket.OPEN) {
      upstream.send(pending.shift()!)
    }
  })
  upstream.addEventListener("message", (event) => {
    if (server.readyState === WebSocket.OPEN) server.send(event.data)
  })
  upstream.addEventListener("close", (event) => {
    if (server.readyState === WebSocket.OPEN) server.close(event.code || 1000, event.reason)
  })
  upstream.addEventListener("error", () => {
    if (server.readyState === WebSocket.OPEN) server.close(1011, "deepgram_upstream_error")
  })

  server.addEventListener("message", (event) => {
    const data = event.data
    if (upstream.readyState === WebSocket.OPEN) {
      upstream.send(data)
    } else if (typeof data === "string" || data instanceof ArrayBuffer) {
      pending.push(data)
    }
  })
  server.addEventListener("close", () => {
    try { upstream.close() } catch { /* ignore */ }
  })
  server.addEventListener("error", () => {
    try { upstream.close() } catch { /* ignore */ }
  })

  return new Response(null, { status: 101, webSocket: client })
}

async function proxyDeepgramSpeak(request: Request, env: Env): Promise<Response> {
  const auth = await requireAuth(request, env)
  const entitlement = await requireHostedEntitlement(env, auth.userId)
  await enforceDailyRequestLimit(env, auth.userId, entitlement.daily_requests)
  const url = new URL(request.url)
  const model = url.searchParams.get("model") || "aura-2-luna-en"
  const bodyText = await request.text()
  let textLength = 0
  try {
    const parsed = bodyText ? JSON.parse(bodyText) as Record<string, unknown> : {}
    textLength = typeof parsed.text === "string" ? parsed.text.length : 0
  } catch {
    throw new HttpError(400, "invalid_json")
  }
  if (textLength <= 0) throw new HttpError(400, "missing_text")
  if (textLength > 4000) throw new HttpError(400, "text_too_long")

  const upstreamUrl = new URL(`${deepgramBaseUrl(env)}/v1/speak`)
  upstreamUrl.searchParams.set("model", model)
  upstreamUrl.searchParams.set("mip_opt_out", "true")
  const upstream = await fetch(upstreamUrl.toString(), {
    method: "POST",
    headers: {
      "Authorization": `Token ${env.DEEPGRAM_API_KEY}`,
      "Content-Type": "application/json",
    },
    body: bodyText,
  })
  const audio = await upstream.arrayBuffer()
  await recordUsage(env, {
    userId: auth.userId,
    sessionId: auth.sessionId,
    eventType: upstream.ok ? "deepgram_tts" : "deepgram_error",
    provider: "deepgram",
    model,
    inputTokens: textLength,
    metadata: { status: upstream.status, text_chars: textLength },
  })
  return cors(env, new Response(audio, {
    status: upstream.status,
    headers: { "content-type": upstream.headers.get("content-type") ?? "audio/mpeg" },
  }))
}

async function listPlans(env: Env): Promise<Response> {
  const { results } = await env.DB.prepare(
    `SELECT slug, name, monthly_price_cents, hosted_model_enabled,
            monthly_model_credit_cents, monthly_input_tokens, monthly_output_tokens, daily_requests
     FROM plans
     ORDER BY monthly_price_cents ASC`
  ).all()
  return json(env, { plans: results ?? [] })
}

async function listReleases(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url)
  const channel = url.searchParams.get("channel") || "stable"
  const platform = url.searchParams.get("platform")
  const query = platform
    ? env.DB.prepare(
      `SELECT id, channel_slug, platform, version, artifact_url, sha256, notes,
              min_supported_version, rollout_percent, created_at, published_at
       FROM app_releases
       WHERE channel_slug = ? AND platform = ? AND published_at IS NOT NULL
       ORDER BY datetime(published_at) DESC, datetime(created_at) DESC
       LIMIT 10`
    ).bind(channel, platform)
    : env.DB.prepare(
      `SELECT id, channel_slug, platform, version, artifact_url, sha256, notes,
              min_supported_version, rollout_percent, created_at, published_at
       FROM app_releases
       WHERE channel_slug = ? AND published_at IS NOT NULL
       ORDER BY datetime(published_at) DESC, datetime(created_at) DESC
       LIMIT 10`
    ).bind(channel)
  const { results } = await query.all()
  return json(env, { releases: results ?? [] })
}

async function listConsent(env: Env, userId: string): Promise<Record<string, unknown>> {
  const { results } = await env.DB.prepare(
    `SELECT id, consent_type, status, policy_version, source, created_at, revoked_at, metadata_json
     FROM consent_records
     WHERE user_id = ?
     ORDER BY datetime(created_at) DESC`
  )
    .bind(userId)
    .all()
  return { consent: results ?? [] }
}

async function recordConsent(request: Request, env: Env, auth: AuthContext): Promise<Response> {
  const body = await readJson(request)
  const consentType = requiredString(body.consent_type, "consent_type")
  const status = text(body.status, "granted")
  if (!["granted", "denied", "revoked"].includes(status)) throw new HttpError(400, "invalid_consent_status")
  const id = crypto.randomUUID()
  await env.DB.prepare(
    `INSERT INTO consent_records
     (id, user_id, consent_type, status, policy_version, source, revoked_at, metadata_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(
      id,
      auth.userId,
      consentType,
      status,
      optionalString(body.policy_version),
      text(body.source, "settings"),
      status === "revoked" ? new Date().toISOString() : null,
      jsonMetadata(body.metadata)
    )
    .run()
  return json(env, { ok: true, id }, 201)
}

async function recordFeedback(request: Request, env: Env, auth: AuthContext): Promise<Response> {
  const body = await readJson(request)
  const rating = optionalInteger(body.rating)
  if (rating !== null && (rating < 1 || rating > 5)) throw new HttpError(400, "invalid_rating")
  const id = crypto.randomUUID()
  await env.DB.prepare(
    `INSERT INTO feedback_events
     (id, user_id, conversation_id, message_id, task_id, rating, failure_type, correction, metadata_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(
      id,
      auth.userId,
      optionalString(body.conversation_id),
      optionalString(body.message_id),
      optionalString(body.task_id),
      rating,
      optionalString(body.failure_type),
      optionalString(body.correction),
      jsonMetadata(body.metadata)
    )
    .run()
  return json(env, { ok: true, id }, 201)
}

async function recordTelemetry(request: Request, env: Env, auth: AuthContext): Promise<Response> {
  const body = await readJson(request)
  const id = crypto.randomUUID()
  const metadata = sanitizeTelemetryMetadata(asRecord(body.metadata) ?? {})
  await env.DB.prepare(
    `INSERT INTO client_events
     (id, user_id, session_id, event_name, severity, platform, app_version, metadata_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(
      id,
      auth.userId,
      auth.sessionId,
      requiredString(body.event_name, "event_name"),
      text(body.severity, "info"),
      optionalString(body.platform),
      optionalString(body.app_version),
      JSON.stringify(metadata)
    )
    .run()
  return json(env, { ok: true, id }, 201)
}

async function recordContribution(request: Request, env: Env, auth: AuthContext): Promise<Response> {
  const body = await readJson(request)
  const consent = await findTrainingConsent(env, auth.userId, optionalString(body.consent_id))
  const id = crypto.randomUUID()
  await env.DB.prepare(
    `INSERT INTO data_contributions
     (id, user_id, consent_id, source_type, source_id, raw_ref, redacted_ref, status, metadata_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(
      id,
      auth.userId,
      consent.id,
      requiredString(body.source_type, "source_type"),
      optionalString(body.source_id),
      optionalString(body.raw_ref),
      optionalString(body.redacted_ref),
      text(body.status, "pending_redaction"),
      jsonMetadata(body.metadata)
    )
    .run()
  return json(env, { ok: true, id, status: "pending_redaction" }, 201)
}

async function recordPrivacyRequest(request: Request, env: Env, auth: AuthContext): Promise<Response> {
  const body = await readJson(request)
  const requestType = requiredString(body.request_type, "request_type")
  if (!["export", "delete", "correct", "revoke_consent"].includes(requestType)) {
    throw new HttpError(400, "invalid_privacy_request_type")
  }
  const id = crypto.randomUUID()
  await env.DB.prepare(
    `INSERT INTO privacy_requests (id, user_id, request_type, details_json)
     VALUES (?, ?, ?, ?)`
  )
    .bind(id, auth.userId, requestType, jsonMetadata(body.details ?? body.metadata))
    .run()
  return json(env, { ok: true, id, status: "open" }, 201)
}

async function findTrainingConsent(env: Env, userId: string, consentId: string | null): Promise<{ id: string }> {
  if (consentId) {
    const row = await env.DB.prepare(
      `SELECT id FROM consent_records
       WHERE id = ? AND user_id = ? AND status = 'granted' AND revoked_at IS NULL`
    )
      .bind(consentId, userId)
      .first<{ id: string }>()
    if (!row) throw new HttpError(403, "training_consent_not_granted")
    return row
  }

  const row = await env.DB.prepare(
    `SELECT id FROM consent_records
     WHERE user_id = ?
       AND consent_type IN ('training', 'training_data', 'model_improvement')
       AND status = 'granted'
       AND revoked_at IS NULL
     ORDER BY datetime(created_at) DESC
     LIMIT 1`
  )
    .bind(userId)
    .first<{ id: string }>()
  if (!row) throw new HttpError(403, "training_consent_not_granted")
  return row
}

async function requireAuth(request: Request, env: Env): Promise<AuthContext> {
  const header = request.headers.get("authorization") ?? ""
  const match = /^Bearer\s+(.+)$/i.exec(header)
  if (!match) throw new HttpError(401, "missing_bearer_token")
  const tokenHash = await sha256Hex(match[1])
  const row = await env.DB.prepare(
    `SELECT id, user_id, expires_at, revoked_at FROM sessions WHERE token_hash = ?`
  )
    .bind(tokenHash)
    .first<{ id: string; user_id: string; expires_at: string; revoked_at: string | null }>()
  if (!row || row.revoked_at) throw new HttpError(401, "invalid_token")
  if (new Date(row.expires_at).getTime() < Date.now()) throw new HttpError(401, "token_expired")
  await env.DB.prepare(`UPDATE sessions SET last_seen_at = CURRENT_TIMESTAMP WHERE id = ?`).bind(row.id).run()
  return { sessionId: row.id, userId: row.user_id }
}

async function issueSession(env: Env, userId: string, deviceId: string | null): Promise<Record<string, unknown>> {
  const accessToken = `mrow_${randomToken(36)}`
  const refreshToken = `mrrf_${randomToken(40)}`
  await env.DB.prepare(
    `INSERT INTO sessions (id, user_id, device_id, token_hash, refresh_hash, expires_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  )
    .bind(
      crypto.randomUUID(),
      userId,
      deviceId,
      await sha256Hex(accessToken),
      await sha256Hex(refreshToken),
      dateAfter(REFRESH_TOKEN_TTL_SECONDS)
    )
    .run()
  return {
    access_token: accessToken,
    refresh_token: refreshToken,
    token_type: "Bearer",
    expires_in: ACCESS_TOKEN_TTL_SECONDS,
  }
}

function requireFirebaseWebAuthConfig(env: Env): void {
  if (!configuredSecret(env.FIREBASE_PROJECT_ID) || !configuredSecret(env.FIREBASE_WEB_API_KEY)) {
    throw new HttpError(503, "firebase_web_auth_not_configured")
  }
}

function configuredSecret(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.trim().toLowerCase() !== "undefined"
}

async function verifyFirebaseIdToken(
  env: Env,
  token: string
): Promise<{ header: Record<string, unknown>; payload: Record<string, unknown> }> {
  const parts = token.split(".")
  if (parts.length !== 3) throw new HttpError(401, "invalid_firebase_token")
  const header = parseJwtPart(parts[0])
  const payload = parseJwtPart(parts[1])
  if (header.alg !== "RS256") throw new HttpError(401, "invalid_firebase_alg")
  if (payload.aud !== env.FIREBASE_PROJECT_ID) throw new HttpError(401, "invalid_firebase_audience")
  if (payload.iss !== `https://securetoken.google.com/${env.FIREBASE_PROJECT_ID}`) {
    throw new HttpError(401, "invalid_firebase_issuer")
  }
  if (typeof payload.sub !== "string" || !payload.sub) throw new HttpError(401, "invalid_firebase_subject")
  const exp = Number(payload.exp ?? 0)
  if (!Number.isFinite(exp) || exp * 1000 <= Date.now()) throw new HttpError(401, "firebase_token_expired")

  const kid = requiredString(header.kid, "firebase_kid")
  const jwks = await fetch(FIREBASE_JWKS_URL, { cf: { cacheTtl: 3600, cacheEverything: true } }).then((res) => res.json()) as {
    keys?: JsonWebKey[]
  }
  const key = (jwks.keys ?? []).find((item) => (item as JsonWebKey & { kid?: string }).kid === kid)
  if (!key) throw new HttpError(401, "firebase_key_not_found")
  const cryptoKey = await crypto.subtle.importKey(
    "jwk",
    key,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["verify"]
  )
  const verified = await crypto.subtle.verify(
    "RSASSA-PKCS1-v1_5",
    cryptoKey,
    base64UrlToBytes(parts[2]),
    new TextEncoder().encode(`${parts[0]}.${parts[1]}`)
  )
  if (!verified) throw new HttpError(401, "invalid_firebase_signature")
  return { header, payload }
}

function parseJwtPart(value: string): Record<string, unknown> {
  try {
    return JSON.parse(new TextDecoder().decode(base64UrlToBytes(value))) as Record<string, unknown>
  } catch {
    throw new HttpError(401, "invalid_jwt_payload")
  }
}

function base64UrlToBytes(value: string): Uint8Array {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/")
  const padded = normalized.padEnd(normalized.length + (4 - normalized.length % 4) % 4, "=")
  const binary = atob(padded)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}

async function upsertUserFromFirebase(env: Env, payload: Record<string, unknown>): Promise<{ id: string }> {
  const firebaseUid = requiredString(payload.sub, "firebase_uid")
  const existing = await env.DB.prepare(`SELECT id FROM users WHERE firebase_uid = ?`).bind(firebaseUid).first<{ id: string }>()
  const email = optionalString(payload.email)
  const name = optionalString(payload.name)
  const avatarUrl = optionalString(payload.picture)
  if (existing) {
    await env.DB.prepare(
      `UPDATE users
       SET email = COALESCE(?, email),
           name = COALESCE(?, name),
           avatar_url = COALESCE(?, avatar_url),
           auth_provider = 'firebase',
           updated_at = CURRENT_TIMESTAMP
       WHERE id = ?`
    )
      .bind(email, name, avatarUrl, existing.id)
      .run()
    return existing
  }

  const id = crypto.randomUUID()
  await env.DB.prepare(
    `INSERT INTO users (id, email, firebase_uid, name, avatar_url, auth_provider)
     VALUES (?, ?, ?, ?, ?, 'firebase')`
  )
    .bind(id, email, firebaseUid, name, avatarUrl)
    .run()
  return { id }
}

async function ensureDefaultEntitlement(env: Env, userId: string): Promise<void> {
  await env.DB.prepare(
    `INSERT OR IGNORE INTO entitlements (user_id, plan_slug, status) VALUES (?, ?, 'active')`
  )
    .bind(userId, env.DEFAULT_PLAN_SLUG || "free")
    .run()
}

async function processWhopEvent(env: Env, event: Record<string, unknown>): Promise<void> {
  const data = asRecord(event.data) ?? asRecord(event.payload) ?? event
  const whopUserId = String(data.user_id ?? data.whop_user_id ?? data.member_id ?? data.customer_id ?? "")
  const email = optionalString(data.email ?? data.customer_email ?? data.user_email)
  if (!whopUserId && !email) return

  const user = whopUserId
    ? await env.DB.prepare(`SELECT id FROM users WHERE whop_user_id = ?`).bind(whopUserId).first<{ id: string }>()
    : null
  const emailUser = !user && email
    ? await env.DB.prepare(`SELECT id FROM users WHERE lower(email) = lower(?)`).bind(email).first<{ id: string }>()
    : null
  const matchedUser = user ?? emailUser
  if (!matchedUser) return
  if (whopUserId) {
    await env.DB.prepare(
      `UPDATE users SET whop_user_id = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND whop_user_id IS NULL`
    )
      .bind(whopUserId, matchedUser.id)
      .run()
  }

  const productId = optionalString(data.product_id ?? data.access_pass_id)
  const planId = optionalString(data.plan_id ?? data.membership_plan_id)
  const membershipId = optionalString(data.membership_id ?? data.id)
  const plan = await findPlanForWhop(env, productId, planId)
  const status = whopStatusToEntitlementStatus(String(data.status ?? event.type ?? event.event ?? ""))

  await env.DB.prepare(
    `INSERT INTO entitlements (user_id, plan_slug, status, whop_membership_id, whop_product_id, whop_plan_id, current_period_end, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
     ON CONFLICT(user_id) DO UPDATE SET
       plan_slug = excluded.plan_slug,
       status = excluded.status,
       whop_membership_id = excluded.whop_membership_id,
       whop_product_id = excluded.whop_product_id,
       whop_plan_id = excluded.whop_plan_id,
       current_period_end = excluded.current_period_end,
       updated_at = CURRENT_TIMESTAMP`
  )
    .bind(matchedUser.id, plan, status, membershipId, productId, planId, optionalString(data.current_period_end ?? data.renewal_at ?? data.expires_at))
    .run()
}

async function findPlanForWhop(env: Env, productId: string | null, planId: string | null): Promise<string> {
  if (planId) {
    const row = await env.DB.prepare(`SELECT slug FROM plans WHERE whop_plan_id = ?`).bind(planId).first<{ slug: string }>()
    if (row) return row.slug
  }
  if (productId) {
    const row = await env.DB.prepare(`SELECT slug FROM plans WHERE whop_product_id = ?`).bind(productId).first<{ slug: string }>()
    if (row) return row.slug
  }
  return env.DEFAULT_PLAN_SLUG || "free"
}

function whopStatusToEntitlementStatus(value: string): string {
  const v = value.toLowerCase()
  if (v.includes("cancel") || v.includes("expire") || v.includes("delete") || v.includes("fail")) return "inactive"
  if (v.includes("active") || v.includes("paid") || v.includes("joined") || v.includes("created")) return "active"
  return "active"
}

async function loadAccount(env: Env, userId: string): Promise<Record<string, unknown>> {
  const user = await env.DB.prepare(
    `SELECT id, email, firebase_uid, whop_user_id, auth_provider, name, avatar_url, created_at FROM users WHERE id = ?`
  )
    .bind(userId)
    .first<Record<string, unknown>>()
  if (!user) throw new HttpError(404, "user_not_found")
  return { user, entitlement: await loadEntitlement(env, userId) }
}

async function loadEntitlement(env: Env, userId: string): Promise<Record<string, unknown>> {
  const row = await env.DB.prepare(
    `SELECT entitlements.user_id, entitlements.plan_slug, entitlements.status, entitlements.current_period_end,
            plans.name, plans.hosted_model_enabled, plans.monthly_model_credit_cents,
            plans.monthly_input_tokens, plans.monthly_output_tokens, plans.daily_requests
     FROM entitlements
     JOIN plans ON plans.slug = entitlements.plan_slug
     WHERE entitlements.user_id = ?`
  )
    .bind(userId)
    .first<Record<string, unknown>>()
  if (row) return row

  await ensureDefaultEntitlement(env, userId)
  return loadEntitlement(env, userId)
}

async function requireHostedEntitlement(env: Env, userId: string): Promise<Record<string, unknown>> {
  const entitlement = await loadEntitlement(env, userId)
  if (!entitlement.hosted_model_enabled || entitlement.status !== "active") {
    throw new HttpError(402, "hosted_provider_not_enabled")
  }
  if (!env.DEEPGRAM_API_KEY) throw new HttpError(500, "deepgram_not_configured")
  return entitlement
}

async function loadUsageSummary(env: Env, userId: string): Promise<Record<string, unknown>> {
  const monthly = await env.DB.prepare(
    `SELECT
       COALESCE(SUM(input_tokens), 0) AS input_tokens,
       COALESCE(SUM(output_tokens), 0) AS output_tokens,
       COALESCE(SUM(estimated_cost_cents), 0) AS estimated_cost_cents,
       COUNT(*) AS requests
     FROM usage_events
     WHERE user_id = ?
       AND event_type LIKE 'openai_proxy%'
       AND created_at >= datetime('now', 'start of month')`
  )
    .bind(userId)
    .first<Record<string, unknown>>()

  const daily = await env.DB.prepare(
    `SELECT COUNT(*) AS requests
     FROM usage_events
     WHERE user_id = ?
       AND event_type LIKE 'openai_proxy%'
       AND created_at >= datetime('now', '-1 day')`
  )
    .bind(userId)
    .first<Record<string, unknown>>()

  return {
    month: monthly ?? { input_tokens: 0, output_tokens: 0, estimated_cost_cents: 0, requests: 0 },
    day: daily ?? { requests: 0 },
    entitlement: await loadEntitlement(env, userId),
  }
}

async function enforceDailyRequestLimit(env: Env, userId: string, dailyLimitRaw: unknown): Promise<void> {
  const dailyLimit = Number(dailyLimitRaw)
  if (!Number.isFinite(dailyLimit) || dailyLimit <= 0) return
  const row = await env.DB.prepare(
    `SELECT COUNT(*) AS count FROM usage_events
     WHERE user_id = ? AND event_type LIKE 'openai_proxy%' AND created_at >= datetime('now', '-1 day')`
  )
    .bind(userId)
    .first<{ count: number }>()
  if ((row?.count ?? 0) >= dailyLimit) throw new HttpError(429, "daily_request_limit_reached")
}

async function enforceMonthlyUsageLimit(env: Env, userId: string, entitlement: Record<string, unknown>): Promise<void> {
  const inputLimit = Number(entitlement.monthly_input_tokens ?? 0)
  const outputLimit = Number(entitlement.monthly_output_tokens ?? 0)
  const creditLimit = Number(entitlement.monthly_model_credit_cents ?? 0)
  if (inputLimit <= 0 && outputLimit <= 0 && creditLimit <= 0) return

  const row = await env.DB.prepare(
    `SELECT
       COALESCE(SUM(input_tokens), 0) AS input_tokens,
       COALESCE(SUM(output_tokens), 0) AS output_tokens,
       COALESCE(SUM(estimated_cost_cents), 0) AS estimated_cost_cents
     FROM usage_events
     WHERE user_id = ?
       AND event_type LIKE 'openai_proxy%'
       AND created_at >= datetime('now', 'start of month')`
  )
    .bind(userId)
    .first<{ input_tokens: number; output_tokens: number; estimated_cost_cents: number }>()

  if (inputLimit > 0 && (row?.input_tokens ?? 0) >= inputLimit) {
    throw new HttpError(429, "monthly_input_token_limit_reached")
  }
  if (outputLimit > 0 && (row?.output_tokens ?? 0) >= outputLimit) {
    throw new HttpError(429, "monthly_output_token_limit_reached")
  }
  if (creditLimit > 0 && (row?.estimated_cost_cents ?? 0) >= creditLimit) {
    throw new HttpError(429, "monthly_model_credit_limit_reached")
  }
}

async function enforceIpLimit(
  env: Env,
  request: Request,
  eventType: string,
  limit: number,
  windowSql: "1 hour" | "1 day"
): Promise<void> {
  const ip = request.headers.get("cf-connecting-ip") ?? request.headers.get("x-forwarded-for") ?? "unknown"
  const ipHash = await sha256Hex(ip)
  const row = await env.DB.prepare(
    `SELECT COUNT(*) AS count FROM rate_limit_events
     WHERE subject_hash = ?
       AND event_type = ?
       AND created_at >= datetime('now', ?)`
  )
    .bind(ipHash, eventType, `-${windowSql}`)
    .first<{ count: number }>()
  if ((row?.count ?? 0) >= limit) throw new HttpError(429, `${eventType}_rate_limited`)
  await env.DB.prepare(
    `INSERT INTO rate_limit_events (id, subject_hash, event_type) VALUES (?, ?, ?)`
  )
    .bind(crypto.randomUUID(), ipHash, eventType)
    .run()
}

async function recordOpenAIUsage(
  env: Env,
  userId: string,
  sessionId: string,
  requestBody: Record<string, unknown>,
  responseText: string,
  ok: boolean
): Promise<void> {
  let inputTokens = 0
  let outputTokens = 0
  const metadata: Record<string, unknown> = { ok }
  try {
    const data = JSON.parse(responseText) as Record<string, unknown>
    const usage = asRecord(data.usage)
    inputTokens = Number(usage?.prompt_tokens ?? usage?.input_tokens ?? 0)
    outputTokens = Number(usage?.completion_tokens ?? usage?.output_tokens ?? 0)
    metadata.id = data.id
  } catch {
    metadata.parse_error = true
  }
  await recordUsage(env, {
    userId,
    sessionId,
    eventType: ok ? "openai_proxy" : "openai_proxy_error",
    provider: "openai",
    model: String(requestBody.model ?? ""),
    inputTokens,
    outputTokens,
    metadata,
  })
}

async function recordUsage(env: Env, input: {
  userId: string
  sessionId?: string
  eventType: string
  provider?: string
  model?: string
  inputTokens?: number
  outputTokens?: number
  metadata?: Record<string, unknown>
}): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO usage_events
     (id, user_id, session_id, event_type, provider, model, input_tokens, output_tokens, estimated_cost_cents, metadata_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(
      crypto.randomUUID(),
      input.userId,
      input.sessionId ?? null,
      input.eventType,
      input.provider ?? null,
      input.model ?? null,
      input.inputTokens ?? 0,
      input.outputTokens ?? 0,
      0,
      JSON.stringify(input.metadata ?? {})
    )
    .run()
}

async function verifyWhopWebhook(request: Request, env: Env, raw: string): Promise<void> {
  if (!env.WHOP_WEBHOOK_SECRET) return
  const standardId = request.headers.get("webhook-id")
  const standardTimestamp = request.headers.get("webhook-timestamp")
  const standardSignature = request.headers.get("webhook-signature")

  if (standardId && standardTimestamp && standardSignature) {
    const timestampMs = Number(standardTimestamp) * 1000
    if (!Number.isFinite(timestampMs) || Math.abs(Date.now() - timestampMs) > 5 * 60_000) {
      throw new HttpError(401, "stale_webhook_signature")
    }
    const signedPayload = `${standardId}.${standardTimestamp}.${raw}`
    const expected = await hmacBase64(env.WHOP_WEBHOOK_SECRET, signedPayload)
    const signatures = standardSignature
      .split(" ")
      .flatMap((part) => part.split(","))
      .map((part) => part.trim())
      .filter(Boolean)
    if (signatures.some((sig) => sig !== "v1" && constantTimeEqual(sig, expected))) return
    throw new HttpError(401, "invalid_webhook_signature")
  }

  const legacySignature =
    request.headers.get("whop-signature") ??
    request.headers.get("x-whop-signature")
  if (!legacySignature) throw new HttpError(401, "missing_webhook_signature")
  const expectedHex = await hmacHex(env.WHOP_WEBHOOK_SECRET, raw)
  const normalized = legacySignature.replace(/^sha256=/, "")
  if (!constantTimeEqual(expectedHex, normalized)) throw new HttpError(401, "invalid_webhook_signature")
}

async function readJson(request: Request): Promise<Record<string, unknown>> {
  try {
    const data = await request.json()
    if (!data || typeof data !== "object" || Array.isArray(data)) return {}
    return data as Record<string, unknown>
  } catch {
    return {}
  }
}

function json(env: Env, value: unknown, status = 200): Response {
  return cors(env, new Response(JSON.stringify(value, null, 2), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  }))
}

function html(value: string, status = 200): Response {
  return new Response(value, {
    status,
    headers: { "content-type": "text/html; charset=utf-8" },
  })
}

function cors(env: Env, response: Response): Response {
  const headers = new Headers(response.headers)
  headers.set("access-control-allow-origin", env.APP_ORIGIN || "*")
  headers.set("access-control-allow-methods", "GET,POST,OPTIONS")
  headers.set("access-control-allow-headers", "authorization,content-type")
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers })
}

function baseUrl(env: Env): string {
  return (env.PUBLIC_BASE_URL || "").replace(/\/$/, "")
}

function deepgramBaseUrl(env: Env): string {
  return (env.DEEPGRAM_BASE_URL || "https://api.deepgram.com").replace(/\/$/, "")
}

function deepgramListenUrl(request: Request, env: Env): string {
  const incoming = new URL(request.url)
  const base = deepgramBaseUrl(env).replace(/^http/, "ws")
  const upstream = new URL(`${base}/v1/listen`)
  const allowed = new Set([
    "model",
    "language",
    "smart_format",
    "interim_results",
    "endpointing",
    "vad_events",
    "encoding",
    "sample_rate",
    "channels",
  ])
  for (const [key, value] of incoming.searchParams) {
    if (allowed.has(key)) upstream.searchParams.set(key, value)
  }
  upstream.searchParams.set("mip_opt_out", "true")
  return upstream.toString()
}

function dateAfter(seconds: number): string {
  return new Date(Date.now() + seconds * 1000).toISOString()
}

function randomToken(bytes: number): string {
  const data = new Uint8Array(bytes)
  crypto.getRandomValues(data)
  return btoa(String.fromCharCode(...data)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "")
}

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))
  return hex(digest)
}

async function hmacHex(secret: string, value: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  )
  return hex(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(value)))
}

async function hmacBase64(secret: string, value: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  )
  const bytes = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(value)))
  return btoa(String.fromCharCode(...bytes))
}

function hex(buffer: ArrayBuffer): string {
  return [...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, "0")).join("")
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

function text(value: unknown, fallback: string): string {
  return typeof value === "string" && value.trim() ? value.trim() : fallback
}

function optionalString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null
}

function optionalInteger(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null
  const number = Number(value)
  if (!Number.isInteger(number)) throw new HttpError(400, "invalid_integer")
  return number
}

function requiredString(value: unknown, key: string): string {
  if (typeof value !== "string" || !value.trim()) throw new HttpError(400, `missing_${key}`)
  return value.trim()
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null
}

function jsonMetadata(value: unknown): string {
  return JSON.stringify(asRecord(value) ?? {})
}

function sanitizeTelemetryMetadata(metadata: Record<string, unknown>): Record<string, unknown> {
  const blocked = new Set([
    "content",
    "message",
    "prompt",
    "response",
    "screenshot",
    "ocr",
    "clipboard",
    "file_content",
    "email_body",
    "password",
    "token",
    "api_key",
    "secret",
  ])
  const cleaned: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(metadata)) {
    const normalized = key.toLowerCase()
    if ([...blocked].some((part) => normalized.includes(part))) continue
    if (typeof value === "string") {
      cleaned[key] = value.length > 500 ? `${value.slice(0, 500)}...` : value
    } else if (typeof value === "number" || typeof value === "boolean" || value === null) {
      cleaned[key] = value
    }
  }
  return cleaned
}

class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message)
  }
}
