import SwiftUI
import AppKit
import Foundation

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
            "OPENAI_API_KEY", "ANTHROPIC_API_KEY", "OPENROUTER_API_KEY",
            "GEMINI_API_KEY", "DEEPSEEK_API_KEY", "GROQ_API_KEY", "MISTRAL_API_KEY"
        ]
        return !hasCloudDeviceSession(values)
            && hostedKeys.allSatisfy { (values[$0] ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
            && !hasLocalModel(values)
    }

    static func hasCloudDeviceSession(_ values: [String: String]) -> Bool {
        !(values["MARROW_CLOUD_TOKEN"] ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            && !(values["MARROW_CLOUD_DEVICE_SECRET"] ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    static func hasLocalModel(_ values: [String: String]) -> Bool {
        (values["DEFAULT_MODEL"] ?? "").hasPrefix("ollama/")
            || (values["AGENT_MODEL"] ?? "").hasPrefix("ollama/")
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
            "MARROW_CLOUD_API_URL", "MARROW_CLOUD_TOKEN", "MARROW_CLOUD_REFRESH_TOKEN", "MARROW_CLOUD_DEVICE_SECRET",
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

private struct DeviceStartResponse: Decodable {
    let device_code: String
    let device_secret: String?
    let verification_uri: String
    let interval: Int?
}

private struct DevicePollResponse: Decodable {
    let approved: Bool?
    let access_token: String?
    let refresh_token: String?
}

private struct EntitlementResponse: Decodable {
    let name: String?
    let hosted_model_default: String?
}

private enum CloudHttpError: Error {
    case invalidUrl
    case expired
    case http(Int, String)
}

struct SettingsView: View {
    @Environment(\.dismiss) private var dismiss

    @State private var openAIKey = ""
    @State private var marrowCloudApiUrl = "https://marrow-cloud.alameencodes.workers.dev"
    @State private var marrowCloudToken = ""
    @State private var marrowCloudRefreshToken = ""
    @State private var marrowCloudDeviceSecret = ""
    @State private var signInBusy = false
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

    private var hasCloudDeviceSession: Bool {
        !marrowCloudToken.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            && !marrowCloudDeviceSecret.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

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
                Button(signInBusy ? "Signing in..." : (hasCloudDeviceSession ? "Refresh sign-in" : "Sign in with Firebase")) {
                    Task { await signInCloud() }
                }
                .disabled(signInBusy)
            }
            Text(hasCloudDeviceSession ? "Signed in. Hosted Marrow Cloud services are available under your plan limits." : (marrowCloudToken.isEmpty ? "Local/free mode. Hosted models and voice turn on after sign-in." : "Cloud session needs refresh. Sign in again to bind this Mac securely."))
                .foregroundStyle(.secondary)
                .font(.system(size: 12))
            DisclosureGroup("Advanced account tokens") {
                SecureField("Marrow Cloud token", text: $marrowCloudToken)
                    .textFieldStyle(.roundedBorder)
                SecureField("Refresh token", text: $marrowCloudRefreshToken)
                    .textFieldStyle(.roundedBorder)
                SecureField("Device secret", text: $marrowCloudDeviceSecret)
                    .textFieldStyle(.roundedBorder)
            }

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
        marrowCloudRefreshToken = values["MARROW_CLOUD_REFRESH_TOKEN"] ?? ""
        marrowCloudDeviceSecret = values["MARROW_CLOUD_DEVICE_SECRET"] ?? ""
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
        deepgramTTS = (values["DEEPGRAM_TTS"] ?? (MarrowSettingsStore.hasCloudDeviceSession(values) ? "1" : "0")) == "1"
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

    private func signInCloud() async {
        let apiUrl = marrowCloudApiUrl.trimmingCharacters(in: .whitespacesAndNewlines).trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        guard !apiUrl.isEmpty else {
            status = "Enter your Marrow Cloud API URL first."
            return
        }

        signInBusy = true
        defer { signInBusy = false }

        do {
            status = "Starting Firebase sign-in..."
            let startBody: [String: String] = [
                "device_name": Host.current().localizedName ?? "Mac",
                "platform": "macos",
            ]
            let startData = try await postJson("\(apiUrl)/v1/device/start", body: startBody)
            let start = try JSONDecoder().decode(DeviceStartResponse.self, from: startData)
            guard !start.device_code.isEmpty, !start.verification_uri.isEmpty else {
                status = "Cloud sign-in response was missing a device code."
                return
            }

            if let url = URL(string: start.verification_uri) {
                NSWorkspace.shared.open(url)
            }
            status = "Browser opened. Finish Firebase sign-in, then keep this window open."
            let interval = max(start.interval ?? 3, 2)

            for attempt in 0..<120 {
                try await Task.sleep(nanoseconds: UInt64(interval) * 1_000_000_000)
                if attempt > 0 && attempt % 5 == 0 {
                    status = "Waiting for Firebase sign-in... \(attempt * interval)s"
                }

                let pollBody = [
                    "device_code": start.device_code,
                    "device_secret": start.device_secret ?? "",
                ]
                let pollData: Data
                do {
                    pollData = try await postJson("\(apiUrl)/v1/device/poll", body: pollBody)
                } catch CloudHttpError.expired {
                    status = "Cloud sign-in expired. Try again."
                    return
                } catch {
                    continue
                }

                let poll = try JSONDecoder().decode(DevicePollResponse.self, from: pollData)
                guard poll.approved == true else { continue }
                guard let token = poll.access_token, !token.isEmpty else {
                    status = "Cloud sign-in finished but no token was returned."
                    return
                }

                marrowCloudToken = token
                marrowCloudRefreshToken = poll.refresh_token ?? ""
                marrowCloudDeviceSecret = start.device_secret ?? ""
                defaultModel = "marrow/gpt-4o-mini"
                agentModel = "marrow/gpt-5.4"
                deepgramTTS = true
                try saveCloudTokens(apiUrl: apiUrl)
                await refreshCloudPlanStatus()
                status = "Signed in with Firebase. Restart Marrow to load hosted model and voice settings."
                return
            }

            status = "Cloud sign-in timed out. Try again."
        } catch {
            status = "Cloud sign-in failed: \(describeCloudError(error))"
        }
    }

    private func refreshCloudPlanStatus() async {
        let apiUrl = marrowCloudApiUrl.trimmingCharacters(in: .whitespacesAndNewlines).trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        guard let url = URL(string: "\(apiUrl)/v1/entitlements"), !marrowCloudToken.isEmpty else { return }
        var req = URLRequest(url: url)
        req.setValue("Bearer \(marrowCloudToken)", forHTTPHeaderField: "Authorization")
        do {
            let (data, response) = try await URLSession.shared.data(for: req)
            guard (response as? HTTPURLResponse)?.statusCode == 200 else { return }
            let entitlement = try JSONDecoder().decode(EntitlementResponse.self, from: data)
            let model = entitlement.hosted_model_default ?? ""
            status = model.isEmpty
                ? "Signed in: \(entitlement.name ?? "Marrow Cloud")."
                : "Signed in: \(entitlement.name ?? "Marrow Cloud"). Hosted model: \(model)."
        } catch {
            // Keep signed-in state visible if the network is unavailable.
        }
    }

    private func saveCloudTokens(apiUrl: String) throws {
        try MarrowSettingsStore.write([
            "MARROW_CLOUD_API_URL": apiUrl,
            "MARROW_CLOUD_TOKEN": marrowCloudToken,
            "MARROW_CLOUD_REFRESH_TOKEN": marrowCloudRefreshToken,
            "MARROW_CLOUD_DEVICE_SECRET": marrowCloudDeviceSecret,
            "MARROW_MEMORY_SYNC": "local",
            "MARROW_CONVERSATION_SYNC": "local",
            "MARROW_TRAINING_OPT_IN": "0",
            "MARROW_TELEMETRY": "1",
            "DEEPGRAM_USE_CLOUD": "1",
            "DEEPGRAM_TTS": "1",
            "DEFAULT_MODEL": "marrow/gpt-4o-mini",
            "AGENT_MODEL": "marrow/gpt-5.4",
        ])
    }

    private func postJson(_ urlString: String, body: [String: String]) async throws -> Data {
        guard let url = URL(string: urlString) else { throw CloudHttpError.invalidUrl }
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = try JSONSerialization.data(withJSONObject: body)
        let (data, response) = try await URLSession.shared.data(for: req)
        let statusCode = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(statusCode) else {
            if statusCode == 410 { throw CloudHttpError.expired }
            throw CloudHttpError.http(statusCode, extractJsonError(data))
        }
        return data
    }

    private func extractJsonError(_ data: Data) -> String {
        guard
            let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
            let error = obj["error"] as? String
        else { return "" }
        return error
    }

    private func describeCloudError(_ error: Error) -> String {
        if case CloudHttpError.http(let statusCode, let message) = error {
            if message == "firebase_web_auth_not_configured" {
                return "Firebase sign-in is not configured yet."
            }
            if message == "whop_auth_removed_use_firebase" {
                return "Legacy Whop login was removed. Sign-in now uses Firebase."
            }
            return message.isEmpty ? "HTTP \(statusCode)" : "\(message) (\(statusCode))"
        }
        return error.localizedDescription
    }

    private func save() {
        do {
            let hasCloud = hasCloudDeviceSession
            let savedDefault = defaultModel.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                ? (hasCloud ? "marrow/gpt-4o-mini" : "ollama/llama3.1")
                : defaultModel.trimmingCharacters(in: .whitespacesAndNewlines)
            let savedAgent = agentModel.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                ? (hasCloud ? "marrow/gpt-4o" : "ollama/llama3.1")
                : agentModel.trimmingCharacters(in: .whitespacesAndNewlines)
            try MarrowSettingsStore.write([
                "MARROW_CLOUD_API_URL": marrowCloudApiUrl.trimmingCharacters(in: .whitespacesAndNewlines),
                "MARROW_CLOUD_TOKEN": marrowCloudToken.trimmingCharacters(in: .whitespacesAndNewlines),
                "MARROW_CLOUD_REFRESH_TOKEN": marrowCloudRefreshToken.trimmingCharacters(in: .whitespacesAndNewlines),
                "MARROW_CLOUD_DEVICE_SECRET": marrowCloudDeviceSecret.trimmingCharacters(in: .whitespacesAndNewlines),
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
