// System-level control tools.
// Notifications, power, process management, system info, volume, open URL.
// Windows uses PowerShell. macOS/Linux paths use native shell commands where practical.

import { spawn } from "node:child_process"
import { platform } from "node:process"
import type { ToolDefinition, ToolResult } from "../../../protocol/types.js"

function ps(script: string, timeoutMs = 10_000): Promise<string> {
  return new Promise((resolve) => {
    let out = ""
    const proc = spawn("powershell.exe", [
      "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script,
    ], { windowsHide: true })
    proc.stdout.on("data", (d: Buffer) => out += d.toString())
    proc.stderr.on("data", (d: Buffer) => out += d.toString())
    const timer = setTimeout(() => { proc.kill(); resolve(out + "\n[timeout]") }, timeoutMs)
    proc.on("close", () => { clearTimeout(timer); resolve(out.trim()) })
  })
}

export const systemToolDefinitions: ToolDefinition[] = [
  {
    name: "notify",
    description:
      "Show a native desktop notification. Use to alert the user about something while they're working.",
    parameters: {
      type: "object",
      properties: {
        title:   { type: "string", description: "Notification title" },
        message: { type: "string", description: "Notification body text" },
      },
      required: ["title", "message"],
    },
  },
  {
    name: "system_info",
    description:
      "Get current system stats: CPU usage, RAM, disk space, battery level, network adapters, running user.",
    parameters: {
      type: "object",
      properties: {},
      required: [],
    },
  },
  {
    name: "set_volume",
    description: "Set the system master volume (0–100). Different from media player volume.",
    parameters: {
      type: "object",
      properties: {
        level: { type: "number", description: "Volume level 0–100" },
      },
      required: ["level"],
    },
  },
  {
    name: "get_volume",
    description: "Get the current system master volume level (0–100).",
    parameters: { type: "object", properties: {}, required: [] },
  },
  {
    name: "power",
    description: "Control system power state.",
    parameters: {
      type: "object",
      properties: {
        action: {
          type: "string",
          description: "What to do",
          enum: ["sleep", "hibernate", "restart", "shutdown", "lock"],
        },
      },
      required: ["action"],
    },
  },
  {
    name: "list_processes",
    description: "List running processes. Filter by name to check if an app is running.",
    parameters: {
      type: "object",
      properties: {
        filter: { type: "string", description: "Filter by process name (optional)" },
        top:    { type: "number", description: "Limit results (default 30)" },
      },
      required: [],
    },
  },
  {
    name: "kill_process",
    description: "Kill a running process by name or PID.",
    parameters: {
      type: "object",
      properties: {
        name: { type: "string", description: "Process name, e.g. 'chrome', 'notepad'" },
        pid:  { type: "number", description: "Process ID (alternative to name)" },
        force: { type: "boolean", description: "Force kill (default: true)" },
      },
      required: [],
    },
  },
  {
    name: "open_url",
    description: "Open a URL in the user's default browser.",
    parameters: {
      type: "object",
      properties: {
        url: { type: "string", description: "URL to open" },
      },
      required: ["url"],
    },
  },
  {
    name: "set_clipboard",
    description: "Write text to the clipboard.",
    parameters: {
      type: "object",
      properties: {
        text: { type: "string", description: "Text to put on clipboard" },
      },
      required: ["text"],
    },
  },
  {
    name: "get_clipboard",
    description: "Read current clipboard contents.",
    parameters: { type: "object", properties: {}, required: [] },
  },
  {
    name: "show_desktop_file",
    description: "Open a file with its default application (like double-clicking it).",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "File path to open" },
      },
      required: ["path"],
    },
  },
  {
    name: "get_wifi",
    description: "Get current WiFi connection info and nearby networks.",
    parameters: { type: "object", properties: {}, required: [] },
  },
  {
    name: "get_installed_apps",
    description: "List installed applications on the system.",
    parameters: {
      type: "object",
      properties: {
        filter: { type: "string", description: "Filter by name (optional)" },
      },
      required: [],
    },
  },
]

