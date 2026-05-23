// Profile template invariants.
// Run with: npm run eval:profiles

import { listProfileTemplates } from "../memory/profiles.js"

const templates = listProfileTemplates()
const byId = new Map(templates.map((t) => [t.templateId, t]))
const startupTemplates = templates.filter((t) => t.templateId.includes("founder") || t.templateId.includes("startup") || t.templateId.includes("investor"))
const personalTemplates = templates.filter((t) =>
  t.templateId.includes("personal") ||
  t.templateId.includes("relationship") ||
  t.templateId.includes("late-night") ||
  t.templateId.includes("distraction") ||
  t.templateId.includes("break-recovery") ||
  t.templateId.includes("digital-declutter")
)
const weakTemplates = startupTemplates.filter((t) =>
  (t.triggers?.length ?? 0) < 3 ||
  (t.instructions?.length ?? 0) < 4 ||
  (t.playbooks?.length ?? 0) < 3 ||
  (t.artifacts?.length ?? 0) < 1 ||
  (t.metrics?.length ?? 0) < 1 ||
  (t.boundaries?.length ?? 0) < 2
)
const weakPersonalTemplates = personalTemplates.filter((t) =>
  (t.triggers?.length ?? 0) < 3 ||
  (t.instructions?.length ?? 0) < 4 ||
  (t.playbooks?.length ?? 0) < 3 ||
  (t.artifacts?.length ?? 0) < 1 ||
  (t.metrics?.length ?? 0) < 1 ||
  (t.boundaries?.length ?? 0) < 2
)

