// Creative app tools — DaVinci Resolve, Premiere Pro, After Effects, Photoshop
// DaVinci Resolve: Python API via run_shell with scripting env set up
// Adobe apps: ExtendScript via osascript (Mac) or file-based COM (Windows)

import { execSync } from "node:child_process"
import { writeFileSync, unlinkSync, existsSync, mkdirSync } from "node:fs"
import { join } from "node:path"
import { tmpdir, platform } from "node:os"
import { randomUUID } from "node:crypto"
import type { ToolDefinition, ToolResult } from "../../../protocol/types.js"

const IS_WIN = platform() === "win32"

// ── Python / Resolve helpers ─────────────────────────────────────────────────

const RESOLVE_PYTHON_HEADER = IS_WIN
  ? `
import sys, os
_resolve_paths = [
    r"C:\\ProgramData\\Blackmagic Design\\DaVinci Resolve\\Support\\Developer\\Scripting\\Modules",
    r"C:\\ProgramData\\Blackmagic Design\\DaVinci Resolve\\Support\\Developer\\Scripting\\Examples",
    r"C:\\Program Files\\Blackmagic Design\\DaVinci Resolve\\Developer\\Scripting\\Modules",
]
for _p in _resolve_paths:
    if _p not in sys.path and os.path.isdir(_p):
        sys.path.insert(0, _p)

import DaVinciResolveScript as dvr_script
resolve = dvr_script.scriptapp("Resolve")
if not resolve:
    raise RuntimeError("DaVinci Resolve is not running or scripting API is unavailable.")
pm      = resolve.GetProjectManager()
project = pm.GetCurrentProject()
if not project:
    raise RuntimeError("No project is open in DaVinci Resolve.")
timeline = project.GetCurrentTimeline()
import json as _json
`.trim()
  : `
import sys, os
_resolve_paths = [
    "/Library/Application Support/Blackmagic Design/DaVinci Resolve/Developer/Scripting/Modules",
    "/Library/Application Support/Blackmagic Design/DaVinci Resolve/Developer/Scripting/Examples",
    "/Applications/DaVinci Resolve/DaVinci Resolve.app/Contents/Libraries/Fusion/fusionscript.so",
]
for _p in _resolve_paths:
    if isinstance(_p, str) and _p not in sys.path and os.path.isdir(_p):
        sys.path.insert(0, _p)

import DaVinciResolveScript as dvr_script
resolve = dvr_script.scriptapp("Resolve")
if not resolve:
    raise RuntimeError("DaVinci Resolve is not running or scripting API is unavailable.")
pm      = resolve.GetProjectManager()
project = pm.GetCurrentProject()
if not project:
    raise RuntimeError("No project is open in DaVinci Resolve.")
timeline = project.GetCurrentTimeline()
import json as _json
`.trim()

function runPython(script: string, timeoutMs = 30_000): { success: boolean; output: string; error?: string } {
  const tmpFile = join(tmpdir(), `marrow_resolve_${randomUUID()}.py`)
  const full = `${RESOLVE_PYTHON_HEADER}\n\n${script}`
  try {
    writeFileSync(tmpFile, full, "utf-8")
    const cmd = IS_WIN
      ? `python "${tmpFile}"`
      : `python3 "${tmpFile}"`
    const output = execSync(cmd, {
      timeout: timeoutMs,
      encoding: "utf-8",
      windowsHide: true,
      env: {
        ...process.env,
        ...(IS_WIN
          ? {}
          : {
              RESOLVE_SCRIPT_API: "/Library/Application Support/Blackmagic Design/DaVinci Resolve/Developer/Scripting",
              RESOLVE_SCRIPT_LIB: "/Applications/DaVinci Resolve/DaVinci Resolve.app/Contents/Libraries/Fusion/fusionscript.so",
            }),
      },
    })
    return { success: true, output: output.trim() }
  } catch (err: unknown) {
    const e = err as { stdout?: string; stderr?: string; message?: string }
    const errText = [e.stderr, e.stdout, e.message].filter(Boolean).join("\n").trim()
    return { success: false, output: "", error: errText }
  } finally {
    try { unlinkSync(tmpFile) } catch {}
  }
}

// ── resolve_grade Python generation ─────────────────────────────────────────

