namespace Vietstar.Catalog.Domain;

/// <summary>Phone numbers as the catalog accepts them: the website's own numbers and the numbers visitors leave.</summary>
internal static class PhoneNumbers
{
    /// <summary>Digits with spaces, +, (), . or -, and 8 to 15 digits in all. Empty means not given.</summary>
    public static string Optional(string value)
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

    /// <summary>
    /// A required number, as <see cref="Optional"/> accepts it, reduced to its digits so that two spellings of one
    /// number compare equal and the Zalo link (<c>zalo.me/&lt;digits&gt;</c>) works. A Vietnamese number written with
    /// its country code (<c>+84 90…</c>, <c>0084 90…</c>) is stored in its national form (<c>090…</c>).
    /// </summary>
    public static string Digits(string value)
    {
        var phone = Optional(value);
        if (phone.Length == 0)
        {
            throw CatalogText.Invalid();
        }
        var digits = new string(phone.Where(static c => c is >= '0' and <= '9').ToArray());
        if (digits.StartsWith("0084", StringComparison.Ordinal))
        {
            digits = digits[2..];
        }
        else if (phone[0] != '+')
        {
            return digits;
        }
        // A Vietnamese national significant number has 9 (mobile) or 10 (fixed line) digits.
        return digits.StartsWith("84", StringComparison.Ordinal) && digits.Length is 11 or 12 ? "0" + digits[2..] : digits;
    }
}
