const WebSocket = require("ws");
const ws = new WebSocket("ws://localhost:7700");
let done = false;
ws.on("open", () => {
  ws.send(JSON.stringify({type:"user_message",payload:{text:"use computer_use to click the brain folder in the VS Code sidebar"},timestamp:Date.now(),id:"t1"}));
});
ws.on("message", (data) => {
  const msg = JSON.parse(data.toString());
  if (msg.type === "assistant_chunk") process.stdout.write(msg.payload.delta);
  if (msg.type === "assistant_done") { console.log("\n[DONE]"); done=true; ws.close(); process.exit(0); }
  if (msg.type === "error") { console.error("\nERROR:", msg.payload.message); ws.close(); process.exit(1); }
  if (msg.type === "tool_start") console.log("\n[TOOL:", msg.payload.name, "]");
  if (msg.type === "tool_done") {
    const r = msg.payload.result;
    if (r && !r.success) console.log("[FAIL]", r.error);
    else console.log("[OK]", JSON.stringify(r&&r.data||"").slice(0,80));
  }
});
ws.on("error", e => { console.error("WS:", e.message); process.exit(1); });
setTimeout(() => { console.log("TIMEOUT"); ws.close(); process.exit(1); }, 60000);
