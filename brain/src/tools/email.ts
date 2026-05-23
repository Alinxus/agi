// Email tool: read via IMAP, send via SMTP (TLS/STARTTLS).
// Works with Gmail, Outlook, iCloud, Yahoo, and any standard provider.
// Setup in ~/.marrow/.env:
//   EMAIL_ADDRESS=you@gmail.com
//   EMAIL_PASSWORD=abcd efgh ijkl mnop  ← Gmail: myaccount.google.com/apppasswords

import * as net from "net"
import * as tls from "tls"
import type { ToolDefinition, ToolResult } from "../../../protocol/types.js"

type ProviderConfig = { imap: string; imapPort: number; smtp: string; smtpPort: number }

const PROVIDERS: Record<string, ProviderConfig> = {
  "gmail.com":      { imap: "imap.gmail.com",              imapPort: 993, smtp: "smtp.gmail.com",              smtpPort: 587 },
  "googlemail.com": { imap: "imap.gmail.com",              imapPort: 993, smtp: "smtp.gmail.com",              smtpPort: 587 },
  "outlook.com":    { imap: "outlook.office365.com",       imapPort: 993, smtp: "smtp.office365.com",          smtpPort: 587 },
  "hotmail.com":    { imap: "outlook.office365.com",       imapPort: 993, smtp: "smtp.office365.com",          smtpPort: 587 },
  "live.com":       { imap: "outlook.office365.com",       imapPort: 993, smtp: "smtp.office365.com",          smtpPort: 587 },
  "icloud.com":     { imap: "imap.mail.me.com",            imapPort: 993, smtp: "smtp.mail.me.com",            smtpPort: 587 },
  "yahoo.com":      { imap: "imap.mail.yahoo.com",         imapPort: 993, smtp: "smtp.mail.yahoo.com",         smtpPort: 465 },
}

interface EmailConfig {
  address: string
  password: string
  imap: string
  imapPort: number
  smtp: string
  smtpPort: number
}

function loadConfig(): EmailConfig | null {
  const address = process.env.EMAIL_ADDRESS?.trim() ?? ""
  const password = process.env.EMAIL_PASSWORD?.trim() ?? ""
  if (!address || !password) return null

  const domain = address.includes("@") ? (address.split("@")[1] ?? "").toLowerCase() : ""
  const provider = PROVIDERS[domain] ?? { imap: process.env.IMAP_HOST ?? "", imapPort: 993, smtp: process.env.SMTP_HOST ?? "", smtpPort: 587 }

  return {
    address,
    password,
    imap:     process.env.IMAP_HOST ?? provider.imap,
    imapPort: Number(process.env.IMAP_PORT ?? provider.imapPort),
    smtp:     process.env.SMTP_HOST ?? provider.smtp,
    smtpPort: Number(process.env.SMTP_PORT ?? provider.smtpPort),
  }
}

function notConfiguredMsg(): string {
  return (
    "[email] Not configured. Add to ~/.marrow/.env:\n" +
    "  EMAIL_ADDRESS=you@gmail.com\n" +
    "  EMAIL_PASSWORD=your_app_password\n" +
    "Gmail app passwords: myaccount.google.com/apppasswords"
  )
}

// ── Minimal IMAP reader ──────────────────────────────────────────────────────

class ImapClient {
  private socket!: tls.TLSSocket
  private buf = ""
  private tag = 0
  private resolvers: Map<string, (lines: string[]) => void> = new Map()
  private pending: string[] = []

  async connect(host: string, port: number): Promise<void> {
    return new Promise((resolve, reject) => {
      this.socket = tls.connect({ host, port, rejectUnauthorized: true }, () => resolve())
      this.socket.on("error", reject)
      this.socket.on("data", (chunk: Buffer) => {
        this.buf += chunk.toString()
        this.processBuffer()
      })
    })
  }

  private processBuffer(): void {
    const lines = this.buf.split("\r\n")
    this.buf = lines.pop() ?? ""
    for (const line of lines) {
      this.pending.push(line)
      for (const [tag, resolve] of this.resolvers) {
        if (line.startsWith(tag + " ")) {
          this.resolvers.delete(tag)
          const collected = [...this.pending]
          this.pending = []
          resolve(collected)
          break
        }
      }
    }
  }

  async cmd(command: string): Promise<string[]> {
    const tag = `A${++this.tag}`
    return new Promise((resolve, reject) => {
      this.resolvers.set(tag, resolve)
      setTimeout(() => {
        this.resolvers.delete(tag)
        reject(new Error(`IMAP timeout on: ${command}`))
      }, 15_000)
      this.socket.write(`${tag} ${command}\r\n`)
    })
  }

