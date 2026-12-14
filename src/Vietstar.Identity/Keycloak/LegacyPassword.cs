using System.Globalization;
using System.Text.Json.Nodes;
using System.Text.Json.Serialization;
using System.Text.RegularExpressions;

namespace Vietstar.Identity.Keycloak;

/// <summary>A credential in Keycloak's Admin REST representation (<c>CredentialRepresentation</c>).</summary>
public sealed record KeycloakCredential
{
    [JsonPropertyName("type")] public required string Type { get; init; }
    [JsonPropertyName("credentialData")] public required string CredentialData { get; init; }
    [JsonPropertyName("secretData")] public required string SecretData { get; init; }
    [JsonPropertyName("temporary")] public bool Temporary { get; init; }
}

/// <summary>
/// Converts a legacy password hash (an Argon2id PHC string from the Rust release) into a Keycloak password credential,
/// so the account keeps its password across the cutover. Keycloak verifies with the parameters stored in the
/// credential and rehashes on sign-in only when they differ from the realm's. The legacy release normalized passwords
/// to NFKC before hashing and Keycloak does not: a password that NFKC changes no longer matches and needs a reset.
/// </summary>
public static partial class LegacyPassword
{
    /// <summary>The credential for <paramref name="phc"/>, or null when it is not a well-formed Argon2id v19 hash.</summary>
    public static KeycloakCredential? ToCredential(string? phc)
    {
        if (phc is null || Phc().Match(phc) is not { Success: true } match)
        {
            return null;
        }
        byte[] salt, hash;
        try
        {
            salt = Convert.FromBase64String(Padded(match.Groups["salt"].Value));
            hash = Convert.FromBase64String(Padded(match.Groups["hash"].Value));
        }
        catch (FormatException)
        {
            return null;
        }
        if (salt.Length < 8 || hash.Length < 16)
        {
            return null;
        }
        var credentialData = new JsonObject
        {
            ["hashIterations"] = int.Parse(match.Groups["t"].Value, CultureInfo.InvariantCulture),
            ["algorithm"] = "argon2",
            ["additionalParameters"] = new JsonObject
            {
                ["hashLength"] = new JsonArray(hash.Length.ToString(CultureInfo.InvariantCulture)),
                ["memory"] = new JsonArray(match.Groups["m"].Value),
                ["type"] = new JsonArray("id"),
                ["version"] = new JsonArray("1.3"),
                ["parallelism"] = new JsonArray(match.Groups["p"].Value),
            },
        };
        var secretData = new JsonObject
        {
            ["value"] = Convert.ToBase64String(hash),
            ["salt"] = Convert.ToBase64String(salt),
            ["additionalParameters"] = new JsonObject(),
        };
        return new KeycloakCredential { Type = "password", CredentialData = credentialData.ToJsonString(), SecretData = secretData.ToJsonString() };
    }

    private static string Padded(string base64) => base64.PadRight(base64.Length + ((4 - (base64.Length % 4)) % 4), '=');

    // $argon2id$v=19$m=<KiB>,t=<iterations>,p=<lanes>$<salt>$<hash>, salt and hash unpadded standard base64.
    [GeneratedRegex(@"\A\$argon2id\$v=19\$m=(?<m>[1-9][0-9]{0,7}),t=(?<t>[1-9][0-9]{0,3}),p=(?<p>[1-9][0-9]{0,2})\$(?<salt>[A-Za-z0-9+/]+)\$(?<hash>[A-Za-z0-9+/]+)\z", RegexOptions.CultureInvariant)]
    private static partial Regex Phc();
}
