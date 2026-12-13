using System.Text.Json;
using System.Text.Json.Serialization;
using Vietstar.Application;

namespace Vietstar.Database.Pipeline;

/// <summary>
/// Default receipt codec: snake_case JSON, enums as their persisted codes, timestamps as RFC 3339 — the same
/// shape the legacy serde views produced, so receipts written by either implementation replay in the other.
/// </summary>
public sealed class JsonReceiptCodec<TResponse> : IReceiptCodec<TResponse>
{
    public string Encode(TResponse response) => JsonSerializer.Serialize(response, ReceiptJson.Options);

    public TResponse Decode(string json) =>
        JsonSerializer.Deserialize<TResponse>(json, ReceiptJson.Options)
        ?? throw new InvalidOperationException("stored receipt is empty");
}

public static class ReceiptJson
{
    public static readonly JsonSerializerOptions Options = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.SnakeCaseLower,
        Converters = { new JsonStringEnumConverter(JsonNamingPolicy.SnakeCaseLower, allowIntegerValues: false) },
        DefaultIgnoreCondition = JsonIgnoreCondition.Never,
        RespectNullableAnnotations = true,
    };
}