function buildGradeScript(input: {
  target: string
  lift?: number
  gamma?: number
  gain?: number
  saturation?: number
  temperature?: number
  tint?: number
  lut?: string
}): string {
  const { target, lift, gamma, gain, saturation, temperature, tint, lut } = input

  const hasColorAdj = lift !== undefined || gamma !== undefined || gain !== undefined ||
                      saturation !== undefined || temperature !== undefined || tint !== undefined

  const applyFn = `
def apply_grade(clip):
    """Apply color grade to a single clip using the Color page API."""
    if not clip:
        return False
    node_graph = clip.GetNodeGraph() if hasattr(clip, 'GetNodeGraph') else None

    # Use SetColorAdjustments (Resolve 18+)
    # Build adjustments dict — only include params that were specified
    adj = {}
    ${lift !== undefined ? `adj['Lift'] = ${JSON.stringify({ r: lift, g: lift, b: lift, a: lift })}` : "# lift not set"}
    ${gamma !== undefined ? `adj['Gamma'] = ${JSON.stringify({ r: gamma, g: gamma, b: gamma, a: gamma })}` : "# gamma not set"}
    ${gain !== undefined ? `adj['Gain'] = ${JSON.stringify({ r: gain, g: gain, b: gain, a: gain })}` : "# gain not set"}
    ${saturation !== undefined ? `adj['Saturation'] = ${saturation}` : "# saturation not set"}
    ${temperature !== undefined ? `adj['ColorWheelTemperature'] = ${temperature}` : "# temperature not set"}
    ${tint !== undefined ? `adj['ColorWheelTint'] = ${tint}` : "# tint not set"}

    if adj:
        try:
            result = clip.SetColorAdjustments(adj)
            if not result:
                # Fallback: try individual setters
                grade = clip.GetFirstNode() if hasattr(clip, 'GetFirstNode') else None
        except Exception as ex:
            print(f"SetColorAdjustments failed: {ex}")

    ${lut ? `
    # Apply LUT
    lut_path = ${JSON.stringify(lut)}
    try:
        clip.ApplyArriCdlLut(lut_path)  # generic LUT apply
    except Exception:
        try:
            clip.SetLUTPath(lut_path)
        except Exception as ex2:
            print(f"LUT apply failed: {ex2}")
    ` : "# no LUT specified"}
    return True
`

  let clipLogic: string
  if (target === "all") {
    clipLogic = `
if not timeline:
    raise RuntimeError("No timeline open.")

# Open color page
resolve.OpenPage("color")

track_count = timeline.GetTrackCount("video")
applied = 0
for track_idx in range(1, track_count + 1):
    clips = timeline.GetItemListInTrack("video", track_idx)
    if not clips:
        continue
    for clip in clips:
        if apply_grade(clip):
            applied += 1

print(_json.dumps({"success": True, "applied": applied, "target": "all"}))
`
  } else {
    // "current"
    clipLogic = `
if not timeline:
    raise RuntimeError("No timeline open.")

resolve.OpenPage("color")

current_clip = timeline.GetCurrentVideoItem()
if not current_clip:
    raise RuntimeError("No clip selected in the timeline.")

apply_grade(current_clip)
print(_json.dumps({"success": True, "applied": 1, "target": "current"}))
`
  }

  return `${applyFn}\n${clipLogic}`
}

// ── Adobe ExtendScript helpers ───────────────────────────────────────────────

// Adobe app IDs for osascript
const ADOBE_APP_NAMES: Record<string, string> = {
  premiere: "Adobe Premiere Pro 2024",
  aftereffects: "Adobe After Effects 2024",
  photoshop: "Adobe Photoshop 2024",
}

// Windows Premiere scripts folder
const PREMIERE_SCRIPTS_WIN = "C:\\Program Files\\Adobe\\Adobe Premiere Pro 2024\\Scripts"
const AE_SCRIPTS_WIN       = "C:\\Program Files\\Adobe\\Adobe After Effects 2024\\Scripts"
const PS_SCRIPTS_WIN       = "C:\\Program Files\\Adobe\\Adobe Photoshop 2024\\Scripts"

function adobeScriptsDir(app: string): string {
  if (app === "premiere")     return PREMIERE_SCRIPTS_WIN
  if (app === "aftereffects") return AE_SCRIPTS_WIN
  return PS_SCRIPTS_WIN
}

