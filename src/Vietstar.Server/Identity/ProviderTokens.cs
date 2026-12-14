using System.Security.Cryptography;
using System.Text.Json;
using System.Text.Json.Serialization;
using Microsoft.AspNetCore.DataProtection;

namespace Vietstar.Server.Identity;

/// <summary>The identity-provider tokens kept server-side for one browser session. Never sent to the browser or logged.</summary>
public sealed record ProviderTokens(
    [property: JsonPropertyName("refresh_token")] string? RefreshToken,
    [property: JsonPropertyName("id_token")] string? IdToken)
{
    public override string ToString() => "ProviderTokens(<redacted>)";
}

/// <summary>Protects <see cref="ProviderTokens"/> with ASP.NET Core Data Protection (key ring in PostgreSQL).</summary>
public sealed class ProviderTokenProtector(IDataProtectionProvider provider)
{
    private readonly IDataProtector _protector = provider.CreateProtector("Vietstar.Identity.ProviderTokens.v1");

    public string Protect(ProviderTokens tokens) => _protector.Protect(JsonSerializer.Serialize(tokens));

    /// <summary>Null when the value cannot be unprotected (key ring lost or tampered value).</summary>
    public ProviderTokens? Unprotect(string value)
    {
        try
        {
            return JsonSerializer.Deserialize<ProviderTokens>(_protector.Unprotect(value));
        }
        catch (Exception error) when (error is CryptographicException or JsonException or FormatException)
        {
            return null;
        }
    }
}