const VOLUME_SCRIPT = `
Add-Type -TypeDefinition @'
using System.Runtime.InteropServices;
[Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioEndpointVolume {
    void N0(); void N1(); void N2(); void N3();
    void SetMasterVolumeLevelScalar(float f, ref System.Guid g);
    void N5();
    float GetMasterVolumeLevelScalar();
    void SetMute([MarshalAs(UnmanagedType.Bool)] bool b, ref System.Guid g);
    [return:MarshalAs(UnmanagedType.Bool)] bool GetMute();
}
[Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDevice {
    void N0(); void N1(); void N2();
    [return:MarshalAs(UnmanagedType.IUnknown)] object Activate(ref System.Guid iid, uint ctx, System.IntPtr p);
}
[Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDeviceEnumerator {
    void N0();
    IMMDevice GetDefaultAudioEndpoint(int flow, int role);
}
[ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
class MMEnum {}
public class SysVol {
    static IAudioEndpointVolume EP() {
        var e = (IMMDeviceEnumerator)new MMEnum();
        var d = e.GetDefaultAudioEndpoint(0,1);
        var g = new System.Guid("5CDF2C82-841E-4546-9722-0CF74078229A");
        return (IAudioEndpointVolume)d.Activate(ref g, 23, System.IntPtr.Zero);
    }
    public static float Get() { return EP().GetMasterVolumeLevelScalar() * 100f; }
    public static void Set(float v) { var g = System.Guid.Empty; EP().SetMasterVolumeLevelScalar(v/100f, ref g); }
}
'@ -ErrorAction SilentlyContinue
`

