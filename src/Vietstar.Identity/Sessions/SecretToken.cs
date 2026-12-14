using System.Buffers.Text;
using System.Security.Cryptography;
using System.Text;

namespace Vietstar.Identity.Sessions;

/// <summary>
/// An opaque session secret: 256 bits from the OS CSPRNG, base64url without padding (43 characters). Only its
/// SHA-256 digest is stored. Never logged: <see cref="ToString"/> is redacted. Same format as the legacy token.
/// </summary>
public sealed class SecretToken : IEquatable<SecretToken>
{
    private const int TokenBytes = 32;
    private const int TokenChars = 43;
    private static readonly byte[] CsrfDomain = "vietstar-csrf-v1\0"u8.ToArray();

    private SecretToken(string value) => Value = value;

    /// <summary>The raw secret, only for the Set-Cookie header.</summary>
    public string Value { get; }

    public static SecretToken Generate() => new(Base64Url.EncodeToString(RandomNumberGenerator.GetBytes(TokenBytes)));

    /// <summary>Accepts only well-formed tokens, so arbitrary input is never hashed or queried.</summary>
    public static SecretToken? Parse(string? value)
    {
        if (value is not { Length: TokenChars })
        {
            return null;
        }
        Span<byte> buffer = stackalloc byte[TokenBytes + 2];
        return Base64Url.TryDecodeFromChars(value, buffer, out var written) && written == TokenBytes
            && Base64Url.EncodeToString(buffer[..written]) == value
            ? new SecretToken(value)
            : null;
    }

    public byte[] Digest() => SHA256.HashData(Encoding.ASCII.GetBytes(Value));

    /// <summary>The CSRF token bound to a browser session, derived one way from the session secret.</summary>
    public string CsrfToken()
    {
        var input = new byte[CsrfDomain.Length + Value.Length];
        CsrfDomain.CopyTo(input, 0);
        Encoding.ASCII.GetBytes(Value, input.AsSpan(CsrfDomain.Length));
        return Base64Url.EncodeToString(SHA256.HashData(input));
    }

    public bool CsrfMatches(string? presented) =>
        presented is not null && CryptographicOperations.FixedTimeEquals(Encoding.ASCII.GetBytes(CsrfToken()), Encoding.UTF8.GetBytes(presented));

    public bool Equals(SecretToken? other) =>
        other is not null && CryptographicOperations.FixedTimeEquals(Encoding.ASCII.GetBytes(Value), Encoding.ASCII.GetBytes(other.Value));

    public override bool Equals(object? obj) => Equals(obj as SecretToken);

    public override int GetHashCode() => 0;

    public override string ToString() => "SecretToken(<redacted>)";
}