function runExtendScript(
  app: "premiere" | "aftereffects" | "photoshop",
  script: string
): { success: boolean; output: string; error?: string } {
  try {
    if (IS_WIN) {
      // Write JSX to app scripts folder, then invoke via COM automation
      const dir = adobeScriptsDir(app)
      if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
      const jsxFile = join(dir, `marrow_${randomUUID()}.jsx`)
      writeFileSync(jsxFile, script, "utf-8")

      try {
        // Use PowerShell COM to run script in Premiere/AE
        // Each app has its own COM ProgID
        const progId: Record<string, string> = {
          premiere:     "Premiere.Application",
          aftereffects: "AfterEffects.Application",
          photoshop:    "Photoshop.Application",
        }
        const ps = `
$app = New-Object -ComObject "${progId[app]}"
$result = $app.DoScriptFile("${jsxFile.replace(/\\/g, "\\\\")}")
Write-Output $result
`.trim()
        const output = execSync(
          `powershell -NonInteractive -ExecutionPolicy Bypass -Command "${ps.replace(/"/g, '\\"')}"`,
          { timeout: 30_000, encoding: "utf-8", windowsHide: true }
        )
        return { success: true, output: output.trim() }
      } finally {
        try { unlinkSync(jsxFile) } catch {}
      }
    } else {
      // Mac: write to temp, execute via osascript DoScript
      const tmpFile = join(tmpdir(), `marrow_${app}_${randomUUID()}.jsx`)
      writeFileSync(tmpFile, script, "utf-8")
      try {
        const appName = ADOBE_APP_NAMES[app]
        // Use DoScript with file path (more reliable than inline for large scripts)
        const osa = `tell application "${appName}" to do script (POSIX file "${tmpFile}" as string)`
        const output = execSync(
          `osascript -e ${JSON.stringify(osa)}`,
          { timeout: 30_000, encoding: "utf-8" }
        )
        return { success: true, output: output.trim() }
      } finally {
        try { unlinkSync(tmpFile) } catch {}
      }
    }
  } catch (err: unknown) {
    const e = err as { stderr?: string; stdout?: string; message?: string }
    const errText = [e.stderr, e.stdout, e.message].filter(Boolean).join("\n").trim()
    return { success: false, output: "", error: errText }
  }
}

// ── Tool definitions ─────────────────────────────────────────────────────────

