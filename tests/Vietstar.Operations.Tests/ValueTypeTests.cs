using System.Globalization;
using Npgsql;
using Vietstar.SharedKernel;
using Vietstar.TestSupport;

namespace Vietstar.Operations.Tests;

/// <summary>ADR 0013: exact quantities and costs, fixed unit factors, no silent rounding; ADR 0012: the business date.</summary>
public sealed class ValueTypeTests
{
    [Fact]
    public void A_tenth_of_a_kilogram_entered_three_times_is_exactly_300_grams()
    {
        // AC-US-POS-012-05: no floating-point drift.
        var tenth = Quantity.FromEntered(100, EnteredUnit.Kilogram, BaseUnit.Gram);
        var total = tenth + tenth + tenth;
        Assert.Equal(300m, total.Value);
        Assert.Equal(300_000L, total.Milli);
    }

    [Fact]
    public void Five_kilograms_are_stored_as_5000_grams()
    {
        // AC-US-POS-012-01.
        var received = Quantity.FromEntered(5_000, EnteredUnit.Kilogram, BaseUnit.Gram);
        Assert.Equal(5_000m, received.Value);
        Assert.Equal(1_000m, EnteredUnit.Kilogram.Factor());
    }

    [Theory]
    [InlineData(EnteredUnit.Kilogram, BaseUnit.Millilitre)]
    [InlineData(EnteredUnit.Litre, BaseUnit.Gram)]
    [InlineData(EnteredUnit.Piece, BaseUnit.Gram)]
    [InlineData(EnteredUnit.Gram, BaseUnit.Piece)]
    public void A_unit_of_another_dimension_is_invalid_input(EnteredUnit unit, BaseUnit baseUnit)
    {
        var error = Assert.Throws<VietstarException>(() => Quantity.FromEntered(1_000, unit, baseUnit));
        Assert.Equal(ErrorCode.InvalidInput, error.Code);
    }

    [Fact]
    public void Quantities_outside_the_range_are_refused()
    {
        Assert.Throws<VietstarException>(() => Quantity.FromMilli(Quantity.MaxMilli + 1));
        Assert.Throws<VietstarException>(() => Quantity.FromMilli(-Quantity.MaxMilli - 1));
        Assert.Throws<VietstarException>(() => Quantity.FromEntered(Quantity.MaxMilli, EnteredUnit.Kilogram, BaseUnit.Gram));
    }

    [Fact]
    public void A_quantity_has_one_canonical_form_whatever_its_decimal_scale()
    {
        // 0.1 and 0.100 are one value: the fingerprint of a command must not depend on the scale in memory.
        Assert.Equal(Quantity.FromDecimal(0.1m).Milli, Quantity.FromDecimal(0.100m).Milli);
        Assert.Equal(Quantity.FromDecimal(0.1m), Quantity.FromDecimal(0.100m));
        Assert.Equal("0.100", Quantity.FromDecimal(0.1m).Value.ToString(CultureInfo.InvariantCulture));
    }

    [Fact]
    public void More_decimals_than_a_quantity_allows_are_refused_not_rounded()
    {
        var error = Assert.Throws<VietstarException>(() => Quantity.FromDecimal(0.0005m));
        Assert.Equal(ErrorCode.InvalidInput, error.Code);
    }

    [Fact]
    public void Recipe_consumption_is_exact()
    {
        // 18 g of beans for 2 cups, deducted: -36 g (AC-US-POS-030-01).
        var perCup = Quantity.FromMilli(18_000);
        Assert.Equal(-36m, (-perCup.Times(2)).Value);
    }

    [Fact]
    public void Unit_costs_keep_six_decimals_and_are_never_negative()
    {
        Assert.Equal(230.4567m, UnitCost.FromMicro(230_456_700).Value);
        Assert.Throws<VietstarException>(() => UnitCost.FromMicro(-1));
        Assert.Throws<VietstarException>(() => UnitCost.FromMicro(UnitCost.MaxMicro + 1));
    }

    [Theory]
    [InlineData("2026-12-18T16:59:59Z", "2026-12-18")]
    [InlineData("2026-12-18T17:00:00Z", "2026-12-19")]
    [InlineData("2026-12-31T23:30:00Z", "2027-01-01")]
    [InlineData("2027-01-01T00:00:00+07:00", "2027-01-01")]
    public void The_business_date_is_the_calendar_date_in_Ho_Chi_Minh_City(string instant, string date)
    {
        Assert.Equal(DateOnly.Parse(date, CultureInfo.InvariantCulture),
            BusinessDate.Of(DateTimeOffset.Parse(instant, CultureInfo.InvariantCulture)));
    }

    [Theory]
    [InlineData(null, null, true)]
    [InlineData("0001-01-02", "9999-12-30", true)]
    [InlineData("2024-02-29", "2024-02-29", true)]
    [InlineData("0001-01-01", null, false)]
    [InlineData(null, "9999-12-31", false)]
    [InlineData("0001-01-01", "9999-12-31", false)]
    [InlineData("9999-12-31", null, false)]
    [InlineData(null, "0001-01-01", false)]
    [InlineData("2026-12-21", "2026-12-20", false)]
    public void A_period_has_days_with_representable_bounds_in_order(string? from, string? to, bool valid)
    {
        static DateOnly? Day(string? text) => text is null ? null : DateOnly.Parse(text, CultureInfo.InvariantCulture);
        Assert.Equal(valid, BusinessDate.IsPeriod(Day(from), Day(to)));
    }

    [Fact]
    public void The_first_and_last_business_dates_have_a_start_and_an_end()
    {
        Assert.Equal(new DateTimeOffset(1, 1, 1, 17, 0, 0, TimeSpan.Zero), BusinessDate.Start(BusinessDate.First));
        Assert.Equal(new DateTimeOffset(9999, 12, 30, 17, 0, 0, TimeSpan.Zero), BusinessDate.End(BusinessDate.Last));
        Assert.Throws<ArgumentOutOfRangeException>(() => BusinessDate.Start(DateOnly.MinValue));
        Assert.Throws<ArgumentOutOfRangeException>(() => BusinessDate.End(DateOnly.MaxValue));
    }

    [Fact]
    public async Task The_business_date_agrees_with_PostgreSQL_time_zone_data()
    {
        await using var database = await TestDatabase.CreateEmptyAsync(TestContext.Current.CancellationToken);
        await using var connection = new NpgsqlConnection(database.ConnectionString);
        await connection.OpenAsync(TestContext.Current.CancellationToken);
        var start = new DateTimeOffset(2026, 12, 18, 16, 0, 0, TimeSpan.Zero);
        for (var minutes = 0; minutes < 24 * 60; minutes += 30)
        {
            var instant = start.AddMinutes(minutes);
            await using var command = new NpgsqlCommand("SELECT ($1 AT TIME ZONE 'Asia/Ho_Chi_Minh')::date", connection);
            command.Parameters.AddWithValue(instant);
            var expected = (DateOnly)(await command.ExecuteScalarAsync(TestContext.Current.CancellationToken))!;
            Assert.Equal(expected, BusinessDate.Of(instant));
        }
    }
}
