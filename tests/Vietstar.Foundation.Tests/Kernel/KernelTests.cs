using Vietstar.Application;
using Vietstar.SharedKernel;

namespace Vietstar.Foundation.Tests.Kernel;

// Ports of the legacy shared-kernel and application unit tests.
public sealed class KernelTests
{
    [Fact]
    public void Event_preserves_correlated_request_and_uses_injected_time()
    {
        var context = new OperationContext(RequestId.Generate(), CorrelationId.Generate(), null, Actor.Anonymous);
        var at = DateTimeOffset.FromUnixTimeSeconds(42);
        var metadata = EventMetadata.Create(new AggregateRef(AggregateId.Generate(), "fixture", AggregateVersion.From(1)),
            "fixture.updated", 1, context, new FixedClock(at));
        Assert.Equal(context.CorrelationId, metadata.CorrelationId);
        Assert.Equal(CausationId.From(context.RequestId), metadata.CausationId);
        Assert.Equal(at, metadata.CreatedAt);
    }

    [Fact]
    public void Event_metadata_rejects_bad_names_versions_and_the_initial_aggregate_version()
    {
        var context = new OperationContext(RequestId.Generate(), CorrelationId.Generate(), null, Actor.Anonymous);
        var aggregate = new AggregateRef(AggregateId.Generate(), "fixture", AggregateVersion.From(1));
        Assert.Throws<DomainException>(() => EventMetadata.Create(aggregate, "bad name", 1, context, SystemClock.Instance));
        Assert.Throws<DomainException>(() => EventMetadata.Create(aggregate, "fixture.updated", 0, context, SystemClock.Instance));
        Assert.Throws<DomainException>(() => EventMetadata.Create(aggregate with { Version = AggregateVersion.Initial }, "fixture.updated", 1, context, SystemClock.Instance));
    }

    [Fact]
    public void Ids_enforce_v7_and_preserve_causation()
    {
        var request = RequestId.Generate();
        Assert.Equal(7, request.Value.Version);
        Assert.Equal(request, RequestId.From(request.Value));
        Assert.Equal(request.Value, CausationId.From(request).Value);
        Assert.Throws<DomainException>(() => AggregateId.From(Guid.Empty));
        Assert.Throws<DomainException>(() => AggregateId.From(Guid.NewGuid()));
    }

    [Fact]
    public void Aggregate_versions_are_checked()
    {
        Assert.Equal(1, AggregateVersion.Initial.Next().Value);
        Assert.Throws<DomainException>(() => AggregateVersion.From(-1));
        Assert.Throws<DomainException>(() => AggregateVersion.From(long.MaxValue).Next());
    }

    [Fact]
    public void Money_uses_exact_decimals_and_enforces_currency()
    {
        var usd = Currency.From("USD");
        var subtotal = new Money(1.01m, usd);
        Assert.Equal(1.04m, subtotal.Add(new Money(0.03m, usd)).Amount);
        Assert.Throws<DomainException>(() => subtotal.Add(new Money(1m, Currency.From("VND"))));
        Assert.Throws<DomainException>(() => Currency.From("usd"));
        Assert.Throws<DomainException>(() => Currency.From("ẞSD"));
    }

    [Fact]
    public void Page_size_validates_and_supports_lookahead()
    {
        Assert.Throws<VietstarException>(() => PageSize.From(0, 100));
        Assert.Throws<VietstarException>(() => PageSize.From(101, 100));
        Assert.Equal(101, PageSize.From(100, 100).FetchLimit);
    }

    [Fact]
    public void Cursor_round_trip_rejects_bad_scope_malformed_or_oversized_tokens()
    {
        var cursor = new KeysetCursor<long, string>(42, "stable-id");
        const string scope = "list-v1|ascending|filter:\"a\"";
        var token = KeysetCursor.Encode(cursor, scope);
        Assert.Equal(cursor, KeysetCursor.Decode<long, string>(token, scope));
        Assert.Throws<VietstarException>(() => KeysetCursor.Decode<long, string>(token, "list-v1|descending"));
        Assert.Throws<VietstarException>(() => KeysetCursor.Decode<long, string>("###", "list-v1"));
        Assert.Throws<VietstarException>(() => KeysetCursor.Decode<long, string>(new string('A', 2049), "list-v1"));
    }

    [Fact]
    public void Cursor_tokens_from_the_legacy_encoder_decode()
    {
        // base64url(serde_json {"version":1,"scope":"products","cursor":{"sort_key":42,"tie_breaker":"id"}})
        var legacy = Convert.ToBase64String("{\"version\":1,\"scope\":\"products\",\"cursor\":{\"sort_key\":42,\"tie_breaker\":\"id\"}}"u8)
            .TrimEnd('=').Replace('+', '-').Replace('/', '_');
        Assert.Equal(new KeysetCursor<long, string>(42, "id"), KeysetCursor.Decode<long, string>(legacy, "products"));
        var unknownField = Convert.ToBase64String("{\"version\":1,\"scope\":\"products\",\"cursor\":{\"sort_key\":42,\"tie_breaker\":\"id\"},\"x\":1}"u8)
            .TrimEnd('=').Replace('+', '-').Replace('/', '_');
        Assert.Throws<VietstarException>(() => KeysetCursor.Decode<long, string>(unknownField, "products"));
    }

    [Theory]
    [InlineData(ErrorCode.InvalidInput, "invalid_input")]
    [InlineData(ErrorCode.ConcurrencyConflict, "concurrency_conflict")]
    [InlineData(ErrorCode.Infrastructure, "infrastructure_unavailable")]
    [InlineData(ErrorCode.Internal, "internal_error")]
    public void Error_codes_keep_their_wire_names(ErrorCode code, string wire) => Assert.Equal(wire, code.Wire());
}
