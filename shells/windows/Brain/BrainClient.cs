// WebSocket client — connects to the Marrow brain at ws://localhost:7700.
// Publishes events via a Channel. Reconnects automatically on disconnect.

using System;
using System.Collections.Generic;
using System.Linq;
using System.Net.WebSockets;
using System.Text;
using System.Text.Json;
using System.Threading;
using System.Threading.Channels;
using System.Threading.Tasks;

namespace Marrow.Brain;

public abstract record BrainEvent
{
    public record AssistantChunk(string Delta) : BrainEvent;
    public record AssistantDone(string Text) : BrainEvent;
    public record ToolStart(string Name, JsonElement Input, string Display) : BrainEvent;
    public record ToolDone(string Name, JsonElement Result) : BrainEvent;
    public record ProactiveSurface(string Text, bool RequiresConfirmation, string Topic, string AgentPrompt, double? TargetX, double? TargetY) : BrainEvent;
    public record PresenceUpdate(string Mode, string Detail, double Confidence) : BrainEvent;
    public record StatusUpdate(string Text) : BrainEvent;
    public record PointerTarget(int X, int Y, string Label, string Text) : BrainEvent;
    public record TtsChunk(byte[] Data) : BrainEvent;
    public record ScreenshotRequest(string RequestId, bool WithGrid, int GridColumns, int GridRows) : BrainEvent;
    public record AutomationAction(string PayloadJson) : BrainEvent;  // raw string — JsonElement is invalid after doc disposal
    public record ClarifyQuestion(string Question, string[] Choices) : BrainEvent;
    public record ApprovalRequest(string Cmd, string Reason) : BrainEvent;
    public record TeachStart(string PayloadJson) : BrainEvent;   // legacy alias
    public record CardFlow(string PayloadJson) : BrainEvent;
    public record Error(string Message) : BrainEvent;
    public record Connected : BrainEvent;
    public record Disconnected : BrainEvent;
}

public sealed class BrainClient : IAsyncDisposable
{
    private static readonly Uri BrainUri = new("ws://localhost:7700");
    private static readonly Lazy<BrainClient> _instance = new(() => new BrainClient());
    public static BrainClient Instance => _instance.Value;

    private ClientWebSocket? _socket;
    private CancellationTokenSource _cts = new();
    private readonly Channel<BrainEvent> _channel = Channel.CreateUnbounded<BrainEvent>();
    public ChannelReader<BrainEvent> Events => _channel.Reader;

    private BrainClient() { }

    public async Task ConnectAsync(CancellationToken ct = default)
    {
        _cts = CancellationTokenSource.CreateLinkedTokenSource(ct);
        await ConnectInternalAsync(_cts.Token);
    }

    private async Task ConnectInternalAsync(CancellationToken ct)
    {
        while (!ct.IsCancellationRequested)
        {
            try
            {
                _socket = new ClientWebSocket();
                await _socket.ConnectAsync(BrainUri, ct);
                _channel.Writer.TryWrite(new BrainEvent.Connected());
                await ReceiveLoopAsync(ct);
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                _channel.Writer.TryWrite(new BrainEvent.Disconnected());
                await Task.Delay(3000, ct).ConfigureAwait(false);
            }
        }
    }

    // MARK: — Send

    public Task SendMessageAsync(string text) =>
        SendAsync("user_message", new { text });

    public Task SendAgentPromptAsync(string text, string agentPrompt) =>
        SendAsync("user_message", new { text, agentPrompt });

    public Task StopGenerationAsync() =>
        SendAsync("stop_generation", new { });

    public Task SendAudioChunkAsync(byte[] pcmData, bool final) =>
        SendAsync("audio_chunk", new
        {
            data = Convert.ToBase64String(pcmData),
            final
        });

    public Task SendVoiceInputStateAsync(bool active) =>
        SendAsync("voice_input_state", new { active, mode = "push_to_talk" });

    public Task SendContextUpdateAsync(string signalType, string value, string source = "windows") =>
        SendAsync("context_update", new { signalType, value, source });

    public Task SendStatusAsync() =>
        SendAsync("status", new { });

    public Task SendClarifyAnswerAsync(string answer) =>
        SendAsync("clarify_answer", new { answer });

    public Task SendApprovalResponseAsync(bool approved) =>
        SendAsync("approval_response", new { approved });

    public Task SendSessionResumeAsync(string sessionId) =>
        SendAsync("session_resume", new { sessionId });

    public Task SendTeachResponseAsync(int stepIndex, string action, string answer = "") =>
        SendAsync("teach_response", new { stepIndex, action, answer });

    public Task SendCardFlowResponseAsync(string flowId, int stepIndex, string stepType, string action, string answer = "") =>
        SendAsync("card_flow_response", new { flowId, stepIndex, stepType, action, answer });

    // MARK: — Internal

    internal async Task SendAsync(string type, object payload)
    {
        if (_socket?.State != WebSocketState.Open) return;

        var envelope = new
        {
            type,
            payload,
            timestamp = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
            id = Guid.NewGuid().ToString()
        };

        var json = JsonSerializer.Serialize(envelope);
        var bytes = Encoding.UTF8.GetBytes(json);
        await _socket.SendAsync(bytes, WebSocketMessageType.Text, true, _cts.Token);
    }

    private async Task ReceiveLoopAsync(CancellationToken ct)
    {
        var buffer = new byte[64 * 1024];

        while (_socket?.State == WebSocketState.Open && !ct.IsCancellationRequested)
        {
            var sb = new StringBuilder();
            WebSocketReceiveResult result;

            do
            {
                result = await _socket.ReceiveAsync(buffer, ct);
                if (result.MessageType == WebSocketMessageType.Close) return;
                sb.Append(Encoding.UTF8.GetString(buffer, 0, result.Count));
            } while (!result.EndOfMessage);

            HandleMessage(sb.ToString());
        }
    }

