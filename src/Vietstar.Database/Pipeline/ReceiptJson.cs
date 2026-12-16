using System.Text.Json;
using System.Text.Json.Serialization;

namespace Vietstar.Database.Pipeline;

/// <summary>
/// The JSON of a command response stored in <c>command_idempotency.response</c>: snake_case, enums as their persisted
/// codes, timestamps as RFC 3339 (the shape the legacy serde views produced, so receipts replay in either release).
/// </summary>
public static class ReceiptJson
{
    public static readonly JsonSerializerOptions Options = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.SnakeCaseLower,
        Converters = { new JsonStringEnumConverter(JsonNamingPolicy.SnakeCaseLower, allowIntegerValues: false) },
        DefaultIgnoreCondition = JsonIgnoreCondition.Never,
        RespectNullableAnnotations = true,
    };

    public static string Encode<TResponse>(TResponse response) => JsonSerializer.Serialize(response, Options);

    public static TResponse Decode<TResponse>(string json) =>
        JsonSerializer.Deserialize<TResponse>(json, Options) ?? throw new InvalidOperationException("stored receipt is empty");
}
