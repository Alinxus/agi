// Document intelligence — unified read/create for PDF, DOCX, XLSX, images, text.
// read_document: auto-detects format, extracts clean text
// create_document: produces formatted output files (PDF, DOCX, MD, TXT)

import type { ToolDefinition, ToolResult } from "../../../protocol/types.js"
import fs from "node:fs/promises"
import path from "node:path"
import os from "node:os"
import { platform } from "node:process"
import { spawn } from "node:child_process"

export const documentToolDefinitions: ToolDefinition[] = [
  {
    name: "read_document",
    description: "Read any document and return its text content. Handles PDF, DOCX, XLSX, CSV, images (via vision), and all text formats. Smarter than read_file — use this when the user refers to a document, report, spreadsheet, or file they're viewing.",
    parameters: {
      type: "object",
      properties: {
        path:     { type: "string", description: "Absolute path to the document" },
        pages:    { type: "string", description: "Page range for PDFs, e.g. '1-5' or '3'" },
        question: { type: "string", description: "Optional: specific question to answer about the document (for image/PDF vision fallback)" },
      },
      required: ["path"],
    },
  },
  {
    name: "create_document",
    description: "Create a clean, formatted document from content. Use when the user asks to 'summarize this as a doc', 'make a report', 'save this as PDF', 'turn this into a slide outline', etc. Always produce an artifact — never just reply with text.",
    parameters: {
      type: "object",
      properties: {
        path:    { type: "string", description: "Output path including extension (.pdf, .docx, .md, .txt, .html)" },
        content: { type: "string", description: "Document content (markdown supported for all formats)" },
        title:   { type: "string", description: "Document title (optional, used in header)" },
        open:    { type: "boolean", description: "Open the document after creation (default: true)" },
      },
      required: ["path", "content"],
    },
  },
]

// ── Shell helper ──────────────────────────────────────────────────────────────

function shell(cmd: string, cwd?: string): Promise<{ out: string; err: string; code: number }> {
  return new Promise((resolve) => {
    const isWin = platform === "win32"
    const sh = isWin ? (process.env["ComSpec"] ?? "cmd.exe") : "bash"
    const flag = isWin ? "/c" : "-c"
    let out = "", err = ""
    const p = spawn(sh, [flag, cmd], { cwd, windowsHide: true, env: { ...process.env } })
    p.stdout.on("data", (d: Buffer) => { out += d.toString() })
    p.stderr.on("data", (d: Buffer) => { err += d.toString() })
    p.on("close", (code) => resolve({ out, err, code: code ?? 0 }))
    setTimeout(() => { p.kill(); resolve({ out, err: err + "\n[timeout]", code: -1 }) }, 30_000)
  })
}

// ── Python helper ─────────────────────────────────────────────────────────────

async function runPython(script: string): Promise<string> {
  const tmp = path.join(os.tmpdir(), `marrow_doc_${Date.now()}.py`)
  await fs.writeFile(tmp, script, "utf8")
  const { out, err } = await shell(`python "${tmp}"`)
  await fs.rm(tmp, { force: true })
  if (err.trim() && !out.trim()) throw new Error(err.trim().slice(0, 400))
  return out
}

// ── read_document ─────────────────────────────────────────────────────────────

const IMAGE_EXTS   = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp", ".tiff"])
const PDF_EXT      = ".pdf"
const DOCX_EXT     = ".docx"
const XLSX_EXTS    = new Set([".xlsx", ".xls", ".csv"])
const PPTX_EXT     = ".pptx"

