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
        var international = phone[0] == '+';
        if (digits.StartsWith("0084", StringComparison.Ordinal))
        {
            digits = digits[2..];
            international = true;
        }
        if (international && digits.StartsWith("84", StringComparison.Ordinal))
        {
            // The optional trunk zero (+84 (0) 90…) is not part of the national significant number, which has 9
            // (mobile) or 10 (fixed line) digits.
            var national = digits[2..];
            if (national.StartsWith('0', StringComparison.Ordinal))
            {
                national = national[1..];
            }
            if (national.Length is 9 or 10)
            {
                digits = "0" + national;
            }
        }
        // Dropping 00 can leave fewer digits than the database accepts (0084 1234).
        return digits.Length is >= 8 and <= 15 ? digits : throw CatalogText.Invalid();
    }
}
