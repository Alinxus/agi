---
name: "sync-agents-md-with-runtime"
description: "Inspect AGENTS.md against runtime behavior and minimally update repo guidance to match."
tags: ["docs", "workflow", "typescript", "vscode", "git"]
created: "2026-05-22"
last_used: "2026-05-22"
use_count: 0
---

# Sync AGENTS.md with Runtime Behavior

Use this skill when the repo guidance in `AGENTS.md` may be stale or mismatched with the actual VS Code/session runtime.

## Goal
Identify only real mismatches between documented agent workflow instructions and the live runtime, then update `AGENTS.md` with the smallest reversible change set.

## Inputs
- `AGENTS.md`
- Current repo files that define runtime behavior, especially:
  - `brain/src/agent/perception.ts`
  - `brain/src/server.ts`
  - `brain/README.md`
- Current VS Code session behavior and terminal behavior

## Procedure

### 1) Read the documented workflow first
Inspect `AGENTS.md` for:
- repo layout assumptions
- agent workflow steps
- command expectations
- any stated runtime constraints
- any file paths or module names that look authoritative

### 2) Inspect the runtime sources of truth
Check the files that define actual behavior:
- `brain/src/agent/perception.ts`
- `brain/src/server.ts`
- `brain/README.md`

Also inspect the current repo tree if the docs mention a narrower or older structure.

### 3) Compare docs to runtime
Look for mismatches such as:
- documented paths that no longer exist
- missing runtime domains or modules in the docs
- workflow steps that differ from actual terminal/VS Code behavior
- outdated assumptions about how the agent should inspect or modify files
- commands or checks that are no longer valid

Only keep mismatches that are real and observable. Ignore speculative cleanup.

### 4) Minimize the change
When updating `AGENTS.md`:
- change only the lines needed to match runtime
- preserve existing structure and wording where possible
- avoid broad refactors or style-only edits
- keep edits reversible and easy to review

### 5) Verify the change
Run the repo’s existing validation if available, typically a TypeScript check or similar lightweight verification.
If verification is blocked, note exactly what prevented diff confirmation.

## Suggested command pattern
Use the repo’s existing tools, but keep the workflow lightweight:
- inspect files with read/search tools
- compare against the live session behavior
- edit only `AGENTS.md`
- run the smallest useful validation command

## Pitfalls
- Do not rewrite repo guidance based on assumptions from a partial file read.
- Do not expand the docs to describe every runtime detail unless the mismatch requires it.
- Do not make unrelated cleanup changes while fixing workflow drift.
- Do not treat a larger repo tree as a problem unless `AGENTS.md` explicitly claims a smaller shape.

## Example outcome
If `AGENTS.md` says the repo only contains a small `brain/src/` subset, but runtime files show additional active domains, update the docs to reflect the actual structure without changing unrelated guidance.

## Success criteria
- `AGENTS.md` matches the current runtime behavior
- changes are minimal and reversible
- validation is run or the blocker is clearly reported