    private void HandleMessage(string json)
    {
        try
        {
            using var doc = JsonDocument.Parse(json);
            var root = doc.RootElement;
            var type = root.GetProperty("type").GetString();
            var payload = root.GetProperty("payload");

            BrainEvent? evt = type switch
            {
                "assistant_chunk" => new BrainEvent.AssistantChunk(
                    payload.GetProperty("delta").GetString() ?? ""),
                "assistant_done" => new BrainEvent.AssistantDone(
                    payload.GetProperty("text").GetString() ?? ""),
                "tool_start" => new BrainEvent.ToolStart(
                    payload.GetProperty("name").GetString() ?? "",
                    payload.GetProperty("input"),
                    payload.TryGetProperty("display", out var display) ? display.GetString() ?? "" : ""),
                "tool_done" => new BrainEvent.ToolDone(
                    payload.GetProperty("name").GetString() ?? "",
                    payload.GetProperty("result")),
                "proactive_surface" => new BrainEvent.ProactiveSurface(
                    payload.GetProperty("text").GetString() ?? "",
                    payload.TryGetProperty("requiresConfirmation", out var rc) && rc.GetBoolean(),
                    payload.TryGetProperty("topic", out var topic) ? topic.GetString() ?? "" : "",
                    payload.TryGetProperty("agentPrompt", out var prompt) ? prompt.GetString() ?? "" : "",
                    ReadOptionalDouble(payload, "targetX", "anchorX", "x"),
                    ReadOptionalDouble(payload, "targetY", "anchorY", "y")),
                "presence_update" => new BrainEvent.PresenceUpdate(
                    payload.TryGetProperty("mode", out var pm) ? pm.GetString() ?? "watching" : "watching",
                    payload.TryGetProperty("detail", out var pd) ? pd.GetString() ?? "" : "",
                    payload.TryGetProperty("confidence", out var pc) && pc.TryGetDouble(out var conf) ? conf : 0),
                "pointer_target" => new BrainEvent.PointerTarget(
                    payload.TryGetProperty("x", out var px) && px.TryGetInt32(out var x) ? x : 0,
                    payload.TryGetProperty("y", out var py) && py.TryGetInt32(out var y) ? y : 0,
                    payload.TryGetProperty("label", out var pl) ? pl.GetString() ?? "" : "",
                    payload.TryGetProperty("text", out var pt) ? pt.GetString() ?? "" : ""),
                "status" => payload.TryGetProperty("text", out var t)
                    ? new BrainEvent.StatusUpdate(t.GetString() ?? "")
                    : null,
                "tts_chunk" => payload.TryGetProperty("data", out var d)
                    ? new BrainEvent.TtsChunk(Convert.FromBase64String(d.GetString() ?? ""))
                    : null,
                "automation_action" => new BrainEvent.AutomationAction(payload.GetRawText()),
                "screenshot_request" => new BrainEvent.ScreenshotRequest(
                    payload.TryGetProperty("requestId", out var rid) ? rid.GetString() ?? "" : "",
                    payload.TryGetProperty("withGrid", out var wg) && wg.ValueKind == JsonValueKind.True,
                    ReadOptionalInt(payload, "gridColumns", "columns") ?? 64,
                    ReadOptionalInt(payload, "gridRows", "rows") ?? 36),
                "clarify_question" => new BrainEvent.ClarifyQuestion(
                    payload.TryGetProperty("question", out var q) ? q.GetString() ?? "" : "",
                    payload.TryGetProperty("choices", out var ch) && ch.ValueKind == JsonValueKind.Array
                        ? ch.EnumerateArray().Select(c => c.GetString() ?? "").Where(s => s.Length > 0).ToArray()
                        : Array.Empty<string>()),
                "approval_request" => new BrainEvent.ApprovalRequest(
                    payload.TryGetProperty("cmd", out var cmd) ? cmd.GetString() ?? "" : "",
                    payload.TryGetProperty("reason", out var rsn) ? rsn.GetString() ?? "" : ""),
                "teach_start"      => new BrainEvent.CardFlow(payload.GetRawText()),
                "card_flow_start"  => new BrainEvent.CardFlow(payload.GetRawText()),
                "error" => new BrainEvent.Error(
                    payload.GetProperty("message").GetString() ?? "unknown error"),
                _ => null
            };

            if (evt is not null)
                _channel.Writer.TryWrite(evt);
        }
        catch (Exception ex)
        {
            _channel.Writer.TryWrite(new BrainEvent.Error($"Parse error: {ex.Message}"));
        }
    }

    private static double? ReadOptionalDouble(JsonElement root, params string[] keys)
    {
        foreach (var key in keys)
        {
            if (!root.TryGetProperty(key, out var value)) continue;
            if (value.ValueKind == JsonValueKind.Number && value.TryGetDouble(out var n)) return n;
            if (value.ValueKind == JsonValueKind.String && double.TryParse(value.GetString(), out n)) return n;
        }
        return null;
    }

    private static int? ReadOptionalInt(JsonElement root, params string[] keys)
    {
        foreach (var key in keys)
        {
            if (!root.TryGetProperty(key, out var value)) continue;
            if (value.ValueKind == JsonValueKind.Number && value.TryGetInt32(out var n)) return n;
            if (value.ValueKind == JsonValueKind.String && int.TryParse(value.GetString(), out n)) return n;
        }
        return null;
    }

    public async ValueTask DisposeAsync()
    {
        _cts.Cancel();
        if (_socket is not null)
        {
            await _socket.CloseAsync(WebSocketCloseStatus.NormalClosure, "", CancellationToken.None);
            _socket.Dispose();
        }
    }
}
