using Vietstar.SharedKernel;

namespace Vietstar.Catalog.Domain;

/// <summary>Contact details for the public website. Every field may be empty (legacy <c>SiteContact</c>).</summary>
public sealed record SiteContact
{
    public string CompanyName { get; init; } = string.Empty;
    public string Phone { get; init; } = string.Empty;
    public string Email { get; init; } = string.Empty;
    public string Address { get; init; } = string.Empty;
    public string BusinessHours { get; init; } = string.Empty;
    public string MapUrl { get; init; } = string.Empty;
    /// <summary>The phone number registered with Zalo, for the website's Zalo action.</summary>
    public string ZaloPhone { get; init; } = string.Empty;

    /// <summary>Validates and normalizes: trimmed fields, lowercase ASCII e-mail, https map links only.</summary>
    public static SiteContact Parse(SiteContact input)
    {
        ArgumentNullException.ThrowIfNull(input);
        var phone = PhoneNumber(input.Phone);
        var zaloPhone = PhoneNumber(input.ZaloPhone);
        var email = AsciiLower(CatalogText.Text(input.Email, 254, multiline: false));
        if (email.Length > 0)
        {
            var at = email.IndexOf('@', StringComparison.Ordinal);
            if (at < 0)
            {
                throw CatalogText.Invalid();
            }
            var local = email[..at];
            var domain = email[(at + 1)..];
            if (local.Length == 0 || !domain.Contains('.', StringComparison.Ordinal)
                || email.Any(static c => char.IsWhiteSpace(c) || c > 0x7F))
            {
                throw CatalogText.Invalid();
            }
        }
        var mapUrl = CatalogText.Text(input.MapUrl, 500, multiline: false);
        if (mapUrl.Length > 0 && (!mapUrl.StartsWith("https://", StringComparison.Ordinal) || mapUrl.Any(char.IsWhiteSpace)))
        {
            throw CatalogText.Invalid();
        }
        return new SiteContact
        {
            CompanyName = CatalogText.Text(input.CompanyName, 200, multiline: false),
            Phone = phone,
            Email = email,
            Address = CatalogText.Text(input.Address, 500, multiline: true),
            BusinessHours = CatalogText.Text(input.BusinessHours, 200, multiline: true),
            MapUrl = mapUrl,
            ZaloPhone = zaloPhone,
        };
    }

    public static bool IsValid(SiteContact? input)
    {
        if (input is null)
        {
            return false;
        }
        try
        {
            Parse(input);
            return true;
        }
        catch (VietstarException)
        {
            return false;
        }
    }

    /// <summary>Digits with spaces, +, (), . or -, and 8 to 15 digits in all. Empty means not given.</summary>
    private static string PhoneNumber(string value)
    {
        var phone = CatalogText.Text(value, 40, multiline: false);
        var digits = phone.Count(static c => c is >= '0' and <= '9');
        if (phone.Length > 0
            && (!phone.All(static c => c is >= '0' and <= '9' or ' ' or '+' or '(' or ')' or '.' or '-') || digits is < 8 or > 15))
        {
            throw CatalogText.Invalid();
        }
        return phone;
    }

    /// <summary>Rust's <c>to_ascii_lowercase</c>: only A–Z change, so no non-ASCII letter can become ASCII.</summary>
    private static string AsciiLower(string value) =>
        string.Create(value.Length, value, static (span, source) =>
        {
            for (var i = 0; i < source.Length; i++)
            {
                var c = source[i];
                span[i] = c is >= 'A' and <= 'Z' ? (char)(c + 32) : c;
            }
        });
}