  async login(user: string, pass: string): Promise<void> {
    const r = await this.cmd(`LOGIN "${user}" "${pass.replace(/"/g, '\\"')}"`)
    if (!r.some(l => l.includes("OK"))) throw new Error("IMAP LOGIN failed")
  }

  async select(mailbox = "INBOX"): Promise<void> {
    await this.cmd(`SELECT "${mailbox}"`)
  }

  async search(criteria: string): Promise<number[]> {
    const r = await this.cmd(`SEARCH ${criteria}`)
    const line = r.find(l => l.startsWith("* SEARCH"))
    if (!line) return []
    return line.slice(9).trim().split(" ").filter(Boolean).map(Number)
  }

  async fetchEmail(uid: number): Promise<string> {
    const r = await this.cmd(`FETCH ${uid} (RFC822)`)
    const start = r.findIndex(l => l.includes("RFC822"))
    const end = r.findIndex((l, i) => i > start && l === ")")
    if (start < 0) return ""
    return r.slice(start + 1, end < 0 ? undefined : end).join("\r\n")
  }

  async logout(): Promise<void> {
    try { await this.cmd("LOGOUT") } catch {}
    this.socket.destroy()
  }
}

function decodeRfc2047(s: string): string {
  return s.replace(/=\?([^?]+)\?([BbQq])\?([^?]*)\?=/g, (_, charset, enc, text) => {
    try {
      if (enc.toUpperCase() === "B") return Buffer.from(text, "base64").toString(charset)
      return text.replace(/_/g, " ").replace(/=([0-9A-Fa-f]{2})/g, (_: string, h: string) =>
        String.fromCharCode(parseInt(h, 16))
      )
    } catch { return text }
  })
}

function parseEmail(raw: string): { from: string; date: string; subject: string; body: string } {
  const lines = raw.split(/\r?\n/)
  const headers: Record<string, string> = {}
  let i = 0

  while (i < lines.length && lines[i] != null && lines[i] !== "") {
    const line = lines[i] as string
    if (/^\s/.test(line) && Object.keys(headers).length) {
      const lastKey = Object.keys(headers).pop()
      if (lastKey) headers[lastKey] += " " + line.trim()
    } else {
      const idx = line.indexOf(":")
      if (idx > 0) headers[line.slice(0, idx).toLowerCase()] = line.slice(idx + 1).trim()
    }
    i++
  }

  const bodyLines = lines.slice(i + 1)
  const body = bodyLines.join("\n").slice(0, 500)

  return {
    from:    decodeRfc2047(headers.from ?? ""),
    date:    headers.date ?? "",
    subject: decodeRfc2047(headers.subject ?? "(no subject)"),
    body:    body.replace(/<[^>]+>/g, " ").trim(),
  }
}

async function emailRead(folder = "INBOX", limit = 10, unreadOnly = true): Promise<string> {
  const cfg = loadConfig()
  if (!cfg) return notConfiguredMsg()

  const client = new ImapClient()
  try {
    await client.connect(cfg.imap, cfg.imapPort)
    await client.login(cfg.address, cfg.password)
    await client.select(folder)

    const ids = await client.search(unreadOnly ? "UNSEEN" : "ALL")
    if (!ids.length) {
      await client.logout()
      return `No ${unreadOnly ? "unread " : ""}emails in ${folder}.`
    }

    const slice = ids.slice(-limit).reverse()
    const results: string[] = []

    for (const id of slice) {
      const raw = await client.fetchEmail(id)
      const { from, date, subject, body } = parseEmail(raw)
      results.push(`From: ${from}\nDate: ${date}\nSubject: ${subject}\n${body}`)
    }

    await client.logout()
    return `=== ${folder} (${results.length} messages) ===\n\n${results.join("\n\n---\n\n")}`
  } catch (e) {
    const msg = String(e)
    if (msg.includes("LOGIN failed") || msg.includes("AUTHENTICATIONFAILED")) {
      return "[email] Authentication failed. For Gmail use an App Password: myaccount.google.com/apppasswords"
    }
    return `[email] IMAP error: ${msg}`
  }
}

// ── Minimal SMTP sender ──────────────────────────────────────────────────────

