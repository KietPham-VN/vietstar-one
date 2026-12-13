using Vietstar.SharedKernel;

namespace Vietstar.Identity.Domain;

/// <summary>
/// Normalization: surrounding whitespace removed, ASCII letters lowercased. Allowed: 3 to 64 of <c>a-z</c>,
/// <c>0-9</c>, <c>.</c>, <c>_</c>, <c>-</c>, starting with a letter or digit. Usernames never contain <c>@</c>.
/// </summary>
public sealed record Username
{
    private Username(string value) => Value = value;

    public string Value { get; }

    public static bool TryParse(string? raw, out Username username)
    {
        username = null!;
        if (raw is null)
        {
            return false;
        }
        var value = AsciiLower(raw.Trim());
        var valid = value.Length is >= 3 and <= 64
            && (char.IsAsciiLetterLower(value[0]) || char.IsAsciiDigit(value[0]))
            && value.All(static c => char.IsAsciiLetterLower(c) || char.IsAsciiDigit(c) || c is '.' or '_' or '-');
        if (!valid)
        {
            return false;
        }
        username = new Username(value);
        return true;
    }

    public static Username Parse(string? raw) =>
        TryParse(raw, out var username) ? username : throw new VietstarException(ErrorCode.InvalidInput);

    public override string ToString() => Value;

    internal static string AsciiLower(string value) =>
        string.Create(value.Length, value, static (span, source) =>
        {
            for (var i = 0; i < source.Length; i++)
            {
                span[i] = char.IsAsciiLetterUpper(source[i]) ? (char)(source[i] + 32) : source[i];
            }
        });
}

/// <summary>
/// Normalization: surrounding whitespace removed and the whole address lowercased. Only ASCII addresses up to 254
/// characters are accepted; internationalized domains must be supplied in their punycode form.
/// </summary>
public sealed record EmailAddress
{
    private EmailAddress(string value) => Value = value;

    public string Value { get; }

    public static bool TryParse(string? raw, out EmailAddress email)
    {
        email = null!;
        if (raw is null)
        {
            return false;
        }
        var value = Username.AsciiLower(raw.Trim());
        var at = value.IndexOf('@', StringComparison.Ordinal);
        if (at < 0)
        {
            return false;
        }
        var local = value[..at];
        var domain = value[(at + 1)..];
        var localOk = local.Length is >= 1 and <= 64
            && local.All(static c => c is > ' ' and <= '~' && "@\"(),:;<>[\\]".IndexOf(c, StringComparison.Ordinal) < 0);
        var labels = domain.Split('.');
        var domainOk = domain.Length <= 253 && labels.Length >= 2
            && labels.All(static label => label.Length is >= 1 and <= 63 && !label.StartsWith('-', StringComparison.Ordinal) && !label.EndsWith('-', StringComparison.Ordinal)
                && label.All(static c => char.IsAsciiLetterLower(c) || char.IsAsciiDigit(c) || c == '-'));
        if (value.Length > 254 || !localOk || !domainOk)
        {
            return false;
        }
        email = new EmailAddress(value);
        return true;
    }

    public static EmailAddress Parse(string? raw) =>
        TryParse(raw, out var email) ? email : throw new VietstarException(ErrorCode.InvalidInput);

    public override string ToString() => Value;
}

/// <summary>Trimmed, 1 to 200 characters, no control characters.</summary>
public sealed record DisplayName
{
    private DisplayName(string value) => Value = value;

    public string Value { get; }

    public static bool TryParse(string? raw, out DisplayName name)
    {
        name = null!;
        var value = raw?.Trim();
        if (string.IsNullOrEmpty(value) || CharCount(value) > 200 || value.Any(char.IsControl))
        {
            return false;
        }
        name = new DisplayName(value);
        return true;
    }

    public static DisplayName Parse(string? raw) =>
        TryParse(raw, out var name) ? name : throw new VietstarException(ErrorCode.InvalidInput);

    public override string ToString() => Value;

    /// <summary>Unicode scalar count, like Rust's <c>chars().count()</c>.</summary>
    internal static int CharCount(string value) => value.EnumerateRunes().Count();
}

/// <summary>An account's lifecycle state, persisted as the snake_case code.</summary>
public enum UserStatus
{
    PendingActivation,
    Active,
    Disabled,
}

public static class UserStatuses
{
    public static string Code(this UserStatus status) => status switch
    {
        UserStatus.PendingActivation => "pending_activation",
        UserStatus.Active => "active",
        UserStatus.Disabled => "disabled",
        _ => throw new ArgumentOutOfRangeException(nameof(status)),
    };

    public static UserStatus? Parse(string? code) => code switch
    {
        "pending_activation" => UserStatus.PendingActivation,
        "active" => UserStatus.Active,
        "disabled" => UserStatus.Disabled,
        _ => null,
    };

    public static UserStatus Require(string code) =>
        Parse(code) ?? throw new InvalidOperationException("unknown user status in the database");
}

/// <summary>Role names: trimmed, 1 to 100 characters, no control characters.</summary>
public static class RoleText
{
    public static bool TryName(string? raw, out string name)
    {
        name = raw?.Trim() ?? string.Empty;
        return DisplayName.CharCount(name) is >= 1 and <= 100 && !name.Any(char.IsControl);
    }

    /// <summary>Descriptions: trimmed, at most 500 characters, no control characters except line feeds.</summary>
    public static bool TryDescription(string? raw, out string description)
    {
        description = raw?.Trim() ?? string.Empty;
        return DisplayName.CharCount(description) <= 500 && !description.Any(static c => char.IsControl(c) && c != '\n');
    }

    public const int MaxRolePermissions = 100;

    /// <summary>Catalog codes (trimmed), sorted in catalog order without duplicates; unknown codes are refused.</summary>
    public static bool TryCodes(IReadOnlyCollection<string> codes, out IReadOnlyList<PermissionEntry> permissions)
    {
        permissions = [];
        if (codes.Count > MaxRolePermissions)
        {
            return false;
        }
        var parsed = new List<PermissionEntry>(codes.Count);
        foreach (var code in codes)
        {
            if (Permissions.Parse(code?.Trim()) is not { } permission)
            {
                return false;
            }
            parsed.Add(permission);
        }
        permissions = parsed.Distinct().OrderBy(Permissions.Ordinal).ToList();
        return true;
    }
}
