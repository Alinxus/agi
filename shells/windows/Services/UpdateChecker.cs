using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Net.Http;
using System.Reflection;
using System.Security.Cryptography;
using System.Text.Json;
using System.Threading.Tasks;
using System.Windows;
using Marrow.UI;

namespace Marrow.Services;

public static class UpdateChecker
{
    private const string DefaultCloudApiUrl = "https://marrow-cloud.alameencodes.workers.dev";
    private static readonly HttpClient Http = new() { Timeout = TimeSpan.FromSeconds(15) };

    public static async Task CheckAsync(Window? owner = null)
    {
        try
        {
            var currentVersion = CurrentVersion();
            var apiBase = CloudApiUrl();
            var endpoint = $"{apiBase.TrimEnd('/')}/v1/releases?platform=windows&channel=stable";
            using var doc = JsonDocument.Parse(await Http.GetStringAsync(endpoint));
            if (!doc.RootElement.TryGetProperty("releases", out var releases) || releases.GetArrayLength() == 0)
            {
                Show(owner, "No Windows releases are published yet.", "Marrow Updates", MessageBoxButton.OK, MessageBoxImage.Information);
                return;
            }

            var latest = releases.EnumerateArray()
                .Where(row => !string.IsNullOrWhiteSpace(GetString(row, "version")))
                .OrderByDescending(row => GetString(row, "published_at"))
                .FirstOrDefault();

            var latestVersion = GetString(latest, "version");
            if (string.IsNullOrWhiteSpace(latestVersion))
            {
                Show(owner, "No usable Windows release was found.", "Marrow Updates", MessageBoxButton.OK, MessageBoxImage.Information);
                return;
            }

            if (CompareVersions(latestVersion, currentVersion) <= 0)
            {
                Show(owner, $"Marrow is up to date.\n\nCurrent version: {currentVersion}", "Marrow Updates", MessageBoxButton.OK, MessageBoxImage.Information);
                return;
            }

            var artifactUrl = ResolveArtifactUrl(apiBase, GetString(latest, "artifact_url"));
            var notes = GetString(latest, "notes");
            var sha = GetString(latest, "sha256");
            var message =
                $"Marrow {latestVersion} is available.\n\n" +
                $"Current version: {currentVersion}\n\n" +
                $"{(string.IsNullOrWhiteSpace(notes) ? "Download the latest installer now?" : notes + "\n\nDownload the latest installer now?")}" +
                $"{(string.IsNullOrWhiteSpace(sha) ? "" : $"\n\nSHA-256: {sha}")}";
            var result = Show(owner, message, "Marrow Update Available", MessageBoxButton.YesNo, MessageBoxImage.Information);
            if (result == MessageBoxResult.Yes && !string.IsNullOrWhiteSpace(artifactUrl))
            {
                var verifiedPath = await DownloadAndVerifyAsync(artifactUrl, sha);
                Process.Start(new ProcessStartInfo { FileName = verifiedPath, UseShellExecute = true });
            }
        }
        catch (Exception ex)
        {
            Show(owner, $"Could not check for updates.\n\n{ex.Message}", "Marrow Updates", MessageBoxButton.OK, MessageBoxImage.Warning);
        }
    }

    private static string CurrentVersion()
    {
        var info = Assembly.GetExecutingAssembly()
            .GetCustomAttribute<AssemblyInformationalVersionAttribute>()?
            .InformationalVersion;
        info = info?.Split('+')[0].Trim();
        if (!string.IsNullOrWhiteSpace(info)) return info;
        var version = Assembly.GetExecutingAssembly().GetName().Version;
        return version is null ? "0.0.0" : $"{version.Major}.{version.Minor}.{version.Build}";
    }

    private static string CloudApiUrl()
    {
        try
        {
            var env = SettingsWindow.ReadEnv();
            if (env.TryGetValue("MARROW_CLOUD_API_URL", out var configured) && !string.IsNullOrWhiteSpace(configured))
                return configured;
        }
        catch { }
        return DefaultCloudApiUrl;
    }

    private static string ResolveArtifactUrl(string apiBase, string artifactUrl)
    {
        if (string.IsNullOrWhiteSpace(artifactUrl)) return "";
        if (Uri.TryCreate(artifactUrl, UriKind.Absolute, out _)) return artifactUrl;
        return $"{apiBase.TrimEnd('/')}/{artifactUrl.TrimStart('/')}";
    }

    private static async Task<string> DownloadAndVerifyAsync(string artifactUrl, string expectedSha256)
    {
        var uri = new Uri(artifactUrl);
        var name = Path.GetFileName(uri.LocalPath);
        if (string.IsNullOrWhiteSpace(name)) name = "Marrow-update.exe";
        var target = Path.Combine(Path.GetTempPath(), name);
        var data = await Http.GetByteArrayAsync(uri);
        if (!string.IsNullOrWhiteSpace(expectedSha256))
        {
            var actual = Convert.ToHexString(SHA256.HashData(data)).ToLowerInvariant();
            if (!string.Equals(actual, expectedSha256.Trim().ToLowerInvariant(), StringComparison.OrdinalIgnoreCase))
                throw new InvalidOperationException($"Downloaded update failed SHA-256 verification. Expected {expectedSha256}, got {actual}.");
        }
        await File.WriteAllBytesAsync(target, data);
        return target;
    }

    private static string GetString(JsonElement element, string property)
    {
        return element.ValueKind == JsonValueKind.Object
            && element.TryGetProperty(property, out var value)
            && value.ValueKind != JsonValueKind.Null
            ? value.ToString()
            : "";
    }

    private static int CompareVersions(string a, string b)
    {
        var left = VersionParts(a);
        var right = VersionParts(b);
        var count = Math.Max(left.Length, right.Length);
        for (var i = 0; i < count; i++)
        {
            var l = i < left.Length ? left[i] : 0;
            var r = i < right.Length ? right[i] : 0;
            var cmp = l.CompareTo(r);
            if (cmp != 0) return cmp;
        }
        return 0;
    }

    private static int[] VersionParts(string value)
    {
        return value.Split('-', '+')[0]
            .Split('.', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
            .Select(part => int.TryParse(new string(part.TakeWhile(char.IsDigit).ToArray()), out var n) ? n : 0)
            .ToArray();
    }

    private static MessageBoxResult Show(Window? owner, string message, string title, MessageBoxButton buttons, MessageBoxImage icon)
    {
        return owner is null
            ? System.Windows.MessageBox.Show(message, title, buttons, icon)
            : System.Windows.MessageBox.Show(owner, message, title, buttons, icon);
    }
}
