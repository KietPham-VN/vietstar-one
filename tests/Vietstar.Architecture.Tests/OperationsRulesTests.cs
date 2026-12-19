using System.Collections;
using System.Reflection;
using System.Reflection.Emit;
using Vietstar.Application;

namespace Vietstar.Architecture.Tests;

/// <summary>
/// The rules of the operations module (ADR 0012 points 2 and 3, ADR 0013, ADR 0014 point 4): areas reach each other
/// only through the area's root namespace, every request declares one scope, every permission code is in the central
/// list, no binary floating point exists in the module and audit detail holds no free text (ADR 0015).
/// </summary>
public sealed class OperationsRulesTests
{
    private const string ModuleName = "Vietstar.Operations";
    private const string Prefix = ModuleName + ".";

    private static readonly string[] Areas = ["Branches", "Menu", "Inventory", "Recipes", "Shifts", "Sales", "Payments", "Reporting", "Audit"];

    private static readonly string[] ScopeMarkers =
        [Prefix + "IBranchRequest", Prefix + "IBranchResourceRequest", Prefix + "ICompanyRequest", Prefix + "IAnyBranchRequest"];

    private const BindingFlags All = BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance | BindingFlags.Static | BindingFlags.DeclaredOnly;

    private static Assembly Module => Production.Assemblies.Single(a => a.GetName().Name == ModuleName);

    private static Type[] ModuleTypes() => [.. Production.Types().Where(t => t.Assembly == Module)];

    [Fact]
    public void Areas_reach_each_other_only_through_their_root_namespace()
    {
        // An area's Features and Persistence namespaces are its own. Another area uses its root namespace (views and
        // internal services such as BranchDirectory or StockLedger). Persistence mappings may name another area's rows,
        // so that the schema declares its foreign keys.
        var problems = new List<string>();
        var crossings = 0;
        foreach (var type in ModuleTypes())
        {
            var (area, part) = Place(type);
            if (area is null)
            {
                continue;
            }
            var mapping = part == "Persistence" && type.GetInterfaces().Any(i => i.IsGenericType
                && i.GetGenericTypeDefinition().FullName == "Microsoft.EntityFrameworkCore.IEntityTypeConfiguration`1");
            foreach (var used in References(type).Distinct())
            {
                var (usedArea, usedPart) = Place(used);
                if (usedArea is null || usedArea == area)
                {
                    continue;
                }
                crossings++;
                if (usedPart is not null && !(mapping && usedPart == "Persistence"))
                {
                    problems.Add($"{type.FullName} uses {used.FullName}");
                }
            }
        }
        Assert.True(crossings >= 10, $"only {crossings} references between areas found: the walk is not seeing them");
        var found = problems.Distinct().Order(StringComparer.Ordinal).ToArray();
        Assert.True(found.Length == 0, string.Join(Environment.NewLine, found));
    }

    [Fact]
    public void Every_request_declares_exactly_one_scope()
    {
        var requests = ModuleTypes().Where(t => !t.IsAbstract && !t.IsInterface
            && (Production.ClosedInterfaces(t, typeof(IAppCommand<>)).Any() || Production.ClosedInterfaces(t, typeof(IAppQuery<>)).Any())).ToArray();
        Assert.True(requests.Length >= 25, $"only {requests.Length} operations requests discovered");
        var problems = requests
            .Select(r => (r, Count: r.GetInterfaces().Count(i => ScopeMarkers.Contains(i.FullName))))
            .Where(x => x.Count != 1)
            .Select(x => $"{x.r.FullName}: {x.Count} scope markers")
            .ToArray();
        Assert.Empty(problems);
    }

    [Fact]
    public void Every_permission_code_is_in_the_central_list()
    {
        var module = Codes(Prefix + "OperationsPermissions", entry => (string)entry!);
        var central = Codes("Vietstar.Identity.Domain.Permissions",
            entry => (string)entry!.GetType().GetProperty("Code")!.GetValue(entry)!);
        Assert.Equal(19, module.Count);
        Assert.All(module, code => Assert.StartsWith("operations.", code, StringComparison.Ordinal));
        Assert.Empty(module.Except(central));
        // Every constant of the class is in its All list, so a new constant cannot be forgotten there.
        var constants = Production.Types().Single(t => t.FullName == Prefix + "OperationsPermissions")
            .GetFields(BindingFlags.Public | BindingFlags.Static).Where(f => f.IsLiteral).Select(f => (string)f.GetRawConstantValue()!);
        Assert.Equal(constants.Order(StringComparer.Ordinal), module.Order(StringComparer.Ordinal));
    }

    [Fact]
    public void Audit_detail_holds_no_free_text()
    {
        // ADR 0015 point 4: detail is built from identifiers, numbers, flags, enumerations and bounded master-data labels
        // (AuditText); a string property could carry what staff type at the counter or a credential.
        var details = Production.Types().Where(t => typeof(Vietstar.Database.Pipeline.IAuditDetail).IsAssignableFrom(t) && t.IsClass).ToList();
        Assert.NotEmpty(details);
        var strings = details.SelectMany(t => t.GetProperties(BindingFlags.Public | BindingFlags.Instance))
            .Where(p => Unwrapped(p.PropertyType).Any(x => x == typeof(string) || x == typeof(object) || typeof(IEnumerable).IsAssignableFrom(x)))
            .Select(p => $"{p.DeclaringType!.FullName}.{p.Name}");
        Assert.Empty(strings);

        static IEnumerable<Type> Unwrapped(Type type)
        {
            yield return type;
            foreach (var argument in type.IsGenericType ? type.GetGenericArguments() : [])
            {
                foreach (var inner in Unwrapped(argument))
                {
                    yield return inner;
                }
            }
        }
    }