async function readDocument(filePath: string, pages?: string, question?: string): Promise<string> {
  const ext = path.extname(filePath).toLowerCase()
  const absPath = path.resolve(filePath)

  // Image — use vision
  if (IMAGE_EXTS.has(ext)) {
    const { executeVisionAnalyzeTool } = await import("./vision_analyze.js")
    const r = await executeVisionAnalyzeTool("vision_analyze", { path: absPath, question: question ?? "Describe all text and content in this image in full detail." })
    return r.success ? String(r.data) : `Vision error: ${r.error}`
  }

  // PDF — try pdftotext first, then python pdfminer, then vision
  if (ext === PDF_EXT) {
    // Try pdftotext (poppler)
    const pageFlag = pages ? `-f ${pages.split("-")[0]} -l ${pages.split("-")[1] ?? pages.split("-")[0]}` : ""
    const { out: ptOut, code: ptCode } = await shell(`pdftotext ${pageFlag} "${absPath}" -`)
    if (ptCode === 0 && ptOut.trim().length > 20) return ptOut.trim()

    // Try python pdfminer
    try {
      const script = `
from pdfminer.high_level import extract_text
import sys
try:
    text = extract_text("${absPath.replace(/\\/g, "\\\\")}")
    print(text[:50000])
except Exception as e:
    print(f"ERROR: {e}", file=sys.stderr)
`
      const pyOut = await runPython(script)
      if (pyOut.trim().length > 20) return pyOut.trim()
    } catch {}

    // Try pypdf
    try {
      const script = `
import pypdf, sys
try:
    r = pypdf.PdfReader("${absPath.replace(/\\/g, "\\\\")}")
    text = ""
    for p in r.pages:
        text += p.extract_text() or ""
    print(text[:50000])
except Exception as e:
    print(f"ERROR: {e}", file=sys.stderr)
`
      const pyOut = await runPython(script)
      if (pyOut.trim().length > 20) return pyOut.trim()
    } catch {}

    // Last resort: vision on first page screenshot
    const { executeVisionAnalyzeTool } = await import("./vision_analyze.js")
    const r = await executeVisionAnalyzeTool("vision_analyze", { path: absPath, question: question ?? "Extract all text content from this document page." })
    return r.success ? String(r.data) : "Could not extract PDF text — no compatible tool found (install poppler or pdfminer)"
  }

  // DOCX
  if (ext === DOCX_EXT) {
    try {
      const script = `
import docx, sys
try:
    doc = docx.Document("${absPath.replace(/\\/g, "\\\\")}")
    text = "\\n".join(p.text for p in doc.paragraphs if p.text.strip())
    print(text[:50000])
except Exception as e:
    print(f"ERROR: {e}", file=sys.stderr)
`
      return (await runPython(script)).trim()
    } catch { return await fs.readFile(absPath, "utf8").catch(() => "Could not read DOCX — install python-docx") }
  }

  // XLSX / CSV
  if (XLSX_EXTS.has(ext)) {
    if (ext === ".csv") return (await fs.readFile(absPath, "utf8")).slice(0, 40000)
    try {
      const script = `
import openpyxl, sys
try:
    wb = openpyxl.load_workbook("${absPath.replace(/\\/g, "\\\\")}", read_only=True, data_only=True)
    lines = []
    for sh in wb.sheetnames:
        ws = wb[sh]
        lines.append(f"## Sheet: {sh}")
        for row in ws.iter_rows(values_only=True):
            lines.append("\\t".join(str(c) if c is not None else "" for c in row))
    print("\\n".join(lines)[:40000])
except Exception as e:
    print(f"ERROR: {e}", file=sys.stderr)
`
      return (await runPython(script)).trim()
    } catch { return "Could not read Excel file — install openpyxl" }
  }

  // PPTX
  if (ext === PPTX_EXT) {
    try {
      const script = `
from pptx import Presentation
import sys
try:
    prs = Presentation("${absPath.replace(/\\/g, "\\\\")}")
    lines = []
    for i, slide in enumerate(prs.slides, 1):
        lines.append(f"## Slide {i}")
        for shape in slide.shapes:
            if hasattr(shape, "text") and shape.text.strip():
                lines.append(shape.text)
    print("\\n".join(lines)[:40000])
except Exception as e:
    print(f"ERROR: {e}", file=sys.stderr)
`
      return (await runPython(script)).trim()
    } catch { return "Could not read PPTX — install python-pptx" }
  }

  // Plain text / code / markdown / JSON / anything else
  const content = await fs.readFile(absPath, "utf8")
  return content.slice(0, 50000)
}

// ── create_document ───────────────────────────────────────────────────────────

