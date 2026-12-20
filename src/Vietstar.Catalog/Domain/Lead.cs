using Vietstar.SharedKernel;

namespace Vietstar.Catalog.Domain;

/// <summary>Whether a staff member found a Zalo account for the visitor's number (checked by hand on zalo.me).</summary>
public enum ZaloStatus
{
    Unchecked,
    Found,
    NotFound,
}

/// <summary>The website form a visitor used.</summary>
public enum LeadSource
{
    ContactPage,
    HomePage,
}

/// <summary>Why a staff member erased a lead before it expired. A closed list: the audit record holds the code only.</summary>
public enum LeadErasureReason
{
    CustomerRequest,
    ConsentWithdrawn,
    Spam,
    Mistake,
}

/// <summary>What a visitor typed into the website form.</summary>
public sealed record LeadInput(string Name, string Phone, string Note);

/// <summary>A visitor's request to be contacted, validated: trimmed name and note, the phone number as digits.</summary>
public sealed record LeadDetails(string Name, string Phone, string Note)
{
    public const int MaxName = 100;
    public const int MaxNote = 1000;

    public static LeadDetails Parse(LeadInput input)
    {
        ArgumentNullException.ThrowIfNull(input);
        var name = CatalogText.Text(input.Name, MaxName, multiline: false);
        if (name.Length == 0)
        {
            throw CatalogText.Invalid();
        }
        return new LeadDetails(name, PhoneNumbers.Digits(input.Phone), CatalogText.Text(input.Note, MaxNote, multiline: true));
    }

    public static bool IsValid(LeadInput? input)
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
}

/// <summary>The stored codes of the lead enumerations.</summary>
public static class LeadCodes
{
    public static string Code(this ZaloStatus status) => status switch
    {
        ZaloStatus.Unchecked => "unchecked",
        ZaloStatus.Found => "found",
        ZaloStatus.NotFound => "not_found",
        _ => throw new ArgumentOutOfRangeException(nameof(status)),
    };

    public static string Code(this LeadSource source) => source switch
    {
        LeadSource.ContactPage => "contact_page",
        LeadSource.HomePage => "home_page",
        _ => throw new ArgumentOutOfRangeException(nameof(source)),
    };

    public static string Code(this LeadErasureReason reason) => reason switch
    {
        LeadErasureReason.CustomerRequest => "customer_request",
        LeadErasureReason.ConsentWithdrawn => "consent_withdrawn",
        LeadErasureReason.Spam => "spam",
        LeadErasureReason.Mistake => "mistake",
        _ => throw new ArgumentOutOfRangeException(nameof(reason)),
    };

    public static ZaloStatus StoredZalo(string code) => code switch
    {
        "unchecked" => ZaloStatus.Unchecked,
        "found" => ZaloStatus.Found,
        "not_found" => ZaloStatus.NotFound,
        _ => throw new VietstarException(ErrorCode.Internal),
    };

    public static LeadSource StoredSource(string code) => code switch
    {
        "contact_page" => LeadSource.ContactPage,
        "home_page" => LeadSource.HomePage,
        _ => throw new VietstarException(ErrorCode.Internal),
    };
}

/// <summary>
/// How long leads are kept and how the public form is limited. Retention is a business policy: 180 days by default,
/// within the "at most six months" that consent 2026-12-v1 promises, since six calendar months are never shorter than
/// 181 days. It is applied when a lead is submitted: changing it affects new leads only. Every value may be set from
/// the environment.
/// </summary>
public sealed record LeadPolicy(TimeSpan Retention, int HourlyQuota, TimeSpan ResubmissionWindow)
{
    public static readonly LeadPolicy Default = new(TimeSpan.FromDays(180), 100, TimeSpan.FromMinutes(10));

    public static LeadPolicy From(Func<string, string?> read)
    {
        ArgumentNullException.ThrowIfNull(read);
        return new LeadPolicy(
            TimeSpan.FromDays(Number(read, "VIETSTAR_LEADS_RETENTION_DAYS", Default.Retention.Days, 1, 3650)),
            Number(read, "VIETSTAR_LEADS_HOURLY_QUOTA", Default.HourlyQuota, 1, 100_000),
            TimeSpan.FromMinutes(Number(read, "VIETSTAR_LEADS_DEDUP_MINUTES", (int)Default.ResubmissionWindow.TotalMinutes, 0, 1440)));
    }

    private static int Number(Func<string, string?> read, string name, int fallback, int min, int max)
    {
        var value = read(name);
        if (value is null)
        {
            return fallback;
        }
        return int.TryParse(value, System.Globalization.NumberStyles.None, System.Globalization.CultureInfo.InvariantCulture, out var number)
            && number >= min && number <= max
            ? number
            : throw new InvalidOperationException($"{name} must be a whole number from {min} to {max}");
    }
}
