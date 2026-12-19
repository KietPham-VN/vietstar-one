using System.Text.Json;
using System.Text.Json.Serialization;
using System.Text.RegularExpressions;
using Vietstar.SharedKernel;

namespace Vietstar.Database.Pipeline;

/// <summary>
/// The typed detail of an audited action (ADR 0015, point 3): a sealed record whose properties are identifiers, whole-VND
/// amounts, decimal quantities, integers, booleans, dates and times, enumerations, <see cref="AuditText"/> and
/// <see cref="Change{T}"/> of those. Never a <c>string</c>; an architecture test enforces it for every detail type.
/// </summary>
public interface IAuditDetail;

/// <summary>A value before and after a change.</summary>
public sealed record Change<T>(T Before, T After);

/// <summary>
/// A label of company master data in an audit detail (a branch's name or address, a menu item's name): at most 300
/// characters. Never a person's data, a credential or a customer's input (implementation plan 06.2, section 3).
/// </summary>
[JsonConverter(typeof(AuditTextConverter))]
public readonly record struct AuditText
{
    public const int MaxLength = 300;

    public AuditText(string value)
    {
        ArgumentNullException.ThrowIfNull(value);
        Value = value.Length <= MaxLength ? value : throw new ArgumentOutOfRangeException(nameof(value), "audit text is limited to 300 characters");
    }

    public string Value { get; }

    public override string ToString() => Value;

    private sealed class AuditTextConverter : JsonConverter<AuditText>
    {
        public override AuditText Read(ref Utf8JsonReader reader, Type typeToConvert, JsonSerializerOptions options) => new(reader.GetString() ?? string.Empty);

        public override void Write(Utf8JsonWriter writer, AuditText value, JsonSerializerOptions options) => writer.WriteStringValue(value.Value);
    }
}

/// <summary>
/// One audit record with the optional parts of ADR 0015: the branch, a reason code from the action's closed list, a
/// short note where the codes cannot cover the case, and the typed detail.
/// </summary>
public sealed partial record AuditEntry(string Action, string ResourceType, Guid ResourceId)
{
    public const int MaxNoteLength = 200;
    public const int MaxDetailBytes = 4096;

    public Guid? BranchId { get; init; }

    /// <summary>A code of the action's closed list (lower-case letters, digits and underscores); validated by the command.</summary>
    public string? ReasonCode { get; init; }

    /// <summary>Free text typed by the actor on purpose; the screen warns that it must not hold personal data or secrets.</summary>
    public string? Note { get; init; }

    public IAuditDetail? Detail { get; init; }

    private static readonly JsonSerializerOptions Options = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
        Converters = { new JsonStringEnumConverter(JsonNamingPolicy.SnakeCaseLower) },
    };

    /// <summary>The note trimmed, or null when empty; INVALID_INPUT beyond 200 characters.</summary>
    internal string? NormalizedNote()
    {
        var note = Note?.Trim();
        if (string.IsNullOrEmpty(note))
        {
            return null;
        }
        return note.Length <= MaxNoteLength ? note : throw new VietstarException(ErrorCode.InvalidInput, "the note is limited to 200 characters");
    }

    internal string? CheckedReasonCode() =>
        ReasonCode is null || ReasonCodePattern().IsMatch(ReasonCode)
            ? ReasonCode
            : throw new InvalidOperationException($"the reason code of {Action} must be lower-case letters, digits and underscores");

    /// <summary>The detail as JSON; a detail beyond 4 kB is a programming error.</summary>
    internal string? SerializedDetail()
    {
        if (Detail is null)
        {
            return null;
        }
        var json = JsonSerializer.Serialize(Detail, Detail.GetType(), Options);
        return System.Text.Encoding.UTF8.GetByteCount(json) <= MaxDetailBytes
            ? json
            : throw new InvalidOperationException($"the audit detail of {Action} exceeds {MaxDetailBytes} bytes");
    }

    [GeneratedRegex("^[a-z][a-z0-9_]{0,49}$", RegexOptions.CultureInvariant)]
    private static partial Regex ReasonCodePattern();
}
