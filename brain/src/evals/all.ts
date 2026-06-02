// Run the local regression harness in one command.
// Run with: npm run eval:all

import { spawnSync } from "child_process"

const commands = [
  ["run", "check"],
  ["run", "eval:replay"],
  ["run", "eval:task-runtime"],
  ["run", "eval:autonomy"],
  ["run", "eval:intent"],
  ["run", "eval:reasoning"],
  ["run", "eval:prompts"],
  ["run", "eval:tooling"],
  ["run", "eval:memory"],
  ["run", "eval:personal-memory"],
  ["run", "eval:scene"],
  ["run", "eval:perception"],
  ["run", "eval:context"],
  ["run", "eval:interaction"],
  ["run", "eval:feedback"],
  ["run", "eval:quick-actions"],
  ["run", "eval:skills"],
  ["run", "eval:procedural-learning"],
  ["run", "eval:conversation-brain"],
  ["run", "eval:turn-router"],
  ["run", "eval:tool-registry"],
  ["run", "eval:tool-runner"],
  ["run", "eval:tool-evidence"],
  ["run", "eval:task-runtime-directive"],
  ["run", "eval:proactivity-controller"],
  ["run", "eval:proactivity-arbiter"],
  ["run", "eval:voice-controller"],
  ["run", "eval:voice-output"],
  ["run", "eval:voice"],
  ["run", "eval:proactivity"],
  ["run", "eval:life"],
  ["run", "eval:multi-agent"],
  ["run", "eval:browse-cli"],
  ["run", "eval:browser-use"],
  ["run", "eval:operator"],
  ["run", "build"],
  ["run", "scorecard"],
]

for (const args of commands) {
  const label = `npm ${args.join(" ")}`
  console.log(`\n=== ${label} ===`)
  const result = process.platform === "win32"
    ? spawnSync("cmd.exe", ["/d", "/s", "/c", label], { stdio: "inherit", shell: false })
    : spawnSync("npm", args, {
    stdio: "inherit",
    shell: false,
  })
  if (result.error) console.error(result.error.message)
  if (result.status !== 0) {
    console.error(`\nFAILED: ${label}`)
    process.exit(result.status ?? 1)
  }
}

console.log("\nAll Marrow evals passed.")
