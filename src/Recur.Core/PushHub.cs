using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json.Serialization;

namespace Recur.Core;

/// <summary>What a notification shows. The service worker reads these fields from the push payload.</summary>
public sealed record PushMessage(
    [property: JsonPropertyName("title")] string Title,
    [property: JsonPropertyName("body")] string Body,
    [property: JsonPropertyName("url")] string Url = "/",
    [property: JsonPropertyName("tag")] string? Tag = null);

/// <summary>
/// Web push through Azure Notification Hubs, over its REST API (the .NET SDK has no browser support).
/// Each browser is an installation tagged with the person's phone; sends go to a tag expression.
/// Not configured (no connection string) → every call is a no-op and <see cref="Enabled"/> is false.
/// </summary>
public sealed class PushHub
{
    private const string ApiVersion = "2020-06";
    private readonly HttpClient _http;
    private readonly string? _base, _resource, _keyName;
    private readonly byte[]? _key;

    public bool Enabled => _base is not null;
    /// <summary>The VAPID public key browsers subscribe with (the private key lives only in the hub).</summary>
    public string? VapidPublicKey { get; }

    public PushHub(HttpClient http, string? connectionString, string? hub, string? vapidPublicKey)
    {
        _http = http;
        if (string.IsNullOrWhiteSpace(connectionString) || string.IsNullOrWhiteSpace(hub)) return;
        var parts = connectionString.Split(';', StringSplitOptions.RemoveEmptyEntries)
            .Select(p => p.Split('=', 2)).Where(p => p.Length == 2)
            .ToDictionary(p => p[0].Trim(), p => p[1].Trim(), StringComparer.OrdinalIgnoreCase);
        var host = new Uri(parts["Endpoint"]).Host;
        _base = $"https://{host}/{hub}";
        _resource = Uri.EscapeDataString(_base.ToLowerInvariant());
        _keyName = parts["SharedAccessKeyName"];
        _key = Encoding.UTF8.GetBytes(parts["SharedAccessKey"]);
        VapidPublicKey = vapidPublicKey;
    }

    public static string PhoneTag(string phone) => $"phone:{phone}";

    /// <summary>Creates or replaces a browser installation.</summary>
    public async Task SaveInstallationAsync(string installationId, string endpoint, string p256dh, string auth, IEnumerable<string> tags, CancellationToken ct = default)
    {
        if (!Enabled) return;
        using var req = Request(HttpMethod.Put, $"/installations/{Uri.EscapeDataString(installationId)}");
        req.Content = JsonContent.Create(new
        {
            installationId,
            platform = "browser",
            pushChannel = new { endpoint, p256dh, auth },
            tags = tags.ToArray(),
        });
        await SendAsync(req, ct);
    }

    public async Task DeleteInstallationAsync(string installationId, CancellationToken ct = default)
    {
        if (!Enabled) return;
        using var req = Request(HttpMethod.Delete, $"/installations/{Uri.EscapeDataString(installationId)}");
        await SendAsync(req, ct);
    }

    /// <summary>Sends to every installation matching the tag expression, e.g. "phone:9845012345".</summary>
    public async Task SendAsync(string tagExpression, PushMessage message, CancellationToken ct = default)
    {
        if (!Enabled) return;
        using var req = Request(HttpMethod.Post, "/messages/");
        req.Headers.Add("ServiceBusNotification-Format", "browser");
        req.Headers.Add("ServiceBusNotification-Tags", tagExpression);
        req.Content = JsonContent.Create(message);
        await SendAsync(req, ct);
    }

    private HttpRequestMessage Request(HttpMethod method, string path)
    {
        var req = new HttpRequestMessage(method, $"{_base}{path}?api-version={ApiVersion}");
        req.Headers.TryAddWithoutValidation("Authorization", Token());
        return req;
    }

    private async Task SendAsync(HttpRequestMessage req, CancellationToken ct)
    {
        using var res = await _http.SendAsync(req, ct);
        if (!res.IsSuccessStatusCode && res.StatusCode != System.Net.HttpStatusCode.NotFound)
            throw new HttpRequestException($"Notification Hubs {req.Method} {req.RequestUri?.AbsolutePath} returned {(int)res.StatusCode}: {await res.Content.ReadAsStringAsync(ct)}", null, res.StatusCode);
    }

    /// <summary>Shared access signature for the hub, valid for an hour.</summary>
    private string Token()
    {
        var expiry = DateTimeOffset.UtcNow.AddHours(1).ToUnixTimeSeconds().ToString();
        var sig = Convert.ToBase64String(HMACSHA256.HashData(_key!, Encoding.UTF8.GetBytes($"{_resource}\n{expiry}")));
        return $"SharedAccessSignature sr={_resource}&sig={Uri.EscapeDataString(sig)}&se={expiry}&skn={_keyName}";
    }
}
