namespace Vietstar.Architecture.Tests;

/// <summary>Assembly layering: no cycles by construction, modules isolated, transport without persistence.</summary>
public sealed class LayeringTests
{
    [Fact]
    public void Every_production_assembly_is_checked()
    {
        var names = Production.Assemblies.Select(a => a.GetName().Name).ToHashSet(StringComparer.Ordinal);
        foreach (var expected in new[] { "Vietstar.SharedKernel", "Vietstar.Application", "Vietstar.Database", "Vietstar.Outbox", "Vietstar.Identity", "Vietstar.Catalog", "Vietstar.Operations", "Vietstar.Migrations", "Vietstar.Transport.Grpc", "vietstar-server", "vietstar-worker", "vietstar-admin" })
        {
            Assert.Contains(expected, names);
        }
    }

    [Fact]
    public void Assemblies_reference_only_lower_layers()
    {
        var violations = new List<string>();
        foreach (var assembly in Production.Assemblies)
        {
            var name = assembly.GetName().Name!;
            var rank = Production.Ranks[name];
            foreach (var reference in assembly.GetReferencedAssemblies())
            {
                if (Production.Ranks.TryGetValue(reference.Name!, out var referenced) && referenced >= rank)
                {
                    violations.Add($"{name} -> {reference.Name}");
                }
            }
        }
        Assert.Empty(violations);
    }

    [Fact]
    public void Modules_do_not_reference_contracts_transport_or_each_other()
    {
        var violations = new List<string>();
        foreach (var module in Production.Assemblies.Where(a => Production.Modules.Contains(a.GetName().Name)))
        {
            foreach (var reference in module.GetReferencedAssemblies().Select(r => r.Name!))
            {
                if (reference is "Vietstar.Contracts" or "Vietstar.Transport.Grpc" or "Grpc.AspNetCore.Server" or "Grpc.Core.Api"
                    || (Production.Modules.Contains(reference) && reference != module.GetName().Name))
                {
                    violations.Add($"{module.GetName().Name} -> {reference}");
                }
            }
        }
        Assert.Empty(violations);
    }

    [Fact]
    public void Transport_never_touches_persistence()
    {
        var transport = Production.Assemblies.Single(a => a.GetName().Name == "Vietstar.Transport.Grpc");
        var references = transport.GetReferencedAssemblies().Select(r => r.Name).ToArray();
        Assert.DoesNotContain("Microsoft.EntityFrameworkCore", references);
        Assert.DoesNotContain("Microsoft.EntityFrameworkCore.Relational", references);
        Assert.DoesNotContain("Npgsql", references);
        Assert.DoesNotContain("Npgsql.EntityFrameworkCore.PostgreSQL", references);
    }

    [Fact]
    public void Domain_namespaces_stay_pure()
    {
        string[] forbidden = ["Microsoft.EntityFrameworkCore", "Npgsql", "Mediator", "Microsoft.AspNetCore", "Grpc", "FluentValidation", "Vietstar.Database"];
        var violations = new List<string>();
        foreach (var type in Production.Types().Where(t => t.Namespace?.Contains(".Domain", StringComparison.Ordinal) == true))
        {
            var used = type.GetFields(Flags).Select(f => f.FieldType)
                .Concat(type.GetProperties(Flags).Select(p => p.PropertyType))
                .Concat(type.GetMethods(Flags).SelectMany(m => m.GetParameters().Select(p => p.ParameterType).Append(m.ReturnType)))
                .Concat(type.GetInterfaces())
                .Append(type.BaseType)
                .OfType<Type>();
            foreach (var dependency in used.Where(d => forbidden.Any(f => d.FullName?.StartsWith(f, StringComparison.Ordinal) == true)))
            {
                violations.Add($"{type.FullName} uses {dependency.FullName}");
            }
        }
        Assert.Empty(violations.Distinct());
    }

    private const global::System.Reflection.BindingFlags Flags =
        global::System.Reflection.BindingFlags.Public | global::System.Reflection.BindingFlags.NonPublic |
        global::System.Reflection.BindingFlags.Instance | global::System.Reflection.BindingFlags.Static | global::System.Reflection.BindingFlags.DeclaredOnly;
}
