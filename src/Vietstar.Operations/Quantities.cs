using Vietstar.SharedKernel;

namespace Vietstar.Operations;

/// <summary>The unit an ingredient is counted in (BR-POS-024). Stored as <c>g</c>, <c>ml</c> or <c>piece</c>.</summary>
public enum BaseUnit
{
    Gram,
    Millilitre,
    Piece,
}

/// <summary>A unit staff may enter a quantity in: the base unit or its standard multiple (ADR 0013).</summary>
public enum EnteredUnit
{
    Gram,
    Kilogram,
    Millilitre,
    Litre,
    Piece,
}

public static class Units
{
    public static string Code(this BaseUnit unit) => unit switch
    {
        BaseUnit.Gram => "g",
        BaseUnit.Millilitre => "ml",
        BaseUnit.Piece => "piece",
        _ => throw new ArgumentOutOfRangeException(nameof(unit)),
    };

    public static BaseUnit ParseBase(string code) => code switch
    {
        "g" => BaseUnit.Gram,
        "ml" => BaseUnit.Millilitre,
        "piece" => BaseUnit.Piece,
        _ => throw new VietstarException(ErrorCode.Internal, "unknown base unit"),
    };

    public static string Code(this EnteredUnit unit) => unit switch
    {
        EnteredUnit.Gram => "g",
        EnteredUnit.Kilogram => "kg",
        EnteredUnit.Millilitre => "ml",
        EnteredUnit.Litre => "l",
        EnteredUnit.Piece => "piece",
        _ => throw new ArgumentOutOfRangeException(nameof(unit)),
    };

    /// <summary>How many base units one entered unit is. Fixed factors only; pack units arrive in 06.3.</summary>
    public static decimal Factor(this EnteredUnit unit) => unit is EnteredUnit.Kilogram or EnteredUnit.Litre ? 1_000m : 1m;

    /// <summary>The base unit an entered unit converts to.</summary>
    public static BaseUnit Base(this EnteredUnit unit) => unit switch
    {
        EnteredUnit.Gram or EnteredUnit.Kilogram => BaseUnit.Gram,
        EnteredUnit.Millilitre or EnteredUnit.Litre => BaseUnit.Millilitre,
        EnteredUnit.Piece => BaseUnit.Piece,
        _ => throw new ArgumentOutOfRangeException(nameof(unit)),
    };
}

/// <summary>
/// A quantity in an ingredient's base unit with exactly three decimals (<c>numeric(18,3)</c>, ADR 0013). Created from
/// thousandths, which is also its canonical and transport form, so one value has one spelling. Never rounded: a value
/// with more decimals, or outside ±10^12 base units, is invalid input.
/// </summary>
public readonly record struct Quantity : IComparable<Quantity>
{
    /// <summary>10^12 base units, in thousandths.</summary>
    public const long MaxMilli = 1_000_000_000_000_000;

    private Quantity(long milli) => Milli = milli;

    /// <summary>The value in thousandths of the base unit.</summary>
    public long Milli { get; }

    /// <summary>The value with scale 3, as stored.</summary>
    public decimal Value => decimal.Divide(new decimal(Milli), 1_000m) + 0.000m;

    public bool IsNegative => Milli < 0;

    public static Quantity Zero => default;

    public static Quantity FromMilli(long milli) =>
        milli is > MaxMilli or < -MaxMilli ? throw new VietstarException(ErrorCode.InvalidInput, "quantity out of range") : new Quantity(milli);

    /// <summary>A stored or computed decimal; more than three decimals is refused, never rounded.</summary>
    public static Quantity FromDecimal(decimal value)
    {
        var scaled = value * 1_000m;
        if (scaled != decimal.Truncate(scaled) || scaled > MaxMilli || scaled < -MaxMilli)
        {
            throw new VietstarException(ErrorCode.InvalidInput, "quantity has more than three decimals or is out of range");
        }
        return new Quantity(decimal.ToInt64(scaled));
    }

    /// <summary>A quantity entered in <paramref name="unit"/> (thousandths of it), converted to <paramref name="baseUnit"/>.</summary>
    public static Quantity FromEntered(long enteredMilli, EnteredUnit unit, BaseUnit baseUnit)
    {
        if (unit.Base() != baseUnit)
        {
            throw new VietstarException(ErrorCode.InvalidInput, "the unit does not fit the ingredient");
        }
        return FromDecimal(FromMilli(enteredMilli).Value * unit.Factor());
    }

    /// <summary>This quantity for <paramref name="count"/> items (a recipe line times the order line's quantity).</summary>
    public Quantity Times(int count) => FromMilli(checked(Milli * count));

    public static Quantity operator +(Quantity left, Quantity right) => FromMilli(checked(left.Milli + right.Milli));

    public static Quantity operator -(Quantity value) => new(-value.Milli);

    public static bool operator <(Quantity left, Quantity right) => left.Milli < right.Milli;

    public static bool operator >(Quantity left, Quantity right) => left.Milli > right.Milli;

    public static bool operator <=(Quantity left, Quantity right) => left.Milli <= right.Milli;

    public static bool operator >=(Quantity left, Quantity right) => left.Milli >= right.Milli;

    public int CompareTo(Quantity other) => Milli.CompareTo(other.Milli);

    public Quantity Add(Quantity other) => this + other;

    public Quantity Negate() => -this;
}

/// <summary>
/// An acquisition cost per base unit in VND with six decimals (<c>numeric(18,6)</c>, ADR 0013), from 0 to 10^9 VND.
/// Stored as entered; no cost is derived in increment 06.1.
/// </summary>
public readonly record struct UnitCost
{
    /// <summary>10^9 VND, in millionths.</summary>
    public const long MaxMicro = 1_000_000_000_000_000;

    private UnitCost(long micro) => Micro = micro;

    public long Micro { get; }

    public decimal Value => decimal.Divide(new decimal(Micro), 1_000_000m) + 0.000000m;

    public static UnitCost FromMicro(long micro) =>
        micro is < 0 or > MaxMicro ? throw new VietstarException(ErrorCode.InvalidInput, "unit cost out of range") : new UnitCost(micro);

    public static UnitCost FromDecimal(decimal value)
    {
        var scaled = value * 1_000_000m;
        if (scaled != decimal.Truncate(scaled) || scaled < 0 || scaled > MaxMicro)
        {
            throw new VietstarException(ErrorCode.InvalidInput, "unit cost has more than six decimals or is out of range");
        }
        return FromMicro(decimal.ToInt64(scaled));
    }
}