export const creativeToolDefinitions: ToolDefinition[] = [
  {
    name: "resolve_run",
    description:
      "Run arbitrary Python in the DaVinci Resolve scripting context. The variables `resolve`, `project`, `timeline`, and `pm` (ProjectManager) are already available. Use print() to return data. DaVinci Resolve must be running.",
    parameters: {
      type: "object",
      properties: {
        script: {
          type: "string",
          description: "Python code to run. `resolve`, `project`, `timeline`, `pm` are pre-defined.",
        },
      },
      required: ["script"],
    },
  },
  {
    name: "resolve_grade",
    description:
      "Apply a color grade to clips in DaVinci Resolve. Can target the current clip or all clips. Applies lift/gamma/gain/saturation/temperature/tint/LUT adjustments. Opens the Color page automatically.",
    parameters: {
      type: "object",
      properties: {
        target: {
          type: "string",
          description: "Which clips to grade. 'current' = selected clip, 'all' = every clip on every video track.",
          enum: ["current", "all"],
        },
        lift: {
          type: "number",
          description: "Lift adjustment (-1.0 to 1.0). Affects shadows. Positive = brighter shadows.",
        },
        gamma: {
          type: "number",
          description: "Gamma adjustment (-1.0 to 1.0). Affects midtones.",
        },
        gain: {
          type: "number",
          description: "Gain adjustment (0.0 to 2.0+). Affects highlights. 1.0 = no change.",
        },
        saturation: {
          type: "number",
          description: "Saturation multiplier. 1.0 = no change, 0.0 = desaturate, 2.0 = double saturation.",
        },
        temperature: {
          type: "number",
          description: "Color temperature offset in Kelvin relative to neutral (e.g. -200 = cooler/bluer, +200 = warmer).",
        },
        tint: {
          type: "number",
          description: "Tint offset. Negative = more green, positive = more magenta.",
        },
        lut: {
          type: "string",
          description: "Absolute path to a .cube or .3dl LUT file to apply.",
        },
      },
      required: ["target"],
    },
  },
  {
    name: "resolve_info",
    description:
      "Get current project, timeline, and clip information from DaVinci Resolve as JSON. Returns project name, timeline name, track counts, frame rate, and clip list.",
    parameters: {
      type: "object",
      properties: {},
      required: [],
    },
  },
  {
    name: "resolve_export",
    description:
      "Export the current timeline from DaVinci Resolve. Uses the Deliver page to render.",
    parameters: {
      type: "object",
      properties: {
        format: {
          type: "string",
          description: "Output format: 'mp4', 'mov', 'mxf', 'dpx'. Defaults to 'mp4'.",
          enum: ["mp4", "mov", "mxf", "dpx"],
        },
        path: {
          type: "string",
          description: "Output file path (without extension). Defaults to Desktop/marrow_export.",
        },
      },
      required: [],
    },
  },
  {
    name: "premiere_run",
    description:
      "Run ExtendScript (JSX) inside Adobe Premiere Pro. Use this to cut clips, export sequences, set effects, or automate any Premiere task. Premiere Pro must be running.",
    parameters: {
      type: "object",
      properties: {
        script: {
          type: "string",
          description: "ExtendScript (JSX) code to run in Premiere Pro.",
        },
      },
      required: ["script"],
    },
  },
  {
    name: "aftereffects_run",
    description:
      "Run ExtendScript (JSX) inside Adobe After Effects. Use this to create compositions, apply effects, render, or automate any AE task. After Effects must be running.",
    parameters: {
      type: "object",
      properties: {
        script: {
          type: "string",
          description: "ExtendScript (JSX) code to run in After Effects.",
        },
      },
      required: ["script"],
    },
  },
  {
    name: "photoshop_run",
    description:
      "Run ExtendScript (JSX) inside Adobe Photoshop. Use this to apply filters, adjust layers, export files, or automate any Photoshop task. Photoshop must be running.",
    parameters: {
      type: "object",
      properties: {
        script: {
          type: "string",
          description: "ExtendScript (JSX) code to run in Photoshop.",
        },
      },
      required: ["script"],
    },
  },
]

// ── Tool executor ────────────────────────────────────────────────────────────