async function createDocument(filePath: string, content: string, title?: string, openAfter = true): Promise<string> {
  const ext = path.extname(filePath).toLowerCase()
  const absPath = path.resolve(filePath)
  await fs.mkdir(path.dirname(absPath), { recursive: true })

  const header = title ? `# ${title}\n\n` : ""
  const fullMd = header + content

  if (ext === ".md" || ext === ".txt") {
    await fs.writeFile(absPath, fullMd, "utf8")
  } else if (ext === ".html") {
    const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${title ?? "Document"}</title>
<style>body{font-family:system-ui;max-width:800px;margin:2rem auto;line-height:1.6}h1,h2,h3{margin-top:1.5em}</style>
</head><body><pre style="white-space:pre-wrap">${fullMd.replace(/</g, "&lt;")}</pre></body></html>`
    await fs.writeFile(absPath, html, "utf8")
  } else if (ext === ".pdf") {
    // Try pandoc first
    const tmpMd = absPath.replace(".pdf", "_tmp.md")
    await fs.writeFile(tmpMd, fullMd, "utf8")
    const { code } = await shell(`pandoc "${tmpMd}" -o "${absPath}"`)
    await fs.rm(tmpMd, { force: true })
    if (code !== 0) {
      // Fallback: python reportlab
      const escaped = content.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n")
      const titleEsc = (title ?? "Document").replace(/"/g, '\\"')
      const script = `
from reportlab.lib.pagesizes import A4
from reportlab.platypus import SimpleDocTemplate, Paragraph, Spacer
from reportlab.lib.styles import getSampleStyleSheet
from reportlab.lib.units import cm
doc = SimpleDocTemplate("${absPath.replace(/\\/g, "\\\\")}", pagesize=A4,
    leftMargin=2.5*cm, rightMargin=2.5*cm, topMargin=2.5*cm, bottomMargin=2.5*cm)
styles = getSampleStyleSheet()
story = [Paragraph("${titleEsc}", styles["h1"]), Spacer(1, 0.5*cm)]
for para in """${escaped}""".split("\\n\\n"):
    if para.strip():
        story.append(Paragraph(para.replace("\\n", "<br/>"), styles["Normal"]))
        story.append(Spacer(1, 0.3*cm))
doc.build(story)
print("ok")
`
      await runPython(script)
    }
  } else if (ext === ".docx") {
    const escaped = content.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n")
    const titleEsc = (title ?? "Document").replace(/"/g, '\\"')
    const script = `
import docx
doc = docx.Document()
doc.add_heading("${titleEsc}", 0)
for para in """${escaped}""".split("\\n\\n"):
    if para.strip():
        if para.startswith("# "):
            doc.add_heading(para[2:], 1)
        elif para.startswith("## "):
            doc.add_heading(para[3:], 2)
        else:
            doc.add_paragraph(para.replace("\\n", " "))
doc.save("${absPath.replace(/\\/g, "\\\\")}")
print("ok")
`
    await runPython(script)
  } else {
    // Default: write as text
    await fs.writeFile(absPath, fullMd, "utf8")
  }

  if (openAfter) {
    const isWin = platform === "win32"
    await shell(isWin ? `start "" "${absPath}"` : `open "${absPath}"`).catch(() => {})
  }

  return absPath
}

// ── Executor ──────────────────────────────────────────────────────────────────

export async function executeDocumentTool(name: string, input: Record<string, unknown>): Promise<ToolResult> {
  try {
    if (name === "read_document") {
      const filePath = input["path"] as string
      const pages    = input["pages"]    as string | undefined
      const question = input["question"] as string | undefined
      const text = await readDocument(filePath, pages, question)
      return { success: true, data: { path: filePath, content: text, chars: text.length } }
    }

    if (name === "create_document") {
      const filePath = input["path"]    as string
      const content  = input["content"] as string
      const title    = input["title"]   as string | undefined
      const openAfter = (input["open"] as boolean | undefined) ?? true
      const created = await createDocument(filePath, content, title, openAfter)
      return { success: true, data: { created, opened: openAfter } }
    }

    return { success: false, error: `Unknown document tool: ${name}` }
  } catch (err) {
    return { success: false, error: String(err) }
  }
}
