using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Net.Http;
using System.Text;
using System.Text.Json;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Input;

namespace Marrow.UI;

public partial class SettingsWindow : Window
{
    private static readonly string ConfigDir =
        Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".marrow");

    private static readonly string EnvPath = Path.Combine(ConfigDir, ".env");
    private static readonly string CustomCapabilitiesPath = Path.Combine(ConfigDir, "custom_capabilities.md");
    private static readonly string SkillsPath = Path.Combine(AppContext.BaseDirectory, "brain", "skills");
    private static readonly HttpClient Http = new() { Timeout = TimeSpan.FromSeconds(20) };

    public SettingsWindow()
    {
        InitializeComponent();
        ClampInitialSize();
        SettingsScroll.PreviewMouseWheel += ScrollViewer_PreviewMouseWheel;
        LoadExisting();
    }

    private void ClampInitialSize()
    {
        var work = SystemParameters.WorkArea;
        MaxHeight = Math.Max(MinHeight, work.Height - 64);
        MaxWidth = Math.Max(MinWidth, work.Width - 64);
        Height = Math.Min(Height, MaxHeight);
        Width = Math.Min(Width, MaxWidth);
    }

    private static void ScrollViewer_PreviewMouseWheel(object sender, MouseWheelEventArgs e)
    {
        if (sender is not System.Windows.Controls.ScrollViewer scroll) return;
        var notches = Math.Clamp(Math.Abs(e.Delta) / 120.0, 0.25, 2.0);
        var direction = e.Delta > 0 ? -1 : 1;
        scroll.ScrollToVerticalOffset(scroll.VerticalOffset + direction * 40 * notches);
        e.Handled = true;
    }

    public static bool NeedsOnboarding()
    {
        var values = ReadEnv();
        var hasHostedKey =
            HasCloudDeviceSession(values) ||
            HasValue(values, "OPENAI_API_KEY") ||
            HasValue(values, "ANTHROPIC_API_KEY") ||
            HasValue(values, "OPENROUTER_API_KEY") ||
            HasValue(values, "GEMINI_API_KEY") ||
            HasValue(values, "DEEPSEEK_API_KEY") ||
            HasValue(values, "GROQ_API_KEY") ||
            HasValue(values, "MISTRAL_API_KEY");
        return !hasHostedKey && !HasLocalModel(values);
    }

    private void LoadExisting()
    {
        var values = ReadEnv();
        if (values.TryGetValue("MARROW_CLOUD_API_URL", out var cloudUrl)) MarrowCloudApiUrlBox.Text = cloudUrl;
        if (values.TryGetValue("MARROW_CLOUD_TOKEN", out var cloudToken)) MarrowCloudTokenBox.Password = cloudToken;
        var hasCloudToken = HasValue(values, "MARROW_CLOUD_TOKEN");
        var hasCloudDeviceSession = HasCloudDeviceSession(values);
        ApplyAccountState(hasCloudDeviceSession);
        if (hasCloudToken && !hasCloudDeviceSession)
        {
            PlanStatusText.Text = "Cloud session needs refresh. Sign in again to bind this desktop securely.";
            ModeBadgeText.Text = "Cloud sign-in refresh needed";
            SignInCloudButton.Content = "Refresh sign-in";
        }
        else if (hasCloudDeviceSession)
        {
            _ = RefreshCloudPlanStatusAsync();
        }
        if (values.TryGetValue("OPENAI_API_KEY", out var openAi)) OpenAiKeyBox.Password = openAi;
        if (values.TryGetValue("ANTHROPIC_API_KEY", out var anthropic)) AnthropicKeyBox.Password = anthropic;
        if (values.TryGetValue("OPENROUTER_API_KEY", out var openRouter)) OpenRouterKeyBox.Password = openRouter;
        if (values.TryGetValue("GEMINI_API_KEY", out var gemini)) GeminiKeyBox.Password = gemini;
        if (values.TryGetValue("DEEPSEEK_API_KEY", out var deepSeek)) DeepSeekKeyBox.Password = deepSeek;
        if (values.TryGetValue("GROQ_API_KEY", out var groq)) GroqKeyBox.Password = groq;
        if (values.TryGetValue("MISTRAL_API_KEY", out var mistral)) MistralKeyBox.Password = mistral;
        if (values.TryGetValue("DEEPGRAM_API_KEY", out var deepgram)) DeepgramKeyBox.Password = deepgram;
        if (values.TryGetValue("EXA_API_KEY", out var exa)) ExaKeyBox.Password = exa;
        if (values.TryGetValue("RETAINDB_API_KEY", out var retain)) RetainDbKeyBox.Password = retain;
        if (values.TryGetValue("OLLAMA_BASE_URL", out var ollama) && !string.IsNullOrWhiteSpace(ollama))
            OllamaBaseUrlBox.Text = ollama;
        if (values.TryGetValue("EMAIL_ADDRESS", out var emailAddress)) EmailAddressBox.Text = emailAddress;
        if (values.TryGetValue("EMAIL_PASSWORD", out var emailPassword)) EmailPasswordBox.Password = emailPassword;
        if (values.TryGetValue("IMAP_HOST", out var imapHost)) ImapHostBox.Text = imapHost;
        if (values.TryGetValue("IMAP_PORT", out var imapPort)) ImapPortBox.Text = imapPort;
        if (values.TryGetValue("SMTP_HOST", out var smtpHost)) SmtpHostBox.Text = smtpHost;
        if (values.TryGetValue("SMTP_PORT", out var smtpPort)) SmtpPortBox.Text = smtpPort;
        if (values.TryGetValue("GOOGLE_CALENDAR_CLIENT_ID", out var googleClientId)) GoogleCalendarClientIdBox.Text = googleClientId;
        if (values.TryGetValue("GOOGLE_CALENDAR_CLIENT_SECRET", out var googleClientSecret)) GoogleCalendarClientSecretBox.Password = googleClientSecret;
        if (values.TryGetValue("GOOGLE_CALENDAR_REFRESH_TOKEN", out var googleRefreshToken)) GoogleCalendarRefreshTokenBox.Password = googleRefreshToken;
        if (values.TryGetValue("SPOTIFY_CLIENT_ID", out var spotifyClientId)) SpotifyClientIdBox.Text = spotifyClientId;
        if (values.TryGetValue("SPOTIFY_CLIENT_SECRET", out var spotifyClientSecret)) SpotifyClientSecretBox.Password = spotifyClientSecret;
        if (values.TryGetValue("SPOTIFY_REFRESH_TOKEN", out var spotifyRefreshToken)) SpotifyRefreshTokenBox.Password = spotifyRefreshToken;
        if (values.TryGetValue("SLACK_WEBHOOK_URL", out var slackWebhook)) SlackWebhookBox.Password = slackWebhook;
        if (values.TryGetValue("TELEGRAM_BOT_TOKEN", out var telegramBotToken)) TelegramBotTokenBox.Password = telegramBotToken;
        if (values.TryGetValue("TELEGRAM_CHAT_ID", out var telegramChatId)) TelegramChatIdBox.Text = telegramChatId;
        if (values.TryGetValue("MARROW_WEBHOOK_URL", out var webhookUrl)) WebhookUrlBox.Password = webhookUrl;
        if (values.TryGetValue("DEEPGRAM_MODEL", out var deepgramModel) && !string.IsNullOrWhiteSpace(deepgramModel))
            DeepgramModelBox.Text = deepgramModel;
        if (values.TryGetValue("DEFAULT_MODEL", out var defaultModel) && !string.IsNullOrWhiteSpace(defaultModel))
            DefaultModelBox.Text = defaultModel;
        if (values.TryGetValue("AGENT_MODEL", out var agentModel) && !string.IsNullOrWhiteSpace(agentModel))
            AgentModelBox.Text = agentModel;
        if (values.TryGetValue("DEEPGRAM_TTS", out var dgTts))
            DeepgramTtsBox.IsChecked = dgTts == "1" || dgTts.Equals("true", StringComparison.OrdinalIgnoreCase);
        else if (HasCloudDeviceSession(values))
            DeepgramTtsBox.IsChecked = true;
        MemoryCloudSyncBox.IsChecked = (values.TryGetValue("MARROW_MEMORY_SYNC", out var memorySync) ? memorySync : "local")
            .Equals("cloud", StringComparison.OrdinalIgnoreCase);
        ConversationCloudSyncBox.IsChecked = (values.TryGetValue("MARROW_CONVERSATION_SYNC", out var conversationSync) ? conversationSync : "local")
            .Equals("cloud", StringComparison.OrdinalIgnoreCase);
        TrainingOptInBox.IsChecked = EnvFlag(values, "MARROW_TRAINING_OPT_IN", false);
        TelemetryBox.IsChecked = EnvFlag(values, "MARROW_TELEMETRY", true);
        if (File.Exists(CustomCapabilitiesPath))
            CustomInstructionsBox.Text = File.ReadAllText(CustomCapabilitiesPath);
    }

    private void Save_Click(object sender, RoutedEventArgs e)
    {
        var openAiKey = OpenAiKeyBox.Password.Trim();
        var marrowCloudToken = MarrowCloudTokenBox.Password.Trim();
        var anthropicKey = AnthropicKeyBox.Password.Trim();
        var openRouterKey = OpenRouterKeyBox.Password.Trim();
        var geminiKey = GeminiKeyBox.Password.Trim();
        var deepSeekKey = DeepSeekKeyBox.Password.Trim();
        var groqKey = GroqKeyBox.Password.Trim();
        var mistralKey = MistralKeyBox.Password.Trim();
        var defaultModel = NormalizeDefaultModel(DefaultModelBox.Text.Trim(), marrowCloudToken, openAiKey, anthropicKey, openRouterKey, geminiKey, deepSeekKey, groqKey, mistralKey);
        var agentModel = NormalizeAgentModel(AgentModelBox.Text.Trim(), marrowCloudToken, openAiKey, anthropicKey, openRouterKey, geminiKey, deepSeekKey, groqKey, mistralKey);
        var hasLocalModel = defaultModel.StartsWith("ollama/", StringComparison.OrdinalIgnoreCase) ||
                            agentModel.StartsWith("ollama/", StringComparison.OrdinalIgnoreCase);

        if (string.IsNullOrWhiteSpace(openAiKey) &&
            string.IsNullOrWhiteSpace(marrowCloudToken) &&
            string.IsNullOrWhiteSpace(anthropicKey) &&
            string.IsNullOrWhiteSpace(openRouterKey) &&
            string.IsNullOrWhiteSpace(geminiKey) &&
            string.IsNullOrWhiteSpace(deepSeekKey) &&
            string.IsNullOrWhiteSpace(groqKey) &&
            string.IsNullOrWhiteSpace(mistralKey) &&
            !hasLocalModel)
        {
            StatusText.Text = "Sign in to Marrow Cloud, add a model key, or set Default/Agent model to an ollama/* local model.";
            return;
        }

        Directory.CreateDirectory(ConfigDir);
        var lines = File.Exists(EnvPath)
            ? File.ReadAllLines(EnvPath).ToList()
            : new List<string>();

        Upsert(lines, "MARROW_CLOUD_API_URL", MarrowCloudApiUrlBox.Text.Trim());
        Upsert(lines, "MARROW_CLOUD_TOKEN", marrowCloudToken);
        Upsert(lines, "MARROW_MEMORY_SYNC", MemoryCloudSyncBox.IsChecked == true ? "cloud" : "local");
        Upsert(lines, "MARROW_CONVERSATION_SYNC", ConversationCloudSyncBox.IsChecked == true ? "cloud" : "local");
        Upsert(lines, "MARROW_TRAINING_OPT_IN", TrainingOptInBox.IsChecked == true ? "1" : "0");
        Upsert(lines, "MARROW_TELEMETRY", TelemetryBox.IsChecked == true ? "1" : "0");
        Upsert(lines, "OPENAI_API_KEY", openAiKey);
        Upsert(lines, "ANTHROPIC_API_KEY", anthropicKey);
        Upsert(lines, "OPENROUTER_API_KEY", openRouterKey);
        Upsert(lines, "GEMINI_API_KEY", geminiKey);
        Upsert(lines, "DEEPSEEK_API_KEY", deepSeekKey);
        Upsert(lines, "GROQ_API_KEY", groqKey);
        Upsert(lines, "MISTRAL_API_KEY", mistralKey);
        Upsert(lines, "DEEPGRAM_API_KEY", DeepgramKeyBox.Password.Trim());
        Upsert(lines, "EXA_API_KEY", ExaKeyBox.Password.Trim());
        Upsert(lines, "RETAINDB_API_KEY", RetainDbKeyBox.Password.Trim());
        Upsert(lines, "OLLAMA_BASE_URL", OllamaBaseUrlBox.Text.Trim());
        Upsert(lines, "EMAIL_ADDRESS", EmailAddressBox.Text.Trim());
        Upsert(lines, "EMAIL_PASSWORD", EmailPasswordBox.Password.Trim());
        Upsert(lines, "IMAP_HOST", ImapHostBox.Text.Trim());
        Upsert(lines, "IMAP_PORT", ImapPortBox.Text.Trim());
        Upsert(lines, "SMTP_HOST", SmtpHostBox.Text.Trim());
        Upsert(lines, "SMTP_PORT", SmtpPortBox.Text.Trim());
        Upsert(lines, "GOOGLE_CALENDAR_CLIENT_ID", GoogleCalendarClientIdBox.Text.Trim());
        Upsert(lines, "GOOGLE_CALENDAR_CLIENT_SECRET", GoogleCalendarClientSecretBox.Password.Trim());
        Upsert(lines, "GOOGLE_CALENDAR_REFRESH_TOKEN", GoogleCalendarRefreshTokenBox.Password.Trim());
        Upsert(lines, "SPOTIFY_CLIENT_ID", SpotifyClientIdBox.Text.Trim());
        Upsert(lines, "SPOTIFY_CLIENT_SECRET", SpotifyClientSecretBox.Password.Trim());
        Upsert(lines, "SPOTIFY_REFRESH_TOKEN", SpotifyRefreshTokenBox.Password.Trim());
        Upsert(lines, "SLACK_WEBHOOK_URL", SlackWebhookBox.Password.Trim());
        Upsert(lines, "TELEGRAM_BOT_TOKEN", TelegramBotTokenBox.Password.Trim());
        Upsert(lines, "TELEGRAM_CHAT_ID", TelegramChatIdBox.Text.Trim());
        Upsert(lines, "MARROW_WEBHOOK_URL", WebhookUrlBox.Password.Trim());
        Upsert(lines, "DEEPGRAM_MODEL", string.IsNullOrWhiteSpace(DeepgramModelBox.Text) ? "nova-3" : DeepgramModelBox.Text.Trim());
        Upsert(lines, "DEEPGRAM_USE_CLOUD", string.IsNullOrWhiteSpace(marrowCloudToken) ? "" : "1");
        Upsert(lines, "DEFAULT_MODEL", defaultModel);
        Upsert(lines, "AGENT_MODEL", agentModel);
        Upsert(lines, "DEEPGRAM_TTS", DeepgramTtsBox.IsChecked == true ? "1" : "0");

        File.WriteAllLines(EnvPath, lines.Where(l => !string.IsNullOrWhiteSpace(l)));
        File.WriteAllText(CustomCapabilitiesPath, CustomInstructionsBox.Text.Trim());
        DialogResult = true;
        Close();
    }

    private void OpenSkills_Click(object sender, RoutedEventArgs e)
    {
        Directory.CreateDirectory(SkillsPath);
        Process.Start(new ProcessStartInfo { FileName = SkillsPath, UseShellExecute = true });
    }

    private async void SignInCloud_Click(object sender, RoutedEventArgs e)
    {
        SignInCloudButton.IsEnabled = false;
        try
        {
            var apiUrl = MarrowCloudApiUrlBox.Text.Trim().TrimEnd('/');
            if (string.IsNullOrWhiteSpace(apiUrl))
            {
                StatusText.Text = "Enter your Marrow Cloud API URL first.";
                SignInCloudButton.IsEnabled = true;
                return;
            }

            StatusText.Text = "Starting Firebase sign-in...";
            var startPayload = JsonSerializer.Serialize(new
            {
                device_name = Environment.MachineName,
                platform = "windows"
            });
            using var startResponse = await Http.PostAsync(
                $"{apiUrl}/v1/device/start",
                new StringContent(startPayload, Encoding.UTF8, "application/json"));
            var startText = await startResponse.Content.ReadAsStringAsync();
            if (!startResponse.IsSuccessStatusCode)
            {
                StatusText.Text = DescribeCloudSignInFailure(startResponse.StatusCode, startText);
                SignInCloudButton.IsEnabled = true;
                return;
            }

            using var startDoc = JsonDocument.Parse(startText);
            var deviceCode = startDoc.RootElement.GetProperty("device_code").GetString() ?? "";
            var deviceSecret = startDoc.RootElement.TryGetProperty("device_secret", out var secretElement)
                ? secretElement.GetString() ?? ""
                : "";
            var verificationUri = startDoc.RootElement.GetProperty("verification_uri").GetString() ?? "";
            var interval = startDoc.RootElement.TryGetProperty("interval", out var intervalElement)
                ? Math.Max(2, intervalElement.GetInt32())
                : 3;

            if (string.IsNullOrWhiteSpace(deviceCode) || string.IsNullOrWhiteSpace(verificationUri))
            {
                StatusText.Text = "Cloud sign-in response was missing a device code.";
                SignInCloudButton.IsEnabled = true;
                return;
            }

            Process.Start(new ProcessStartInfo { FileName = verificationUri, UseShellExecute = true });
            StatusText.Text = "Browser opened. Finish Firebase sign-in, then keep this window open.";

            for (var attempt = 0; attempt < 120; attempt++)
            {
                await Task.Delay(TimeSpan.FromSeconds(interval));
                if (attempt > 0 && attempt % 5 == 0)
                {
                    StatusText.Text = $"Waiting for Firebase sign-in... {attempt * interval}s";
                }

                var pollPayload = JsonSerializer.Serialize(new { device_code = deviceCode, device_secret = deviceSecret });
                using var pollResponse = await Http.PostAsync(
                    $"{apiUrl}/v1/device/poll",
                    new StringContent(pollPayload, Encoding.UTF8, "application/json"));
                var pollText = await pollResponse.Content.ReadAsStringAsync();
                if (!pollResponse.IsSuccessStatusCode)
                {
                    if ((int)pollResponse.StatusCode == 410)
                    {
                        StatusText.Text = "Cloud sign-in expired. Try again.";
                        SignInCloudButton.IsEnabled = true;
                        return;
                    }
                    continue;
                }

                using var pollDoc = JsonDocument.Parse(pollText);
                if (!pollDoc.RootElement.TryGetProperty("approved", out var approved) || !approved.GetBoolean())
                {
                    continue;
                }

                var token = pollDoc.RootElement.GetProperty("access_token").GetString() ?? "";
                var refresh = pollDoc.RootElement.GetProperty("refresh_token").GetString() ?? "";
                if (string.IsNullOrWhiteSpace(token))
                {
                    StatusText.Text = "Cloud sign-in finished but no token was returned.";
                    return;
                }

                MarrowCloudTokenBox.Password = token;
                SaveCloudTokens(apiUrl, token, refresh, deviceSecret);
                DefaultModelBox.Text = "marrow/gpt-4o-mini";
                AgentModelBox.Text = "marrow/gpt-5.4";
                ApplyAccountState(true);
                await RefreshCloudPlanStatusAsync();
                StatusText.Text = "Signed in with Firebase. Restart Marrow to load hosted model and voice settings.";
                return;
            }

            StatusText.Text = "Cloud sign-in timed out. Try again.";
            SignInCloudButton.IsEnabled = true;
        }
        catch (Exception ex)
        {
            StatusText.Text = $"Cloud sign-in failed: {ex.Message}";
            SignInCloudButton.IsEnabled = true;
        }
    }

    private static string DescribeCloudSignInFailure(System.Net.HttpStatusCode statusCode, string body)
    {
        var error = ExtractJsonError(body);
        if (error == "firebase_web_auth_not_configured")
        {
            return "Firebase sign-in is not configured yet. Add FIREBASE_WEB_API_KEY in Cloudflare.";
        }

        if (error == "whop_auth_removed_use_firebase")
        {
            return "Legacy Whop login was removed. Sign-in now uses Firebase; Whop is billing only.";
        }

        if (!string.IsNullOrWhiteSpace(error))
        {
            return $"Cloud sign-in failed to start: {error} ({(int)statusCode})";
        }

        return $"Cloud sign-in failed to start: {statusCode}";
    }

    private static string ExtractJsonError(string body)
    {
        if (string.IsNullOrWhiteSpace(body)) return "";
        try
        {
            using var doc = JsonDocument.Parse(body);
            return doc.RootElement.TryGetProperty("error", out var error) ? error.GetString() ?? "" : "";
        }
        catch
        {
            return "";
        }
    }

    private void ApplyAccountState(bool signedIn)
    {
        if (signedIn)
        {
            PlanStatusText.Text = "Signed in. Hosted Marrow Cloud services are available under your plan limits.";
            ModeBadgeText.Text = "Cloud signed in";
            AccountBadgeText.Text = "Firebase account connected";
            SignInCloudButton.Content = "Refresh sign-in";
        }
        else
        {
            PlanStatusText.Text = "Local/free mode. Sign in with Firebase to use hosted Marrow Cloud services.";
            ModeBadgeText.Text = "Local/free mode";
            AccountBadgeText.Text = "No account required";
            SignInCloudButton.Content = "Sign in with Firebase";
        }
    }

    private async Task RefreshCloudPlanStatusAsync()
    {
        var apiUrl = MarrowCloudApiUrlBox.Text.Trim().TrimEnd('/');
        var token = MarrowCloudTokenBox.Password.Trim();
        if (string.IsNullOrWhiteSpace(apiUrl) || string.IsNullOrWhiteSpace(token)) return;

        try
        {
            using var req = new HttpRequestMessage(HttpMethod.Get, $"{apiUrl}/v1/entitlements");
            req.Headers.Authorization = new System.Net.Http.Headers.AuthenticationHeaderValue("Bearer", token);
            using var res = await Http.SendAsync(req);
            var body = await res.Content.ReadAsStringAsync();
            if (!res.IsSuccessStatusCode) return;

            using var doc = JsonDocument.Parse(body);
            var root = doc.RootElement;
            var plan = root.TryGetProperty("name", out var nameEl) ? nameEl.GetString() ?? "Marrow Cloud" : "Marrow Cloud";
            var tier = root.TryGetProperty("hosted_model_tier", out var tierEl) ? tierEl.GetString() ?? "" : "";
            var model = root.TryGetProperty("hosted_model_default", out var modelEl) ? modelEl.GetString() ?? "" : "";
            var modelText = string.IsNullOrWhiteSpace(model) ? "" : $" Hosted model: {model}.";
            var tierText = string.IsNullOrWhiteSpace(tier) ? "" : $" {char.ToUpperInvariant(tier[0])}{tier[1..]} tier.";
            PlanStatusText.Text = $"Signed in: {plan}.{tierText}{modelText}";
            if (!string.IsNullOrWhiteSpace(model))
            {
                AccountBadgeText.Text = $"Model: {model}";
            }
        }
        catch
        {
            // Keep the local signed-in state visible if the network is unavailable.
        }
    }

    private void OpenConfig_Click(object sender, RoutedEventArgs e)
    {
        Directory.CreateDirectory(ConfigDir);
        Process.Start(new ProcessStartInfo { FileName = ConfigDir, UseShellExecute = true });
    }

    private void Later_Click(object sender, RoutedEventArgs e)
    {
        DialogResult = false;
        Close();
    }

    public static Dictionary<string, string> ReadEnv()
    {
        var values = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        if (!File.Exists(EnvPath)) return values;

        foreach (var raw in File.ReadAllLines(EnvPath))
        {
            var line = raw.Trim();
            if (line.Length == 0 || line.StartsWith("#")) continue;
            var idx = line.IndexOf('=');
            if (idx <= 0) continue;
            values[line[..idx].Trim()] = line[(idx + 1)..].Trim().Trim('"');
        }
        return values;
    }

    private static void Upsert(List<string> lines, string key, string value)
    {
        var prefix = key + "=";
        var existing = lines.FindIndex(l => l.TrimStart().StartsWith(prefix, StringComparison.OrdinalIgnoreCase));
        if (string.IsNullOrWhiteSpace(value))
        {
            if (existing >= 0) lines.RemoveAt(existing);
            return;
        }
        var line = $"{key}={value}";
        if (existing >= 0) lines[existing] = line;
        else lines.Add(line);
    }

    private static void SaveCloudTokens(string apiUrl, string accessToken, string refreshToken, string deviceSecret)
    {
        Directory.CreateDirectory(ConfigDir);
        var lines = File.Exists(EnvPath)
            ? File.ReadAllLines(EnvPath).ToList()
            : new List<string>();
        Upsert(lines, "MARROW_CLOUD_API_URL", apiUrl);
        Upsert(lines, "MARROW_CLOUD_TOKEN", accessToken);
        Upsert(lines, "MARROW_CLOUD_REFRESH_TOKEN", refreshToken);
        Upsert(lines, "MARROW_CLOUD_DEVICE_SECRET", deviceSecret);
        Upsert(lines, "MARROW_MEMORY_SYNC", "local");
        Upsert(lines, "MARROW_CONVERSATION_SYNC", "local");
        Upsert(lines, "MARROW_TRAINING_OPT_IN", "0");
        Upsert(lines, "MARROW_TELEMETRY", "1");
        Upsert(lines, "DEEPGRAM_USE_CLOUD", "1");
        Upsert(lines, "DEEPGRAM_TTS", "1");
        Upsert(lines, "DEFAULT_MODEL", "marrow/gpt-4o-mini");
        Upsert(lines, "AGENT_MODEL", "marrow/gpt-5.4");
        File.WriteAllLines(EnvPath, lines.Where(l => !string.IsNullOrWhiteSpace(l)));
    }

    private static bool HasValue(Dictionary<string, string> values, string key) =>
        values.TryGetValue(key, out var value) && !string.IsNullOrWhiteSpace(value);

    private static bool HasCloudDeviceSession(Dictionary<string, string> values) =>
        HasValue(values, "MARROW_CLOUD_TOKEN") && HasValue(values, "MARROW_CLOUD_DEVICE_SECRET");

    private static bool EnvFlag(Dictionary<string, string> values, string key, bool fallback)
    {
        if (!values.TryGetValue(key, out var value) || string.IsNullOrWhiteSpace(value)) return fallback;
        return value == "1" || value.Equals("true", StringComparison.OrdinalIgnoreCase) || value.Equals("yes", StringComparison.OrdinalIgnoreCase);
    }

    private static bool HasLocalModel(Dictionary<string, string> values) =>
        (values.TryGetValue("DEFAULT_MODEL", out var defaultModel) && defaultModel.StartsWith("ollama/", StringComparison.OrdinalIgnoreCase)) ||
        (values.TryGetValue("AGENT_MODEL", out var agentModel) && agentModel.StartsWith("ollama/", StringComparison.OrdinalIgnoreCase));

    private static string NormalizeDefaultModel(
        string model,
        string marrowCloudToken,
        string openAiKey,
        string anthropicKey,
        string openRouterKey,
        string geminiKey,
        string deepSeekKey,
        string groqKey,
        string mistralKey)
    {
        if (!string.IsNullOrWhiteSpace(model) && ModelHasAvailableProvider(model, marrowCloudToken, openAiKey))
            return model;
        if (!string.IsNullOrWhiteSpace(marrowCloudToken)) return "marrow/gpt-4o-mini";
        if (!string.IsNullOrWhiteSpace(openAiKey)) return string.IsNullOrWhiteSpace(model) ? "gpt-4o-mini" : model;
        if (!string.IsNullOrWhiteSpace(anthropicKey)) return "claude-3-5-haiku-latest";
        if (!string.IsNullOrWhiteSpace(openRouterKey)) return "openrouter/openai/gpt-4o-mini";
        if (!string.IsNullOrWhiteSpace(geminiKey)) return "gemini-2.0-flash";
        if (!string.IsNullOrWhiteSpace(groqKey)) return "groq/llama-3.3-70b-versatile";
        if (!string.IsNullOrWhiteSpace(deepSeekKey)) return "deepseek-chat";
        if (!string.IsNullOrWhiteSpace(mistralKey)) return "mistral-small-latest";
        return string.IsNullOrWhiteSpace(model) ? "ollama/llama3.1" : model;
    }

    private static string NormalizeAgentModel(
        string model,
        string marrowCloudToken,
        string openAiKey,
        string anthropicKey,
        string openRouterKey,
        string geminiKey,
        string deepSeekKey,
        string groqKey,
        string mistralKey)
    {
        if (!string.IsNullOrWhiteSpace(model) && ModelHasAvailableProvider(model, marrowCloudToken, openAiKey))
            return model;
        if (!string.IsNullOrWhiteSpace(marrowCloudToken)) return "marrow/gpt-5.4";
        if (!string.IsNullOrWhiteSpace(openAiKey)) return string.IsNullOrWhiteSpace(model) ? "gpt-5.4" : model;
        if (!string.IsNullOrWhiteSpace(anthropicKey)) return "claude-sonnet-4-20250514";
        if (!string.IsNullOrWhiteSpace(openRouterKey)) return "openrouter/anthropic/claude-3.5-sonnet";
        if (!string.IsNullOrWhiteSpace(geminiKey)) return "gemini-2.0-flash";
        if (!string.IsNullOrWhiteSpace(groqKey)) return "groq/llama-3.3-70b-versatile";
        if (!string.IsNullOrWhiteSpace(deepSeekKey)) return "deepseek-chat";
        if (!string.IsNullOrWhiteSpace(mistralKey)) return "mistral-large-latest";
        return string.IsNullOrWhiteSpace(model) ? "ollama/llama3.1" : model;
    }

    private static bool ModelHasAvailableProvider(string model, string marrowCloudToken, string openAiKey)
    {
        var value = model.Trim();
        if (value.StartsWith("marrow/", StringComparison.OrdinalIgnoreCase))
            return !string.IsNullOrWhiteSpace(marrowCloudToken);
        if (value.StartsWith("gpt-", StringComparison.OrdinalIgnoreCase) ||
            value.StartsWith("o1", StringComparison.OrdinalIgnoreCase) ||
            value.StartsWith("o3", StringComparison.OrdinalIgnoreCase) ||
            value.StartsWith("o4", StringComparison.OrdinalIgnoreCase))
            return !string.IsNullOrWhiteSpace(openAiKey);
        return true;
    }
}