    [Fact]
    public void The_module_uses_no_binary_floating_point()
    {
        // ADR 0013: quantities, costs and money are decimal or scaled integers; a double rounds silently.
        Type[] floating = [typeof(double), typeof(float), typeof(Half)];
        var problems = ModuleTypes()
            .SelectMany(t => References(t).Where(floating.Contains).Select(_ => t.FullName))
            .Distinct()
            .Order(StringComparer.Ordinal)
            .ToArray();
        Assert.Empty(problems);
    }

    private static List<string> Codes(string typeName, Func<object?, string> code)
    {
        var type = Production.Types().Single(t => t.FullName == typeName);
        var all = (IEnumerable)((MemberInfo?)type.GetField("All", BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Static) switch
        {
            FieldInfo field => field.GetValue(null),
            _ => type.GetProperty("All", BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Static)!.GetValue(null),
        })!;
        return [.. all.Cast<object?>().Select(code)];
    }

    private static (string? Area, string? Part) Place(Type type)
    {
        var name = type.Namespace;
        if (name is null || !name.StartsWith(Prefix, StringComparison.Ordinal))
        {
            return (null, null);
        }
        var parts = name[Prefix.Length..].Split('.');
        return Areas.Contains(parts[0]) ? (parts[0], parts.Length > 1 ? parts[1] : null) : (null, null);
    }

    /// <summary>Every type a type names: its signatures, members, locals and the operands of its IL.</summary>
    private static IEnumerable<Type> References(Type type)
    {
        IEnumerable<Type> direct = [.. type.GetInterfaces(), .. type.BaseType is { } b ? [b] : Array.Empty<Type>()];
        direct = direct.Concat(type.GetFields(All).Select(f => f.FieldType));
        direct = direct.Concat(type.GetProperties(All).Select(p => p.PropertyType));
        foreach (var method in type.GetMethods(All).Cast<MethodBase>().Concat(type.GetConstructors(All)))
        {
            direct = direct.Concat(method.GetParameters().Select(p => p.ParameterType));
            if (method is MethodInfo info)
            {
                direct = direct.Concat([info.ReturnType]);
            }
            direct = direct.Concat(Body(method));
        }
        return direct.SelectMany(Expand);
    }

    private static IEnumerable<Type> Body(MethodBase method)
    {
        MethodBody? body;
        try
        {
            body = method.GetMethodBody();
        }
        catch (InvalidOperationException)
        {
            yield break;
        }
        if (body is null)
        {
            yield break;
        }
        foreach (var local in body.LocalVariables)
        {
            yield return local.LocalType;
        }
        var il = body.GetILAsByteArray() ?? [];
        var typeArgs = method.DeclaringType?.IsGenericType == true ? method.DeclaringType.GetGenericArguments() : null;
        var methodArgs = method.IsGenericMethod ? method.GetGenericArguments() : null;
        var position = 0;
        while (position < il.Length)
        {
            short value = il[position++];
            if (value == 0xFE)
            {
                value = unchecked((short)(0xFE00 | il[position++]));
            }
            var code = OpCodesByValue[value];
            if (code.OperandType is OperandType.InlineMethod or OperandType.InlineField or OperandType.InlineType or OperandType.InlineTok)
            {
                MemberInfo? member = null;
                try
                {
                    member = method.Module.ResolveMember(BitConverter.ToInt32(il, position), typeArgs, methodArgs);
                }
                catch (Exception error) when (error is ArgumentException or TypeLoadException or FileNotFoundException or BadImageFormatException)
                {
                    member = null;
                }
                foreach (var used in Named(member))
                {
                    yield return used;
                }
            }
            position += code.OperandType switch
            {
                OperandType.InlineNone => 0,
                OperandType.ShortInlineBrTarget or OperandType.ShortInlineI or OperandType.ShortInlineVar => 1,
                OperandType.InlineVar => 2,
                OperandType.InlineI8 or OperandType.InlineR => 8,
                OperandType.InlineSwitch => 4 + (4 * BitConverter.ToInt32(il, position)),
                _ => 4,
            };
        }
    }

    private static IEnumerable<Type> Named(MemberInfo? member) => member switch
    {
        Type type => [type],
        FieldInfo field => [field.DeclaringType!, field.FieldType],
        MethodInfo method => [method.DeclaringType!, method.ReturnType, .. method.GetParameters().Select(p => p.ParameterType),
            .. method.IsGenericMethod ? method.GetGenericArguments() : []],
        ConstructorInfo constructor => [constructor.DeclaringType!, .. constructor.GetParameters().Select(p => p.ParameterType)],
        _ => [],
    };

    private static IEnumerable<Type> Expand(Type? type)
    {
        if (type is null || type.IsGenericParameter)
        {
            yield break;
        }
        if (type.HasElementType)
        {
            foreach (var element in Expand(type.GetElementType()))
            {
                yield return element;
            }
            yield break;
        }
        yield return type;
        if (type.IsGenericType)
        {
            foreach (var argument in type.GetGenericArguments().SelectMany(Expand))
            {
                yield return argument;
            }
        }
    }

    private static readonly Dictionary<short, OpCode> OpCodesByValue = typeof(OpCodes)
        .GetFields(BindingFlags.Public | BindingFlags.Static)
        .Select(f => (OpCode)f.GetValue(null)!)
        .ToDictionary(c => c.Value);
}
