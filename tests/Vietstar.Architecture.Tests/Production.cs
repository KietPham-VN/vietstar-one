using System.Reflection;

namespace Vietstar.Architecture.Tests;

/// <summary>Every production assembly of the solution, loaded from the test's output directory.</summary>
internal static class Production
{
    /// <summary>Lower ranks may never reference higher ranks; equal ranks never reference each other.</summary>
    public static readonly IReadOnlyDictionary<string, int> Ranks = new Dictionary<string, int>(StringComparer.Ordinal)
    {
        ["Vietstar.SharedKernel"] = 0,
        ["Vietstar.Contracts"] = 0,
        ["Vietstar.Application"] = 1,
        ["Vietstar.Database"] = 2,
        ["Vietstar.Outbox"] = 3,
        ["Vietstar.Identity"] = 4,
        ["Vietstar.Catalog"] = 4,
        ["Vietstar.Operations"] = 4,
        ["Vietstar.Migrations"] = 5,
        ["Vietstar.Hosting"] = 5,
        ["Vietstar.Transport.Grpc"] = 5,
        ["vietstar-server"] = 6,
        ["vietstar-worker"] = 6,
        ["vietstar-admin"] = 6,
    };

    /// <summary>Business modules: never reference each other, the contracts or any transport or host.</summary>
    public static readonly string[] Modules = ["Vietstar.Identity", "Vietstar.Catalog", "Vietstar.Operations"];

    public static IReadOnlyList<Assembly> Assemblies { get; } = Load();

    private static Assembly[] Load()
    {
        var directory = AppContext.BaseDirectory;
        var loaded = new List<Assembly>();
        foreach (var name in Ranks.Keys)
        {
            var path = Path.Combine(directory, name + ".dll");
            if (File.Exists(path))
            {
                loaded.Add(Assembly.Load(AssemblyName.GetAssemblyName(path)));
            }
        }
        return [.. loaded];
    }

    public static IEnumerable<Type> Types() => Assemblies.SelectMany(a =>
    {
        try
        {
            return a.GetTypes();
        }
        catch (ReflectionTypeLoadException partial)
        {
            return partial.Types.OfType<Type>();
        }
    });

    public static IEnumerable<Type> ClosedInterfaces(Type type, Type openGeneric) =>
        type.GetInterfaces().Where(i => i.IsGenericType && i.GetGenericTypeDefinition() == openGeneric);
}
