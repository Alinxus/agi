import { WebSocket } from "ws"
const ws = new WebSocket("ws://localhost:7700")
const sid = "test-browser-" + Date.now()
let done = false

ws.on("open", () => {
  console.log("[CONNECTED]")
  ws.send(JSON.stringify({ type: "user_message", payload: { text: "use browser_use to go to example.com and tell me the main heading" }, sessionId: sid }))
})

ws.on("message", (data) => {
  const msg = JSON.parse(data.toString())
  if (msg.type === "chunk") process.stdout.write(msg.payload?.delta || "")
  if (msg.type === "tool_start") console.log("\n[TOOL]", msg.payload?.name)
  if (msg.type === "tool_done") console.log("\n[RESULT]", JSON.stringify(msg.payload?.result).slice(0, 300))
  if (msg.type === "done") { done = true; console.log("\n[DONE]"); ws.close() }
})

ws.on("error", e => console.error("WS ERROR:", e.message))
setTimeout(() => { if (!done) { console.log("\n[TIMEOUT]"); ws.close() } }, 120000)
