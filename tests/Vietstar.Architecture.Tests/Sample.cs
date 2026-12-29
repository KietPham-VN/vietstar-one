using System.Reflection;
using System.Runtime.ExceptionServices;
using Vietstar.Catalog.Domain;

namespace Vietstar.Architecture.Tests;

/// <summary>
/// One fixed instance of any request or response type, built through its longest constructor: every value follows
/// from the parameter's type and name, so the same type always gives the same instance and a new, renamed, retyped or
/// reordered parameter gives another one.
/// </summary>
internal static class Sample
{
    private static readonly DateTimeOffset Instant = new(2026, 12, 20, 8, 30, 15, 123, TimeSpan.Zero);

    /// <summary>Commands parse these fields before they write them, so they must be valid.</summary>
    private static readonly ProductInput Product = new()
    {
        Slug = "slug",
        Name = "name",
        Brand = "brand",
        Model = "model",
        Category = "espresso_machine",
        Condition = "new",
        Summary = "summary",
        Description = "description",
        Specifications = [new Specification("label", "value")],
        PriceVnd = 1_000,
    };

    public static object Of(Type type, string name = "value")
    {
        var actual = Nullable.GetUnderlyingType(type) ?? type;
        if (actual.IsEnum)
        {
            return Enum.GetValues(actual).GetValue(0)!;
        }
        return Scalar(actual, name) ?? (Element(actual) is { } element ? Sequence(actual, element, name) : Construct(actual));
    }

    private static object? Scalar(Type type, string name) => type switch
    {
        _ when type == typeof(string) => Text(name),
        _ when type == typeof(bool) => true,
        _ when type == typeof(int) => Number(name),
        _ when type == typeof(long) => 1_000L + Number(name),
        _ when type == typeof(decimal) => 1.25m,
        _ when type == typeof(Guid) => new Guid(Number(name), 0, 0x7000, [0x80, 0, 0, 0, 0, 0, 0, 1]),
        _ when type == typeof(DateTimeOffset) => Instant,
        _ when type == typeof(DateOnly) => DateOnly.FromDateTime(Instant.Date),
        _ when type == typeof(TimeOnly) => TimeOnly.FromDateTime(Instant.DateTime),
        _ when type == typeof(TimeSpan) => TimeSpan.FromMinutes(Number(name)),
        _ when type == typeof(byte[]) => new byte[] { 1, 2, 3 },
        _ when type == typeof(ProductInput) => Product,
        _ => null,
    };

    /// <summary>A number of the name's letters, so that two parameters of one request differ.</summary>
    private static int Number(string name) => name.Sum(static c => c) % 1_000;

    /// <summary>The parameter's name, or a valid value where a command parses the field before it writes it.</summary>
    private static string Text(string name) => name switch
    {
        "Email" => "email@example.vn",
        "PermissionCodes" => "identity.users.read",
        _ => name,
    };

    private static Type? Element(Type type) => type.IsArray
        ? type.GetElementType()
        : type.GetInterfaces().Append(type).FirstOrDefault(static i => i.IsGenericType && i.GetGenericTypeDefinition() == typeof(IEnumerable<>))
            ?.GetGenericArguments()[0];

    /// <summary>A sequence of one element, as the array that every read-only collection interface accepts.</summary>
    private static object Sequence(Type type, Type element, string name)
    {
        var items = Array.CreateInstance(element, 1);
        items.SetValue(Of(element, name), 0);
        return type.IsInstanceOfType(items) ? items : Activator.CreateInstance(type, items)!;
    }

    private static object Construct(Type type)
    {
        var constructor = type.GetConstructors(BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance)
            // Not the copy constructor of a record.
            .Where(c => !(c.GetParameters() is [var only] && only.ParameterType == type))
            .MaxBy(static c => c.GetParameters().Length)
            ?? throw new InvalidOperationException($"{type} has no constructor: teach {nameof(Sample)} to build it");
        try
        {
            return constructor.Invoke([.. constructor.GetParameters().Select(static p => Of(p.ParameterType, p.Name!))]);
        }
        catch (TargetInvocationException error) when (error.InnerException is { } inner)
        {
            ExceptionDispatchInfo.Capture(inner).Throw();
            throw;
        }
    }
}