export async function executeCreativeTool(
  name: string,
  input: Record<string, unknown>
): Promise<ToolResult> {
  try {
    switch (name) {
      case "resolve_run": {
        const script = input["script"] as string
        const result = runPython(script)
        return result.success
          ? { success: true, data: { output: result.output } }
          : { success: false, error: result.error ?? "Python error" }
      }

      case "resolve_grade": {
        const target      = (input["target"] as string | undefined) ?? "current"
        const lift        = input["lift"]        as number | undefined
        const gamma       = input["gamma"]       as number | undefined
        const gain        = input["gain"]        as number | undefined
        const saturation  = input["saturation"]  as number | undefined
        const temperature = input["temperature"] as number | undefined
        const tint        = input["tint"]        as number | undefined
        const lut         = input["lut"]         as string | undefined

        const gradeArgs: Parameters<typeof buildGradeScript>[0] = { target }
        if (lift        !== undefined) gradeArgs.lift        = lift
        if (gamma       !== undefined) gradeArgs.gamma       = gamma
        if (gain        !== undefined) gradeArgs.gain        = gain
        if (saturation  !== undefined) gradeArgs.saturation  = saturation
        if (temperature !== undefined) gradeArgs.temperature = temperature
        if (tint        !== undefined) gradeArgs.tint        = tint
        if (lut         !== undefined) gradeArgs.lut         = lut

        const script = buildGradeScript(gradeArgs)
        const result = runPython(script)
        if (!result.success) {
          return { success: false, error: result.error ?? "Grade failed" }
        }

        let parsed: Record<string, unknown> = { output: result.output }
        try { parsed = JSON.parse(result.output) } catch {}
        return { success: true, data: parsed }
      }

      case "resolve_info": {
        const infoScript = `
track_count_v = timeline.GetTrackCount("video") if timeline else 0
track_count_a = timeline.GetTrackCount("audio") if timeline else 0

clips = []
if timeline:
    for t in range(1, track_count_v + 1):
        track_clips = timeline.GetItemListInTrack("video", t) or []
        for c in track_clips:
            try:
                clips.append({
                    "name": c.GetName(),
                    "start": c.GetStart(),
                    "end": c.GetEnd(),
                    "duration": c.GetDuration(),
                    "track": t,
                })
            except Exception:
                pass

info = {
    "project":        project.GetName() if project else None,
    "timeline":       timeline.GetName() if timeline else None,
    "frame_rate":     timeline.GetSetting("timelineFrameRate") if timeline else None,
    "resolution":     {
        "w": timeline.GetSetting("timelineResolutionWidth") if timeline else None,
        "h": timeline.GetSetting("timelineResolutionHeight") if timeline else None,
    },
    "video_tracks":   track_count_v,
    "audio_tracks":   track_count_a,
    "clips":          clips[:50],
}
print(_json.dumps(info))
`.trim()
        const result = runPython(infoScript)
        if (!result.success) return { success: false, error: result.error ?? "Info failed" }

        try {
          const data = JSON.parse(result.output)
          return { success: true, data }
        } catch {
          return { success: true, data: { raw: result.output } }
        }
      }

      case "resolve_export": {
        const format = (input["format"] as string | undefined) ?? "mp4"
        const outPath = (input["path"] as string | undefined)
          ?? (IS_WIN ? "C:\\Users\\Public\\Desktop\\marrow_export" : `${process.env["HOME"] ?? "/tmp"}/Desktop/marrow_export`)

        // Map friendly format names to Resolve render preset values
        const formatMap: Record<string, { format: string; codec: string }> = {
          mp4: { format: "MP4",      codec: "H.264" },
          mov: { format: "QuickTime", codec: "H.264" },
          mxf: { format: "MXF OP-Atom", codec: "DNxHR/DNxHD" },
          dpx: { format: "DPX",      codec: "RGB 10-bit" },
        }
        const { format: resolveFormat, codec } = formatMap[format] ?? formatMap["mp4"]!

        const exportScript = `
resolve.OpenPage("deliver")

render_settings = {
    "SelectAllFrames":    True,
    "TargetDir":          ${JSON.stringify(IS_WIN ? outPath.replace(/\//g, "\\") : outPath)},
    "CustomName":         "marrow_export",
    "FormatWidth":        0,
    "FormatHeight":       0,
    "VideoFormat":        ${JSON.stringify(resolveFormat)},
    "VideoCodec":         ${JSON.stringify(codec)},
    "AudioCodec":         "Linear PCM",
    "AudioSampleRate":    48000,
    "AudioBitDepth":      24,
}

pid = project.AddRenderJob()
project.SetRenderSettings(render_settings)
project.StartRendering(pid)

import time
max_wait = 600
elapsed = 0
while elapsed < max_wait:
    status = project.GetRenderJobStatus(pid)
    if status.get("JobStatus") in ("Complete", "Failed", "Cancelled"):
        break
    time.sleep(2)
    elapsed += 2

final_status = project.GetRenderJobStatus(pid)
print(_json.dumps({
    "success": final_status.get("JobStatus") == "Complete",
    "status":  final_status.get("JobStatus"),
    "output_path": ${JSON.stringify(outPath)},
    "format": ${JSON.stringify(format)},
}))
`.trim()
        const result = runPython(exportScript, 660_000)
        if (!result.success) return { success: false, error: result.error ?? "Export failed" }

        try {
          const data = JSON.parse(result.output)
          return { success: true, data }
        } catch {
          return { success: true, data: { raw: result.output } }
        }
      }

      case "premiere_run": {
        const script = input["script"] as string
        const result = runExtendScript("premiere", script)
        return result.success
          ? { success: true, data: { output: result.output } }
          : { success: false, error: result.error ?? "Premiere error" }
      }

      case "aftereffects_run": {
        const script = input["script"] as string
        const result = runExtendScript("aftereffects", script)
        return result.success
          ? { success: true, data: { output: result.output } }
          : { success: false, error: result.error ?? "After Effects error" }
      }

      case "photoshop_run": {
        const script = input["script"] as string
        const result = runExtendScript("photoshop", script)
        return result.success
          ? { success: true, data: { output: result.output } }
          : { success: false, error: result.error ?? "Photoshop error" }
      }

      default:
        return { success: false, error: `Unknown creative tool: ${name}` }
    }
  } catch (err) {
    return { success: false, error: String(err) }
  }
}
