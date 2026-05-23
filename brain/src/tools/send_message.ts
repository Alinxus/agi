// Send message tool - deliver messages through configured channels.
import type { ToolDefinition, ToolResult } from "../../../protocol/types.js"
import { platform } from "node:process"

export const sendMessageToolDefinitions: ToolDefinition[] = [
  {
    name: "send_message",
    description: "Send a message through a delivery channel. Supported channels: toast (native desktop notification on macOS/Windows), email (requires SMTP config), webhook (POST to URL), telegram (requires TELEGRAM_BOT_TOKEN + chat_id), slack (requires SLACK_WEBHOOK_URL).",
    parameters: {
      type: "object",
      properties: {
        channel: { type: "string", enum: ["toast", "email", "webhook", "telegram", "slack"], description: "Delivery channel" },
        body: { type: "string", description: "Message body" },
        subject: { type: "string", description: "Subject/title (optional for most channels)" },
        to: { type: "string", description: "Recipient (email address, webhook URL, or Telegram chat_id)" },
      },
      required: ["channel", "body"],
    },
  },
]

export async function executeSendMessageTool(_name: string, input: Record<string, unknown>): Promise<ToolResult> {
  const channel = input["channel"] as string
  const body = input["body"] as string
  if (!body) return { success: false, error: "send_message requires 'body'" }

  if (channel === "toast") {
    const title = (input["subject"] as string) || "Marrow"
    const { execSync } = await import("child_process")
    try {
      if (platform === "darwin") {
        const script = `display notification ${appleScriptString(body)} with title ${appleScriptString(title)}`
        execSync("osascript -e " + shellQuote(script), { timeout: 10_000 })
      } else if (platform === "win32") {
        const ps = `[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null; $notifier = [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('Marrow'); $doc = [Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime]::New(); $doc.LoadXml('<toast><visual><binding template=\"ToastText02\"><text id=\"1\">${title.replace(/"/g, "'")}</text><text id=\"2\">${body.replace(/"/g, "'")}</text></binding></visual></toast>'); $toast = [Windows.UI.Notifications.ToastNotification]::new($doc); $notifier.Show($toast)`
        execSync(`powershell -Command "${ps}"`, { timeout: 10_000 })
      } else {
        execSync(`notify-send ${shellQuote(title)} ${shellQuote(body)}`, { timeout: 10_000 })
      }
      return { success: true, data: { channel: "toast", delivered: true } }
    } catch (e) { return { success: false, error: "Toast failed: " + String(e) } }
  }

  if (channel === "webhook") {
    const url = (input["to"] as string) || process.env.MARROW_WEBHOOK_URL
    if (!url) return { success: false, error: "webhook channel requires 'to' (URL) or MARROW_WEBHOOK_URL env var" }
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: body, subject: input["subject"] }),
        signal: AbortSignal.timeout(15_000),
      })
      return { success: res.ok, data: { channel: "webhook", status: res.status } }
    } catch (e) { return { success: false, error: "Webhook failed: " + String(e) } }
  }

  if (channel === "telegram") {
    const token = process.env.TELEGRAM_BOT_TOKEN
    const chatId = (input["to"] as string) || process.env.TELEGRAM_CHAT_ID
    if (!token) return { success: false, error: "TELEGRAM_BOT_TOKEN not set" }
    if (!chatId) return { success: false, error: "telegram channel requires 'to' (chat_id) or TELEGRAM_CHAT_ID env var" }
    try {
      const text = input["subject"] ? `*${input["subject"]}*\n\n${body}` : body
      const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chat_id: chatId, text, parse_mode: "Markdown" }),
        signal: AbortSignal.timeout(15_000),
      })
      const data = (await res.json()) as { ok: boolean; description?: string }
      return data.ok ? { success: true, data: { channel: "telegram", delivered: true } } : { success: false, error: data.description ?? "Telegram API error" }
    } catch (e) { return { success: false, error: "Telegram failed: " + String(e) } }
  }

  if (channel === "slack") {
    const webhookUrl = (input["to"] as string) || process.env.SLACK_WEBHOOK_URL
    if (!webhookUrl) return { success: false, error: "slack channel requires 'to' (webhook URL) or SLACK_WEBHOOK_URL env var" }
    try {
      const text = input["subject"] ? `*${input["subject"]}*\n${body}` : body
      const res = await fetch(webhookUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text }),
        signal: AbortSignal.timeout(15_000),
      })
      return { success: res.ok, data: { channel: "slack", status: res.status } }
    } catch (e) { return { success: false, error: "Slack failed: " + String(e) } }
  }

  if (channel === "email") {
    return { success: false, error: "Email channel requires SMTP configuration. Not yet implemented." }
  }

  return { success: false, error: `Unknown channel: ${channel}` }
}

function appleScriptString(s: string): string {
  return `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`
}

function shellQuote(s: string): string {
  if (platform === "win32") return `"${s.replace(/"/g, '\\"')}"`
  return `'${s.replace(/'/g, "'\\''")}'`
}
