using System.Reflection;
using System.Reflection.Emit;

namespace Vietstar.Architecture.Tests;

/// <summary>
/// Lists the methods each production method calls, by decoding its IL (call, callvirt, newobj, ldftn).
/// Compiler-generated async state machines and lambdas are nested types, so they are scanned too.
/// </summary>
internal static class IlCalls
{
    private static readonly Dictionary<short, OpCode> Codes = typeof(OpCodes)
        .GetFields(BindingFlags.Public | BindingFlags.Static)
        .Select(f => (OpCode)f.GetValue(null)!)
        .ToDictionary(c => c.Value);

    private const BindingFlags All = BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance | BindingFlags.Static | BindingFlags.DeclaredOnly;

    /// <summary>(caller type, callee "Namespace.Type::Method") pairs for every type of the assembly.</summary>
    public static IEnumerable<(Type Caller, string Callee)> Of(Assembly assembly)
    {
        foreach (var type in Production.Types().Where(t => t.Assembly == assembly))
        {
            var methods = type.GetMethods(All).Cast<MethodBase>().Concat(type.GetConstructors(All));
            foreach (var method in methods)
            {
                foreach (var callee in Calls(method))
                {
                    yield return (type, callee);
                }
            }
        }
    }

    private static IEnumerable<string> Calls(MethodBase method)
    {
        byte[]? il;
        try
        {
            il = method.GetMethodBody()?.GetILAsByteArray();
        }
        catch (InvalidOperationException)
        {
            yield break;
        }
        if (il is null)
        {
            yield break;
        }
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
            var code = Codes[value];
            if (code.OperandType == OperandType.InlineMethod && Target(method, BitConverter.ToInt32(il, position), typeArgs, methodArgs) is { } name)
            {
                yield return name;
            }
            position += OperandSize(code, il, position);
        }
    }

    /// <summary>The called method as <c>Type::Name</c>; null when it cannot be loaded here.</summary>
    private static string? Target(MethodBase method, int token, Type[]? typeArgs, Type[]? methodArgs)
    {
        try
        {
            var target = method.Module.ResolveMethod(token, typeArgs, methodArgs);
            return target is null ? null : $"{target.DeclaringType?.FullName ?? target.DeclaringType?.Name}::{target.Name}";
        }
        catch (Exception error) when (error is ArgumentException or TypeLoadException or FileNotFoundException or BadImageFormatException)
        {
            return null;
        }
    }

    internal static int OperandSize(OpCode code, byte[] il, int position) => code.OperandType switch
    {
        OperandType.InlineNone => 0,
        OperandType.ShortInlineBrTarget or OperandType.ShortInlineI or OperandType.ShortInlineVar => 1,
        OperandType.InlineVar => 2,
        OperandType.InlineI8 or OperandType.InlineR => 8,
        OperandType.InlineSwitch => 4 + (4 * BitConverter.ToInt32(il, position)),
        _ => 4,
    };
}