async function smtpSend(cfg: EmailConfig, to: string, subject: string, body: string): Promise<void> {
  const boundary = `----=_Part_${Date.now()}`
  const message = [
    `From: ${cfg.address}`,
    `To: ${to}`,
    `Subject: ${subject}`,
    "MIME-Version: 1.0",
    `Content-Type: text/plain; charset=utf-8`,
    "",
    body,
  ].join("\r\n")

  const base64Creds = Buffer.from(`\0${cfg.address}\0${cfg.password}`).toString("base64")

  await new Promise<void>((resolve, reject) => {
    let sock: net.Socket | tls.TLSSocket

    const isSSL = cfg.smtpPort === 465

    const doSmtp = (s: net.Socket | tls.TLSSocket) => {
      sock = s
      const cmds: string[] = []
      let step = 0
      const sequence = [
        `EHLO marrow`,
        ...(isSSL ? [] : ["STARTTLS", "EHLO marrow"]),
        `AUTH PLAIN ${base64Creds}`,
        `MAIL FROM:<${cfg.address}>`,
        `RCPT TO:<${to}>`,
        `DATA`,
        `${message}\r\n.`,
        `QUIT`,
      ]

      const processLine = (line: string) => {
        if (line.startsWith("4") || line.startsWith("5")) {
          reject(new Error(`SMTP error: ${line}`))
          sock.destroy()
          return
        }
        if (line.startsWith("220 ") && step === 0) {
          sock.write(sequence[step++] + "\r\n")
          return
        }
        if (line.startsWith("220 ") && step > 0 && sequence[step - 1] === "STARTTLS") {
          const tlsSock = tls.connect({ socket: sock as net.Socket, rejectUnauthorized: true }, () => {
            doSmtp(tlsSock)
          })
          return
        }
        if ((line.startsWith("2") || line.startsWith("3")) && !line.startsWith("250-")) {
          if (step < sequence.length) {
            sock.write(sequence[step++] + "\r\n")
          } else {
            resolve()
            sock.destroy()
          }
        }
      }

      let buf = ""
      sock.on("data", (chunk: Buffer) => {
        buf += chunk.toString()
        const lines = buf.split("\r\n")
        buf = lines.pop() ?? ""
        for (const line of lines.filter(Boolean)) processLine(line)
      })
      sock.on("error", reject)
      sock.on("close", () => { if (step >= sequence.length) resolve() })
    }

    if (isSSL) {
      doSmtp(tls.connect({ host: cfg.smtp, port: cfg.smtpPort, rejectUnauthorized: true }))
    } else {
      const raw = net.createConnection({ host: cfg.smtp, port: cfg.smtpPort })
      doSmtp(raw)
    }
  })
}

async function emailSend(to: string, subject: string, body: string): Promise<string> {
  const cfg = loadConfig()
  if (!cfg) return notConfiguredMsg()
  if (!cfg.smtp) return "[email] SMTP host not configured for this provider."

  try {
    await smtpSend(cfg, to, subject, body)
    return `Email sent to ${to}.`
  } catch (e) {
    const msg = String(e)
    if (msg.includes("AUTH") || msg.includes("535")) {
      return "[email] Authentication failed. For Gmail use an App Password: myaccount.google.com/apppasswords"
    }
    return `[email] Send error: ${msg}`
  }
}

export const emailToolDefinitions: ToolDefinition[] = [
  {
    name: "email_read",
    description: "Read emails from your inbox via IMAP.",
    parameters: {
      type: "object",
      properties: {
        folder:      { type: "string", description: "Mailbox folder (default: INBOX)" },
        limit:       { type: "number", description: "Max number of emails to return (default: 10)" },
        unread_only: { type: "boolean", description: "Only show unread emails (default: true)" },
      },
      required: [],
    },
  },
  {
    name: "email_send",
    description: "Send an email via SMTP.",
    parameters: {
      type: "object",
      properties: {
        to:      { type: "string", description: "Recipient email address" },
        subject: { type: "string", description: "Email subject line" },
        body:    { type: "string", description: "Plain text email body" },
      },
      required: ["to", "subject", "body"],
    },
  },
]

export async function executeEmailTool(
  name: string,
  input: Record<string, unknown>
): Promise<ToolResult> {
  if (name === "email_read") {
    const folder     = (input.folder     as string | undefined)  ?? "INBOX"
    const limit      = (input.limit      as number | undefined)  ?? 10
    const unreadOnly = (input.unread_only as boolean | undefined) ?? true
    const result = await emailRead(folder, limit, unreadOnly)
    return { success: true, data: { emails: result } }
  }

  if (name === "email_send") {
    const result = await emailSend(
      input.to as string,
      input.subject as string,
      input.body as string,
    )
    return {
      success: !result.startsWith("[email]"),
      data: { result },
      ...(result.startsWith("[email]") ? { error: result } : {}),
    }
  }

  return { success: false, error: `Unknown email tool: ${name}` }
}
