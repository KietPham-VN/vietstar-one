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

/// <summary>An ISO 4217-shaped currency code: three uppercase ASCII letters.</summary>
public readonly record struct Currency
{
    public string Code { get; }

    private Currency(string code) => Code = code;

    public static Currency From(string code) =>
        code is { Length: 3 } && code.All(static c => c is >= 'A' and <= 'Z')
            ? new Currency(code)
            : throw new DomainException(DomainErrorKind.InvalidCurrency);

    public override string ToString() => Code;
}

/// <summary>An exact monetary amount. Never floating point.</summary>
public readonly record struct Money(decimal Amount, Currency Currency)
{
    public Money Add(Money other)
    {
        if (other.Currency != Currency)
        {
            throw new DomainException(DomainErrorKind.CurrencyMismatch);
        }
        try
        {
            return this with { Amount = checked(Amount + other.Amount) };
        }
        catch (OverflowException)
        {
            throw new DomainException(DomainErrorKind.AmountOverflow);
        }
    }
}
