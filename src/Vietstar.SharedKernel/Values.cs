using System.Globalization;

namespace Vietstar.SharedKernel;

/// <summary>Optimistic-concurrency version of an aggregate. Zero means "not yet persisted".</summary>
public readonly record struct AggregateVersion
{
    public static readonly AggregateVersion Initial = new(0);

    public long Value { get; }

    private AggregateVersion(long value) => Value = value;

    public static AggregateVersion From(long value) =>
        value >= 0 ? new AggregateVersion(value) : throw new DomainException(DomainErrorKind.InvalidAggregateVersion);

    public AggregateVersion Next() =>
        Value == long.MaxValue
            ? throw new DomainException(DomainErrorKind.AggregateVersionExhausted)
            : new AggregateVersion(Value + 1);

    public override string ToString() => Value.ToString(CultureInfo.InvariantCulture);
}
