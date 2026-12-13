using System.Security.Cryptography;
using System.Text;
using System.Xml.Linq;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.DataProtection.XmlEncryption;
using Microsoft.EntityFrameworkCore;
using Npgsql;
using Vietstar.Database;
using Vietstar.Identity.Persistence;

namespace Vietstar.Server.Identity;

/// <summary>The 256-bit key that encrypts the Data Protection key ring at rest (never logged).</summary>
public sealed class KeyRingKey
{
    private readonly byte[] _key;

    public KeyRingKey(byte[] key)
    {
        ArgumentNullException.ThrowIfNull(key);
        _key = key.Length == 32 ? [.. key] : throw new InvalidOperationException("VIETSTAR_DATA_PROTECTION_KEY must be 32 bytes, base64 encoded");
    }

    internal ReadOnlySpan<byte> Value => _key;

    /// <summary>Reads <c>VIETSTAR_DATA_PROTECTION_KEY(_FILE)</c>; outside production a missing key yields a random per-process key.</summary>
    public static KeyRingKey FromEnvironment(bool production)
    {
        var raw = Settings.Read("VIETSTAR_DATA_PROTECTION_KEY");
        if (raw is null)
        {
            return production
                ? throw new InvalidOperationException("VIETSTAR_DATA_PROTECTION_KEY_FILE is required in production")
                : new KeyRingKey(RandomNumberGenerator.GetBytes(32));
        }
        try
        {
            return new KeyRingKey(Convert.FromBase64String(raw));
        }
        catch (FormatException)
        {
            throw new InvalidOperationException("VIETSTAR_DATA_PROTECTION_KEY must be base64");
        }
    }
}

/// <summary>Encrypts each key-ring element with AES-256-GCM under <see cref="KeyRingKey"/>.</summary>
internal sealed class AesGcmXmlEncryptor(KeyRingKey key) : IXmlEncryptor
{
    public EncryptedXmlInfo Encrypt(XElement plaintextElement)
    {
        ArgumentNullException.ThrowIfNull(plaintextElement);
        var plaintext = Encoding.UTF8.GetBytes(plaintextElement.ToString(SaveOptions.DisableFormatting));
        var nonce = RandomNumberGenerator.GetBytes(AesGcm.NonceByteSizes.MaxSize);
        var tag = new byte[AesGcm.TagByteSizes.MaxSize];
        var ciphertext = new byte[plaintext.Length];
        using (var aes = new AesGcm(key.Value, tag.Length))
        {
            aes.Encrypt(nonce, plaintext, ciphertext, tag);
        }
        CryptographicOperations.ZeroMemory(plaintext);
        var element = new XElement("vietstarEncryptedKey",
            new XAttribute("version", "1"),
            new XElement("nonce", Convert.ToBase64String(nonce)),
            new XElement("tag", Convert.ToBase64String(tag)),
            new XElement("value", Convert.ToBase64String(ciphertext)));
        return new EncryptedXmlInfo(element, typeof(AesGcmXmlDecryptor));
    }
}

/// <summary>Activated by Data Protection from the stored element's decryptor type.</summary>
internal sealed class AesGcmXmlDecryptor(IServiceProvider services) : IXmlDecryptor
{
    public XElement Decrypt(XElement encryptedElement)
    {
        ArgumentNullException.ThrowIfNull(encryptedElement);
        var key = services.GetRequiredService<KeyRingKey>();
        var nonce = Convert.FromBase64String((string)encryptedElement.Element("nonce")!);
        var tag = Convert.FromBase64String((string)encryptedElement.Element("tag")!);
        var ciphertext = Convert.FromBase64String((string)encryptedElement.Element("value")!);
        var plaintext = new byte[ciphertext.Length];
        using (var aes = new AesGcm(key.Value, tag.Length))
        {
            aes.Decrypt(nonce, ciphertext, tag, plaintext);
        }
        try
        {
            return XElement.Parse(Encoding.UTF8.GetString(plaintext));
        }
        finally
        {
            CryptographicOperations.ZeroMemory(plaintext);
        }
    }
}

internal static class DataProtectionSetup
{
    public const string ApplicationName = "vietstar-one";

    /// <summary>Key ring in PostgreSQL, encrypted at rest; shared by every server instance.</summary>
    public static void AddVietstarDataProtection(this IServiceCollection services, KeyRingKey key)
    {
        services.AddSingleton(key);
        services.AddDbContext<DataProtectionKeysDbContext>((sp, options) => options.UseNpgsql(sp.GetRequiredService<NpgsqlDataSource>()));
        services.AddDataProtection()
            .SetApplicationName(ApplicationName)
            .PersistKeysToDbContext<DataProtectionKeysDbContext>()
            .AddKeyManagementOptions(options => options.XmlEncryptor = new AesGcmXmlEncryptor(key));
    }
}
