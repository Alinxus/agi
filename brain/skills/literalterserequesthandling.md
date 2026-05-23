---
name: "literal_terse_request_handling"
description: "Handle terse direct requests literally instead of over-inferring hidden coding or planning intent; answer the literal request or ask one brief clarification question."
tags: ["conversation", "direct-commands", "terse-input", "scope-discipline"]
created: "2026-05-22"
last_used: "2026-05-22"
use_count: 0
---

# Literal terse request handling

Use this when the user sends a short or fragmentary request like "fix", "open Chrome", "no umm recite nigerias national anthem for me", or a narrow named-target instruction.

## Rule
Treat the message as a possible direct instruction first.
Do not invent a broader debugging, design, planning, or artifact task unless the user explicitly asks for one.

## Procedure
1. Read the literal wording carefully.
2. If it is a clear direct request, do that exact thing.
3. If it is ambiguous, ask one brief clarifying question.
4. If the user names a specific file, benchmark, harness, module, or runtime failure, stay on that exact target.
5. Do not redirect into broader architecture, UI, onboarding, media, or planning work unless the user explicitly changes scope.

## Examples
- "open Chrome" -> launch/focus Chrome.
- "fix" with clear immediately prior referent -> fix that exact referent.
- "no umm recite nigerias national anthem for me" -> provide the anthem, no planning detour.
- "inspect prompts.ts" -> inspect prompts.ts, not a different file.

## Failure modes to avoid
- Over-inferring hidden intent from terse wording.
- Turning a direct request into a staged plan without being asked.
- Substituting a broader diagnosis for the named target.
- Treating short user phrasing as background noise.

## Success check
The response or action matches the literal user request, with at most one crisp clarification question if truly needed.