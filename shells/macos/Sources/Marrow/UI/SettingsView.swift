import SwiftUI
import AppKit

enum MarrowSettingsStore {
    static var marrowDir: URL {
        FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".marrow", isDirectory: true)
    }

    static var envFile: URL {
        marrowDir.appendingPathComponent(".env")
    }

    static var customCapabilitiesFile: URL {
        marrowDir.appendingPathComponent("custom_capabilities.md")
    }

    static var bundledSkillsDir: URL {
        let resourceDir = Bundle.main.resourceURL ?? Bundle.main.bundleURL.deletingLastPathComponent()
        return resourceDir.appendingPathComponent("brain/skills", isDirectory: true)
    }

    static func needsOnboarding() -> Bool {
        let values = read()
        let hostedKeys = [
            "MARROW_CLOUD_TOKEN", "OPENAI_API_KEY", "ANTHROPIC_API_KEY", "OPENROUTER_API_KEY",
            "GEMINI_API_KEY", "DEEPSEEK_API_KEY", "GROQ_API_KEY", "MISTRAL_API_KEY"
        ]
        return hostedKeys.allSatisfy { (values[$0] ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
    }

    static func read() -> [String: String] {
        guard let text = try? String(contentsOf: envFile, encoding: .utf8) else { return [:] }
        var out: [String: String] = [:]
        for raw in text.components(separatedBy: .newlines) {
            let line = raw.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !line.isEmpty, !line.hasPrefix("#"), let idx = line.firstIndex(of: "=") else { continue }
            let key = String(line[..<idx]).trimmingCharacters(in: .whitespacesAndNewlines)
            let value = String(line[line.index(after: idx)...]).trimmingCharacters(in: .whitespacesAndNewlines).trimmingCharacters(in: CharacterSet(charactersIn: "\""))
            out[key] = value
        }
        return out
    }

    static func write(_ values: [String: String]) throws {
        try FileManager.default.createDirectory(at: marrowDir, withIntermediateDirectories: true)
        var existing = read()
        for (key, value) in values { existing[key] = value }
        let preferred = [
            "MARROW_CLOUD_API_URL", "MARROW_CLOUD_TOKEN",
            "MARROW_MEMORY_SYNC", "MARROW_CONVERSATION_SYNC", "MARROW_TRAINING_OPT_IN", "MARROW_TELEMETRY",
            "OPENAI_API_KEY", "ANTHROPIC_API_KEY", "OPENROUTER_API_KEY",
            "GEMINI_API_KEY", "DEEPSEEK_API_KEY", "GROQ_API_KEY", "MISTRAL_API_KEY",
            "OLLAMA_BASE_URL", "DEEPGRAM_API_KEY", "EXA_API_KEY", "RETAINDB_API_KEY",
            "DEEPGRAM_USE_CLOUD", "DEEPGRAM_MODEL", "DEFAULT_MODEL", "AGENT_MODEL", "DEEPGRAM_TTS",
            "MARROW_WAKE_WORD",
            "EMAIL_ADDRESS", "EMAIL_PASSWORD", "IMAP_HOST", "IMAP_PORT", "SMTP_HOST", "SMTP_PORT",
            "GOOGLE_CALENDAR_CLIENT_ID", "GOOGLE_CALENDAR_CLIENT_SECRET", "GOOGLE_CALENDAR_REFRESH_TOKEN",
            "SPOTIFY_CLIENT_ID", "SPOTIFY_CLIENT_SECRET", "SPOTIFY_REFRESH_TOKEN",
            "SLACK_WEBHOOK_URL", "TELEGRAM_BOT_TOKEN", "TELEGRAM_CHAT_ID", "MARROW_WEBHOOK_URL"
        ]
        let keys = preferred + existing.keys.filter { !preferred.contains($0) }.sorted()
        let body = keys.compactMap { key -> String? in
            guard let value = existing[key], !value.isEmpty else { return nil }
            return "\(key)=\(value)"
        }.joined(separator: "\n") + "\n"
        try body.write(to: envFile, atomically: true, encoding: .utf8)
    }

    static func readCustomCapabilities() -> String {
        (try? String(contentsOf: customCapabilitiesFile, encoding: .utf8)) ?? ""
    }

    static func writeCustomCapabilities(_ text: String) throws {
        try FileManager.default.createDirectory(at: marrowDir, withIntermediateDirectories: true)
        try text.trimmingCharacters(in: .whitespacesAndNewlines).write(to: customCapabilitiesFile, atomically: true, encoding: .utf8)
    }
}

struct SettingsView: View {
    @Environment(\.dismiss) private var dismiss

    @State private var openAIKey = ""
    @State private var marrowCloudApiUrl = "https://marrow-cloud.alameencodes.workers.dev"
    @State private var marrowCloudToken = ""
    @State private var anthropicKey = ""
    @State private var openRouterKey = ""
    @State private var geminiKey = ""
    @State private var deepSeekKey = ""
    @State private var groqKey = ""
    @State private var mistralKey = ""
    @State private var ollamaBaseUrl = "http://localhost:11434"
    @State private var deepgramKey = ""
    @State private var exaKey = ""
    @State private var retainDbKey = ""
    @State private var deepgramModel = "nova-3"
    @State private var defaultModel = "ollama/llama3.1"
    @State private var agentModel = "ollama/llama3.1"
    @State private var deepgramTTS = false
    @State private var memoryCloudSync = false
    @State private var conversationCloudSync = false
    @State private var trainingOptIn = false
    @State private var telemetry = true
    @State private var wakeWord = false
    @State private var emailAddress = ""
    @State private var emailPassword = ""
    @State private var imapHost = ""
    @State private var imapPort = "993"
    @State private var smtpHost = ""
    @State private var smtpPort = "587"
    @State private var googleCalendarClientId = ""
    @State private var googleCalendarClientSecret = ""
    @State private var googleCalendarRefreshToken = ""
    @State private var spotifyClientId = ""
    @State private var spotifyClientSecret = ""
    @State private var spotifyRefreshToken = ""
    @State private var slackWebhookUrl = ""
    @State private var telegramBotToken = ""
    @State private var telegramChatId = ""
    @State private var webhookUrl = ""
    @State private var customInstructions = ""
    @State private var status = ""

    var body: some View {
        ScrollView {
        VStack(alignment: .leading, spacing: 14) {
            Text("Marrow setup")
                .font(.system(size: 22, weight: .semibold))
            Text("Sign in for hosted Marrow Cloud services, or run locally with Ollama/BYOK. Local mode does not require an account.")
                .foregroundStyle(.secondary)
                .font(.system(size: 13))

            Text("Account")
                .font(.system(size: 13, weight: .semibold))
            HStack {
                TextField("Marrow Cloud API URL", text: $marrowCloudApiUrl)
                    .textFieldStyle(.roundedBorder)
                SecureField("Marrow Cloud token", text: $marrowCloudToken)
                    .textFieldStyle(.roundedBorder)
            }
            Text(marrowCloudToken.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? "Local/free mode. Hosted Marrow Cloud models and voice need sign-in for abuse/rate limits." : "Signed in. Hosted Marrow Cloud services are available when your plan allows them.")
                .foregroundStyle(.secondary)
                .font(.system(size: 12))

            Text("Local fallback")
                .font(.system(size: 13, weight: .semibold))
            TextField("Ollama base URL", text: $ollamaBaseUrl)
                .textFieldStyle(.roundedBorder)
            Text("For a fully free/no-auth setup, run Ollama locally. Marrow will not fail just because cloud is unavailable.")
                .foregroundStyle(.secondary)
                .font(.system(size: 11))

            Text("Privacy and sync")
                .font(.system(size: 13, weight: .semibold))
            Toggle("Sync memory to cloud", isOn: $memoryCloudSync)
            Toggle("Sync conversations/messages to cloud", isOn: $conversationCloudSync)
            Toggle("Allow selected redacted examples to improve Marrow", isOn: $trainingOptIn)
            Toggle("Send Marrow operational telemetry", isOn: $telemetry)

            DisclosureGroup("Advanced BYOK providers") {
                VStack(alignment: .leading, spacing: 10) {
                    SecureField("OpenAI API key", text: $openAIKey)
                        .textFieldStyle(.roundedBorder)
                    HStack {
                        SecureField("Anthropic API key", text: $anthropicKey)
                            .textFieldStyle(.roundedBorder)
                        SecureField("OpenRouter API key", text: $openRouterKey)
                            .textFieldStyle(.roundedBorder)
                    }
                    HStack {
                        SecureField("Gemini API key", text: $geminiKey)
                            .textFieldStyle(.roundedBorder)
                        SecureField("DeepSeek API key", text: $deepSeekKey)
                            .textFieldStyle(.roundedBorder)
                    }
                    HStack {
                        SecureField("Groq API key", text: $groqKey)
                            .textFieldStyle(.roundedBorder)
                        SecureField("Mistral API key", text: $mistralKey)
                            .textFieldStyle(.roundedBorder)
                    }
                }
            }

            Text("Voice, search, and memory")
                .font(.system(size: 13, weight: .semibold))
            SecureField("Deepgram API key (recommended for realtime voice)", text: $deepgramKey)
                .textFieldStyle(.roundedBorder)
            HStack {
                SecureField("Exa API key (web search)", text: $exaKey)
                    .textFieldStyle(.roundedBorder)
                SecureField("RetainDB API key", text: $retainDbKey)
                    .textFieldStyle(.roundedBorder)
            }
            TextField("Deepgram speech model", text: $deepgramModel)
                .textFieldStyle(.roundedBorder)

            HStack {
                TextField("Default model", text: $defaultModel)
                    .textFieldStyle(.roundedBorder)
                TextField("Agent model", text: $agentModel)
                    .textFieldStyle(.roundedBorder)
            }

            Toggle("Use Deepgram for TTS when available", isOn: $deepgramTTS)
            Toggle("Enable always-listening wake word", isOn: $wakeWord)

            Text("Email")
                .font(.system(size: 13, weight: .semibold))
            HStack {
                TextField("Email address", text: $emailAddress)
                    .textFieldStyle(.roundedBorder)
                SecureField("Email app password", text: $emailPassword)
                    .textFieldStyle(.roundedBorder)
            }
            HStack {
                TextField("IMAP host", text: $imapHost)
                    .textFieldStyle(.roundedBorder)
                TextField("IMAP port", text: $imapPort)
                    .textFieldStyle(.roundedBorder)
                    .frame(width: 90)
            }
            HStack {
                TextField("SMTP host", text: $smtpHost)
                    .textFieldStyle(.roundedBorder)
                TextField("SMTP port", text: $smtpPort)
                    .textFieldStyle(.roundedBorder)
                    .frame(width: 90)
            }

            Text("Calendar, music, and notifications")
                .font(.system(size: 13, weight: .semibold))
            HStack {
                TextField("Google Calendar client ID", text: $googleCalendarClientId)
                    .textFieldStyle(.roundedBorder)
                SecureField("Google Calendar client secret", text: $googleCalendarClientSecret)
                    .textFieldStyle(.roundedBorder)
            }
            SecureField("Google Calendar refresh token", text: $googleCalendarRefreshToken)
                .textFieldStyle(.roundedBorder)
            HStack {
                TextField("Spotify client ID", text: $spotifyClientId)
                    .textFieldStyle(.roundedBorder)
                SecureField("Spotify client secret", text: $spotifyClientSecret)
                    .textFieldStyle(.roundedBorder)
            }
            SecureField("Spotify refresh token", text: $spotifyRefreshToken)
                .textFieldStyle(.roundedBorder)
            SecureField("Slack webhook URL", text: $slackWebhookUrl)
                .textFieldStyle(.roundedBorder)
            HStack {
                SecureField("Telegram bot token", text: $telegramBotToken)
                    .textFieldStyle(.roundedBorder)
                TextField("Telegram chat ID", text: $telegramChatId)
                    .textFieldStyle(.roundedBorder)
            }
            TextField("Generic webhook URL", text: $webhookUrl)
                .textFieldStyle(.roundedBorder)

            Text("Personal instructions / persona")
                .font(.system(size: 13, weight: .semibold))
            TextEditor(text: $customInstructions)
                .font(.system(size: 12))
                .frame(height: 110)
                .overlay(RoundedRectangle(cornerRadius: 6).stroke(Color.secondary.opacity(0.35)))
            Text("Saved to ~/.marrow/custom_capabilities.md and injected into Marrow's system prompt.")
                .foregroundStyle(.secondary)
                .font(.system(size: 11))

            HStack {
                Button("Open skills folder") {
                    NSWorkspace.shared.open(MarrowSettingsStore.bundledSkillsDir)
                }
                Button("Open config folder") {
                    try? FileManager.default.createDirectory(at: MarrowSettingsStore.marrowDir, withIntermediateDirectories: true)
                    NSWorkspace.shared.open(MarrowSettingsStore.marrowDir)
                }
            }

            if !status.isEmpty {
                Text(status)
                    .foregroundStyle(.orange)
                    .font(.system(size: 12))
            }

            HStack {
                Spacer()
                Button("Later") { dismiss() }
                Button("Save") { save() }
                    .keyboardShortcut(.defaultAction)
            }
        }
        .padding(22)
        }
        .frame(width: 620, height: 820)
        .onAppear(perform: load)
    }

    private func load() {
        let values = MarrowSettingsStore.read()
        marrowCloudApiUrl = values["MARROW_CLOUD_API_URL"] ?? marrowCloudApiUrl
        marrowCloudToken = values["MARROW_CLOUD_TOKEN"] ?? ""
        memoryCloudSync = (values["MARROW_MEMORY_SYNC"] ?? "local") == "cloud"
        conversationCloudSync = (values["MARROW_CONVERSATION_SYNC"] ?? "local") == "cloud"
        trainingOptIn = (values["MARROW_TRAINING_OPT_IN"] ?? "0") == "1"
        telemetry = (values["MARROW_TELEMETRY"] ?? "1") != "0"
        openAIKey = values["OPENAI_API_KEY"] ?? ""
        anthropicKey = values["ANTHROPIC_API_KEY"] ?? ""
        openRouterKey = values["OPENROUTER_API_KEY"] ?? ""
        geminiKey = values["GEMINI_API_KEY"] ?? ""
        deepSeekKey = values["DEEPSEEK_API_KEY"] ?? ""
        groqKey = values["GROQ_API_KEY"] ?? ""
        mistralKey = values["MISTRAL_API_KEY"] ?? ""
        ollamaBaseUrl = values["OLLAMA_BASE_URL"] ?? ollamaBaseUrl
        deepgramKey = values["DEEPGRAM_API_KEY"] ?? ""
        exaKey = values["EXA_API_KEY"] ?? ""
        retainDbKey = values["RETAINDB_API_KEY"] ?? ""
        deepgramModel = values["DEEPGRAM_MODEL"] ?? deepgramModel
        defaultModel = values["DEFAULT_MODEL"] ?? defaultModel
        agentModel = values["AGENT_MODEL"] ?? agentModel
        deepgramTTS = (values["DEEPGRAM_TTS"] ?? (marrowCloudToken.isEmpty ? "0" : "1")) == "1"
        wakeWord = (values["MARROW_WAKE_WORD"] ?? "0") == "1"
        emailAddress = values["EMAIL_ADDRESS"] ?? ""
        emailPassword = values["EMAIL_PASSWORD"] ?? ""
        imapHost = values["IMAP_HOST"] ?? ""
        imapPort = values["IMAP_PORT"] ?? imapPort
        smtpHost = values["SMTP_HOST"] ?? ""
        smtpPort = values["SMTP_PORT"] ?? smtpPort
        googleCalendarClientId = values["GOOGLE_CALENDAR_CLIENT_ID"] ?? ""
        googleCalendarClientSecret = values["GOOGLE_CALENDAR_CLIENT_SECRET"] ?? ""
        googleCalendarRefreshToken = values["GOOGLE_CALENDAR_REFRESH_TOKEN"] ?? ""
        spotifyClientId = values["SPOTIFY_CLIENT_ID"] ?? ""
        spotifyClientSecret = values["SPOTIFY_CLIENT_SECRET"] ?? ""
        spotifyRefreshToken = values["SPOTIFY_REFRESH_TOKEN"] ?? ""
        slackWebhookUrl = values["SLACK_WEBHOOK_URL"] ?? ""
        telegramBotToken = values["TELEGRAM_BOT_TOKEN"] ?? ""
        telegramChatId = values["TELEGRAM_CHAT_ID"] ?? ""
        webhookUrl = values["MARROW_WEBHOOK_URL"] ?? ""
        customInstructions = MarrowSettingsStore.readCustomCapabilities()
    }

    private func save() {
        do {
            let hasCloud = !marrowCloudToken.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            let savedDefault = defaultModel.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                ? (hasCloud ? "marrow/gpt-4o-mini" : "ollama/llama3.1")
                : defaultModel.trimmingCharacters(in: .whitespacesAndNewlines)
            let savedAgent = agentModel.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                ? (hasCloud ? "marrow/gpt-4o" : "ollama/llama3.1")
                : agentModel.trimmingCharacters(in: .whitespacesAndNewlines)
            try MarrowSettingsStore.write([
                "MARROW_CLOUD_API_URL": marrowCloudApiUrl.trimmingCharacters(in: .whitespacesAndNewlines),
                "MARROW_CLOUD_TOKEN": marrowCloudToken.trimmingCharacters(in: .whitespacesAndNewlines),
                "MARROW_MEMORY_SYNC": memoryCloudSync ? "cloud" : "local",
                "MARROW_CONVERSATION_SYNC": conversationCloudSync ? "cloud" : "local",
                "MARROW_TRAINING_OPT_IN": trainingOptIn ? "1" : "0",
                "MARROW_TELEMETRY": telemetry ? "1" : "0",
                "OPENAI_API_KEY": openAIKey.trimmingCharacters(in: .whitespacesAndNewlines),
                "ANTHROPIC_API_KEY": anthropicKey.trimmingCharacters(in: .whitespacesAndNewlines),
                "OPENROUTER_API_KEY": openRouterKey.trimmingCharacters(in: .whitespacesAndNewlines),
                "GEMINI_API_KEY": geminiKey.trimmingCharacters(in: .whitespacesAndNewlines),
                "DEEPSEEK_API_KEY": deepSeekKey.trimmingCharacters(in: .whitespacesAndNewlines),
                "GROQ_API_KEY": groqKey.trimmingCharacters(in: .whitespacesAndNewlines),
                "MISTRAL_API_KEY": mistralKey.trimmingCharacters(in: .whitespacesAndNewlines),
                "OLLAMA_BASE_URL": ollamaBaseUrl.trimmingCharacters(in: .whitespacesAndNewlines),
                "DEEPGRAM_API_KEY": deepgramKey.trimmingCharacters(in: .whitespacesAndNewlines),
                "EXA_API_KEY": exaKey.trimmingCharacters(in: .whitespacesAndNewlines),
                "RETAINDB_API_KEY": retainDbKey.trimmingCharacters(in: .whitespacesAndNewlines),
                "DEEPGRAM_USE_CLOUD": hasCloud ? "1" : "",
                "DEEPGRAM_MODEL": deepgramModel.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? "nova-3" : deepgramModel.trimmingCharacters(in: .whitespacesAndNewlines),
                "DEFAULT_MODEL": savedDefault,
                "AGENT_MODEL": savedAgent,
                "DEEPGRAM_TTS": deepgramTTS ? "1" : "0",
                "MARROW_WAKE_WORD": wakeWord ? "1" : "0",
                "EMAIL_ADDRESS": emailAddress.trimmingCharacters(in: .whitespacesAndNewlines),
                "EMAIL_PASSWORD": emailPassword.trimmingCharacters(in: .whitespacesAndNewlines),
                "IMAP_HOST": imapHost.trimmingCharacters(in: .whitespacesAndNewlines),
                "IMAP_PORT": imapPort.trimmingCharacters(in: .whitespacesAndNewlines),
                "SMTP_HOST": smtpHost.trimmingCharacters(in: .whitespacesAndNewlines),
                "SMTP_PORT": smtpPort.trimmingCharacters(in: .whitespacesAndNewlines),
                "GOOGLE_CALENDAR_CLIENT_ID": googleCalendarClientId.trimmingCharacters(in: .whitespacesAndNewlines),
                "GOOGLE_CALENDAR_CLIENT_SECRET": googleCalendarClientSecret.trimmingCharacters(in: .whitespacesAndNewlines),
                "GOOGLE_CALENDAR_REFRESH_TOKEN": googleCalendarRefreshToken.trimmingCharacters(in: .whitespacesAndNewlines),
                "SPOTIFY_CLIENT_ID": spotifyClientId.trimmingCharacters(in: .whitespacesAndNewlines),
                "SPOTIFY_CLIENT_SECRET": spotifyClientSecret.trimmingCharacters(in: .whitespacesAndNewlines),
                "SPOTIFY_REFRESH_TOKEN": spotifyRefreshToken.trimmingCharacters(in: .whitespacesAndNewlines),
                "SLACK_WEBHOOK_URL": slackWebhookUrl.trimmingCharacters(in: .whitespacesAndNewlines),
                "TELEGRAM_BOT_TOKEN": telegramBotToken.trimmingCharacters(in: .whitespacesAndNewlines),
                "TELEGRAM_CHAT_ID": telegramChatId.trimmingCharacters(in: .whitespacesAndNewlines),
                "MARROW_WEBHOOK_URL": webhookUrl.trimmingCharacters(in: .whitespacesAndNewlines)
            ])
            try MarrowSettingsStore.writeCustomCapabilities(customInstructions)
            dismiss()
        } catch {
            status = error.localizedDescription
        }
    }
}

@MainActor
final class SettingsWindowController {
    static let shared = SettingsWindowController()
    private var window: NSWindow?

    func show() {
        if let window {
            window.makeKeyAndOrderFront(nil)
            NSApp.activate(ignoringOtherApps: true)
            return
        }
        let window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 620, height: 820),
            styleMask: [.titled, .closable, .fullSizeContentView],
            backing: .buffered,
            defer: false
        )
        window.title = "Marrow Setup"
        window.center()
        window.contentView = NSHostingView(rootView: SettingsView())
        window.isReleasedWhenClosed = false
        self.window = window
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }
}
