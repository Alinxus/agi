import { getToolMetadata, getToolRisk, toolRegistry } from "../tools/index.js"

function assert(condition: boolean, message: string): void {
  if (!condition) throw new Error(message)
}

function pass(name: string): void {
  console.log(`PASS ${name}`)
}

assert(toolRegistry.all().length > 20, "registry should include the local tool catalog")
pass("registry includes catalog")

assert(getToolRisk("delete_file") === "high", "delete_file should stay high risk")
assert(getToolRisk("screenshot") === "low", "screenshot should stay low risk")
pass("risk lookup is stable")

const email = getToolMetadata("email_send")
assert(Boolean(email), "email_send metadata should exist")
assert(email?.capabilities.includes("communication") === true, "email_send should be communication-capable")
assert(email?.externalParty === true, "email_send should be marked external")
pass("communication metadata")

const file = getToolMetadata("edit_file")
assert(Boolean(file), "edit_file metadata should exist")
assert(file?.mutates === true, "edit_file should mutate")
assert(file?.verification.includes("Read the changed file") === true, "edit_file should have file verification")
pass("file mutation metadata")

assert(getToolMetadata("screenshot")?.mutates === false, "screenshot should be read-only")
assert(getToolMetadata("open_url")?.mutates === true, "open_url should change browser state")
pass("side-effect metadata")