const checks = [
  {
    name: "startup-template-pack-size",
    ok: templates.length >= 26,
  },
  {
    name: "startup-templates-have-operational-depth",
    ok: weakTemplates.length === 0,
  },
  {
    name: "personal-templates-have-operational-depth",
    ok: personalTemplates.length >= 6 && weakPersonalTemplates.length === 0,
  },
  {
    name: "startup-founder-template",
    ok:
      byId.has("startup-founder") &&
      (byId.get("startup-founder")?.triggers?.join(" ").toLowerCase().includes("fuzzy intent") ?? false) &&
      (byId.get("startup-founder")?.instructions?.length ?? 0) >= 4 &&
      (byId.get("startup-founder")?.playbooks?.length ?? 0) >= 2,
  },
  {
    name: "startup-gtm-template",
    ok:
      byId.has("startup-gtm") &&
      byId.get("startup-gtm")?.summary?.toLowerCase().includes("gtm") &&
      (byId.get("startup-gtm")?.instructions?.join(" ").toLowerCase().includes("score them by speed to learning") ?? false) &&
      (byId.get("startup-gtm")?.artifacts?.join(" ").toLowerCase().includes("icp brief") ?? false) &&
      (byId.get("startup-gtm")?.metrics?.join(" ").toLowerCase().includes("meeting-booked") ?? false),
  },
  {
    name: "cold-email-founder-template",
    ok:
      byId.has("cold-email-founder") &&
      (byId.get("cold-email-founder")?.boundaries?.join(" ").toLowerCase().includes("do not invent") ?? false) &&
      (byId.get("cold-email-founder")?.instructions?.join(" ").toLowerCase().includes("under 120 words") ?? false) &&
      (byId.get("cold-email-founder")?.playbooks?.join(" ").toLowerCase().includes("reply triage") ?? false) &&
      (byId.get("cold-email-founder")?.toolPolicy?.join(" ").toLowerCase().includes("staging") ?? false),
  },
  {
    name: "customer-discovery-founder-template",
    ok:
      byId.has("customer-discovery-founder") &&
      (byId.get("customer-discovery-founder")?.playbooks?.join(" ").toLowerCase().includes("interview guide") ?? false) &&
      (byId.get("customer-discovery-founder")?.playbooks?.join(" ").toLowerCase().includes("question repair") ?? false) &&
      (byId.get("customer-discovery-founder")?.boundaries?.join(" ").toLowerCase().includes("enthusiasm") ?? false),
  },
  {
    name: "founder-sales-call-template",
    ok:
      byId.has("founder-sales-call") &&
      (byId.get("founder-sales-call")?.artifacts?.join(" ").toLowerCase().includes("recap email") ?? false) &&
      (byId.get("founder-sales-call")?.playbooks?.join(" ").toLowerCase().includes("qualification check") ?? false) &&
      (byId.get("founder-sales-call")?.metrics?.join(" ").toLowerCase().includes("next-step") ?? false),
  },
  {
    name: "startup-launch-template",
    ok:
      byId.has("startup-launch") &&
      (byId.get("startup-launch")?.artifacts?.join(" ").toLowerCase().includes("launch brief") ?? false) &&
      (byId.get("startup-launch")?.playbooks?.join(" ").toLowerCase().includes("readiness check") ?? false) &&
      (byId.get("startup-launch")?.boundaries?.join(" ").toLowerCase().includes("publish") ?? false),
  },
  {
    name: "startup-fundraising-template",
    ok:
      byId.has("startup-fundraising") &&
      (byId.get("startup-fundraising")?.playbooks?.join(" ").toLowerCase().includes("diligence") ?? false) &&
      (byId.get("startup-fundraising")?.playbooks?.join(" ").toLowerCase().includes("deck critique") ?? false) &&
      (byId.get("startup-fundraising")?.boundaries?.join(" ").toLowerCase().includes("do not fabricate") ?? false),
  },
  {
    name: "investor-update-founder-template",
    ok:
      byId.has("investor-update-founder") &&
      (byId.get("investor-update-founder")?.playbooks?.join(" ").toLowerCase().includes("monthly update") ?? false) &&
      (byId.get("investor-update-founder")?.artifacts?.join(" ").toLowerCase().includes("forwarding blurbs") ?? false),
  },
  {
    name: "founder-hiring-template",
    ok:
      byId.has("founder-hiring") &&
      (byId.get("founder-hiring")?.playbooks?.join(" ").toLowerCase().includes("role spec") ?? false) &&
      (byId.get("founder-hiring")?.boundaries?.join(" ").toLowerCase().includes("discriminatory") ?? false),
  },
  {
    name: "founder-ops-template",
    ok:
      byId.has("founder-ops") &&
      (byId.get("founder-ops")?.playbooks?.join(" ").toLowerCase().includes("weekly review") ?? false) &&
      (byId.get("founder-ops")?.metrics?.join(" ").toLowerCase().includes("open-loop") ?? false),
  },
  {
    name: "personal-life-admin-template",
    ok:
      byId.has("personal-life-admin") &&
      (byId.get("personal-life-admin")?.playbooks?.join(" ").toLowerCase().includes("appointment prep") ?? false) &&
      (byId.get("personal-life-admin")?.boundaries?.join(" ").toLowerCase().includes("forms") ?? false),
  },
  {
    name: "relationship-followup-template",
    ok:
      byId.has("relationship-followup") &&
      (byId.get("relationship-followup")?.playbooks?.join(" ").toLowerCase().includes("conflict repair") ?? false) &&
      (byId.get("relationship-followup")?.boundaries?.join(" ").toLowerCase().includes("do not send") ?? false),
  },
  {
    name: "personal-wellbeing-template",
    ok:
      byId.has("personal-wellbeing") &&
      (byId.get("personal-wellbeing")?.boundaries?.join(" ").toLowerCase().includes("do not diagnose") ?? false) &&
      (byId.get("personal-wellbeing")?.playbooks?.join(" ").toLowerCase().includes("overwhelm reset") ?? false),
  },
  {
    name: "personal-learning-coach-template",
    ok:
      byId.has("personal-learning-coach") &&
      (byId.get("personal-learning-coach")?.playbooks?.join(" ").toLowerCase().includes("concept repair") ?? false) &&
      (byId.get("personal-learning-coach")?.metrics?.join(" ").toLowerCase().includes("concepts mastered") ?? false),
  },
  {
    name: "personal-writing-voice-template",
    ok:
      byId.has("personal-writing-voice") &&
      (byId.get("personal-writing-voice")?.instructions?.join(" ").toLowerCase().includes("preserve the user's voice") ?? false) &&
      (byId.get("personal-writing-voice")?.boundaries?.join(" ").toLowerCase().includes("do not fabricate") ?? false),
  },
  {
    name: "personal-planning-template",
    ok:
      byId.has("personal-planning") &&
      (byId.get("personal-planning")?.playbooks?.join(" ").toLowerCase().includes("trip plan") ?? false) &&
      (byId.get("personal-planning")?.boundaries?.join(" ").toLowerCase().includes("book travel") ?? false),
  },
  {
    name: "personal-focus-session-template",
    ok:
      byId.has("personal-focus-session") &&
      (byId.get("personal-focus-session")?.playbooks?.join(" ").toLowerCase().includes("distraction rescue") ?? false) &&
      (byId.get("personal-focus-session")?.boundaries?.join(" ").toLowerCase().includes("close apps") ?? false),
  },
  {
    name: "late-night-work-guardian-template",
    ok:
      byId.has("late-night-work-guardian") &&
      (byId.get("late-night-work-guardian")?.playbooks?.join(" ").toLowerCase().includes("lighting nudge") ?? false) &&
      (byId.get("late-night-work-guardian")?.boundaries?.join(" ").toLowerCase().includes("brightness") ?? false),
  },
  {
    name: "distraction-shield-template",
    ok:
      byId.has("distraction-shield") &&
      (byId.get("distraction-shield")?.playbooks?.join(" ").toLowerCase().includes("blocklist") ?? false) &&
      (byId.get("distraction-shield")?.boundaries?.join(" ").toLowerCase().includes("hosts files") ?? false),
  },
  {
    name: "break-recovery-nudges-template",
    ok:
      byId.has("break-recovery-nudges") &&
      (byId.get("break-recovery-nudges")?.playbooks?.join(" ").toLowerCase().includes("resume bridge") ?? false) &&
      (byId.get("break-recovery-nudges")?.boundaries?.join(" ").toLowerCase().includes("medical advice") ?? false),
  },
  {
    name: "personal-meeting-companion-template",
    ok:
      byId.has("personal-meeting-companion") &&
      (byId.get("personal-meeting-companion")?.playbooks?.join(" ").toLowerCase().includes("meeting capture") ?? false) &&
      (byId.get("personal-meeting-companion")?.boundaries?.join(" ").toLowerCase().includes("do not record") ?? false),
  },
  {
    name: "personal-finance-admin-template",
    ok:
      byId.has("personal-finance-admin") &&
      (byId.get("personal-finance-admin")?.playbooks?.join(" ").toLowerCase().includes("subscription review") ?? false) &&
      (byId.get("personal-finance-admin")?.boundaries?.join(" ").toLowerCase().includes("do not transfer money") ?? false),
  },
  {
    name: "personal-health-appointment-template",
    ok:
      byId.has("personal-health-appointment") &&
      (byId.get("personal-health-appointment")?.playbooks?.join(" ").toLowerCase().includes("symptom log") ?? false) &&
      (byId.get("personal-health-appointment")?.boundaries?.join(" ").toLowerCase().includes("do not diagnose") ?? false),
  },
  {
    name: "personal-career-growth-template",
    ok:
      byId.has("personal-career-growth") &&
      (byId.get("personal-career-growth")?.playbooks?.join(" ").toLowerCase().includes("resume pass") ?? false) &&
      (byId.get("personal-career-growth")?.boundaries?.join(" ").toLowerCase().includes("do not fabricate") ?? false),
  },
  {
    name: "personal-digital-declutter-template",
    ok:
      byId.has("personal-digital-declutter") &&
      (byId.get("personal-digital-declutter")?.playbooks?.join(" ").toLowerCase().includes("safe cleanup") ?? false) &&
      (byId.get("personal-digital-declutter")?.boundaries?.join(" ").toLowerCase().includes("do not delete") ?? false),
  },
  {
    name: "personal-home-routines-template",
    ok:
      byId.has("personal-home-routines") &&
      (byId.get("personal-home-routines")?.playbooks?.join(" ").toLowerCase().includes("meal/grocery plan") ?? false) &&
      (byId.get("personal-home-routines")?.boundaries?.join(" ").toLowerCase().includes("book services") ?? false),
  },
]

let failures = 0
for (const c of checks) {
  console.log(`${c.ok ? "PASS" : "FAIL"} ${c.name}`)
  if (!c.ok) failures++
}

if (failures > 0) process.exit(1)