export async function executeSystemTool(
  name: string,
  input: Record<string, unknown>
): Promise<ToolResult> {
  try {
    switch (name) {

      case "notify": {
        const rawTitle = input["title"] as string
        const rawMessage = input["message"] as string
        if (platform === "darwin") {
          await sh("osascript", ["-e", `display notification ${appleScriptString(rawMessage)} with title ${appleScriptString(rawTitle)}`])
          return { success: true, data: "Notification shown" }
        }
        if (platform !== "win32") {
          await sh("notify-send", [rawTitle, rawMessage])
          return { success: true, data: "Notification shown" }
        }
        const title   = rawTitle.replace(/'/g, "`'")
        const message = rawMessage.replace(/'/g, "`'")
        await ps(`
          $AppId = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe'
          [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
          $t = [Windows.UI.Notifications.ToastTemplateType]::ToastText02
          $xml = [Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent($t)
          $nodes = $xml.GetElementsByTagName('text')
          $nodes[0].AppendChild($xml.CreateTextNode('${title}')) | Out-Null
          $nodes[1].AppendChild($xml.CreateTextNode('${message}')) | Out-Null
          $xDoc = [Windows.Data.Xml.Dom.XmlDocument]::new()
          $xDoc.LoadXml($xml.GetXml())
          $toast = [Windows.UI.Notifications.ToastNotification]::new($xDoc)
          [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($AppId).Show($toast)
        `)
        return { success: true, data: "Notification shown" }
      }

      case "system_info": {
        const out = await ps(`
          $cpu = (Get-WmiObject Win32_Processor | Select-Object -First 1)
          $ram = Get-WmiObject Win32_OperatingSystem
          $disk = Get-PSDrive C
          $battery = (Get-WmiObject Win32_Battery | Select-Object -First 1)
          $user = $env:USERNAME
          $uptime = (Get-Date) - (gcim Win32_OperatingSystem).LastBootUpTime
          [PSCustomObject]@{
            cpu_name    = $cpu.Name.Trim()
            cpu_cores   = $cpu.NumberOfCores
            cpu_load    = "$((Get-WmiObject Win32_Processor).LoadPercentage)%"
            ram_total_gb = [math]::Round($ram.TotalVisibleMemorySize/1MB,1)
            ram_free_gb  = [math]::Round($ram.FreePhysicalMemory/1MB,1)
            ram_used_pct = "$([math]::Round((($ram.TotalVisibleMemorySize-$ram.FreePhysicalMemory)/$ram.TotalVisibleMemorySize)*100))%"
            disk_c_free_gb  = [math]::Round($disk.Free/1GB,1)
            disk_c_total_gb = [math]::Round(($disk.Used+$disk.Free)/1GB,1)
            battery_pct  = if($battery){"$($battery.EstimatedChargeRemaining)%"}else{"no battery (desktop)"}
            battery_status = if($battery){$battery.BatteryStatus}else{"N/A"}
            user = $user
            uptime_hours = [math]::Round($uptime.TotalHours,1)
            os = (gcim Win32_OperatingSystem).Caption
          } | ConvertTo-Json
        `)
        return { success: true, data: JSON.parse(out) }
      }

      case "set_volume": {
        const level = Math.max(0, Math.min(100, input["level"] as number))
        await ps(`${VOLUME_SCRIPT}\n[SysVol]::Set(${level})`)
        return { success: true, data: `Volume set to ${level}%` }
      }

      case "get_volume": {
        const out = await ps(`${VOLUME_SCRIPT}\n[SysVol]::Get()`)
        const level = parseFloat(out)
        return { success: true, data: { level: Math.round(isNaN(level) ? 0 : level) } }
      }

      case "power": {
        const action = input["action"] as string
        const cmds: Record<string, string> = {
          sleep:     "rundll32.exe powrprof.dll,SetSuspendState 0,1,0",
          hibernate: "shutdown /h",
          restart:   "shutdown /r /t 5",
          shutdown:  "shutdown /s /t 5",
          lock:      "rundll32.exe user32.dll,LockWorkStation",
        }
        const cmd = cmds[action]
        if (!cmd) return { success: false, error: `Unknown action: ${action}` }
        await ps(`Start-Process cmd -ArgumentList '/c ${cmd}' -WindowStyle Hidden`)
        return { success: true, data: `${action} initiated` }
      }

      case "list_processes": {
        const filter = input["filter"] as string | undefined
        const top    = (input["top"] as number | undefined) ?? 30
        const where  = filter ? `| Where-Object { $_.Name -like '*${filter}*' }` : ""
        const out = await ps(`
          Get-Process ${where} |
          Sort-Object CPU -Descending |
          Select-Object -First ${top} Name, Id, @{n='CPU%';e={[math]::Round($_.CPU,1)}}, @{n='RAM_MB';e={[math]::Round($_.WorkingSet64/1MB,1)}} |
          ConvertTo-Json
        `)
        return { success: true, data: JSON.parse(out || "[]") }
      }

      case "kill_process": {
        const procName = input["name"] as string | undefined
        const pid      = input["pid"]  as number | undefined
        const force    = (input["force"] as boolean | undefined) ?? true
        const flag     = force ? "-Force" : ""
        if (procName) {
          await ps(`Stop-Process -Name '${procName}' ${flag} -ErrorAction SilentlyContinue`)
          return { success: true, data: `Killed: ${procName}` }
        }
        if (pid) {
          await ps(`Stop-Process -Id ${pid} ${flag} -ErrorAction SilentlyContinue`)
          return { success: true, data: `Killed PID: ${pid}` }
        }
        return { success: false, error: "Provide name or pid" }
      }

      case "open_url": {
        const url = input["url"] as string
        await ps(`Start-Process '${url.replace(/'/g, "''")}'`)
        return { success: true, data: `Opened: ${url}` }
      }

      case "set_clipboard": {
        const text = input["text"] as string
        await ps(`Set-Clipboard -Value '${text.replace(/'/g, "''")}'`)
        return { success: true, data: "Clipboard set" }
      }

      case "get_clipboard": {
        const out = await ps("Get-Clipboard")
        return { success: true, data: { text: out } }
      }

      case "show_desktop_file": {
        const filePath = input["path"] as string
        await ps(`Start-Process '${filePath.replace(/'/g, "''")}'`)
        return { success: true, data: `Opened: ${filePath}` }
      }

      case "get_wifi": {
        const out = await ps(`
          $current = netsh wlan show interfaces | Select-String 'SSID|Signal|Speed|State'
          $networks = netsh wlan show networks mode=bssid | Select-String 'SSID|Signal|Authentication' | Select-Object -First 20
          "=== Connected ==="; $current; ""; "=== Nearby ==="; $networks
        `)
        return { success: true, data: { info: out } }
      }

      case "get_installed_apps": {
        const filter = input["filter"] as string | undefined
        const where  = filter ? `| Where-Object { $_.DisplayName -like '*${filter}*' }` : ""
        const out = await ps(`
          Get-ItemProperty HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*,
            HKLM:\\Software\\Wow6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\* |
          Where-Object { $_.DisplayName } ${where} |
          Select-Object DisplayName, DisplayVersion, Publisher |
          Sort-Object DisplayName |
          Select-Object -First 100 |
          ConvertTo-Json
        `, 15_000)
        return { success: true, data: JSON.parse(out || "[]") }
      }

      default:
        return { success: false, error: `Unknown system tool: ${name}` }
    }
  } catch (err) {
    return { success: false, error: String(err) }
  }
}

function sh(command: string, args: string[], timeoutMs = 10_000): Promise<string> {
  return new Promise((resolve, reject) => {
    let out = ""
    const proc = spawn(command, args, { windowsHide: true })
    proc.stdout.on("data", (d: Buffer) => out += d.toString())
    proc.stderr.on("data", (d: Buffer) => out += d.toString())
    const timer = setTimeout(() => { proc.kill(); reject(new Error(out + "\n[timeout]")) }, timeoutMs)
    proc.on("error", reject)
    proc.on("close", (code) => {
      clearTimeout(timer)
      if (code && code !== 0) reject(new Error(out.trim() || `${command} exited ${code}`))
      else resolve(out.trim())
    })
  })
}

function appleScriptString(s: string): string {
  return `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`
}
