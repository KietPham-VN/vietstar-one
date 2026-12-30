using FluentValidation;
using Mediator;
using Vietstar.Application;

namespace Vietstar.Architecture.Tests;

/// <summary>
/// Every request is reachable only through the pipeline: one internal handler, exactly one authorizer
/// (fail-closed otherwise), at most one validator, and command names unique (receipts are keyed by them).
/// </summary>
public sealed class RequestRulesTests
{
    private static readonly Type[] HandlerInterfaces = [typeof(ICommandHandler<,>), typeof(IQueryHandler<,>), typeof(IRequestHandler<,>)];

    private static IEnumerable<Type> Requests() => Production.Types()
        .Where(t => !t.IsAbstract && !t.IsInterface && (Production.ClosedInterfaces(t, typeof(IAppCommand<>)).Any() || Production.ClosedInterfaces(t, typeof(IAppQuery<>)).Any()));

    [Fact]
    public void Handlers_are_internal_and_sealed()
    {
        var handlers = Production.Types().Where(t => HandlerInterfaces.Any(h => Production.ClosedInterfaces(t, h).Any())).ToArray();
        Assert.All(handlers, h =>
        {
            Assert.False(h.IsPublic || h.IsNestedPublic, $"{h.FullName} must be internal");
            Assert.True(h.IsSealed, $"{h.FullName} must be sealed");
        });
    }

    [Fact]
    public void Mediator_requests_are_application_messages()
    {
        // Plain ICommand/IQuery/IRequest types would bypass the receipt name and the behaviors' constraints.
        var raw = Production.Types().Where(t => !t.IsInterface && !t.IsAbstract
                && (Production.ClosedInterfaces(t, typeof(ICommand<>)).Any() || Production.ClosedInterfaces(t, typeof(IQuery<>)).Any() || Production.ClosedInterfaces(t, typeof(IRequest<>)).Any()))
            .Where(t => !Production.ClosedInterfaces(t, typeof(IAppCommand<>)).Any() && !Production.ClosedInterfaces(t, typeof(IAppQuery<>)).Any())
            .Select(t => t.FullName)
            .ToArray();
        Assert.Empty(raw);
    }

    [Fact]
    public void Every_request_has_exactly_one_authorizer_and_handler()
    {
        var authorizers = Production.Types().Where(t => !t.IsAbstract && !t.IsInterface)
            .SelectMany(t => Production.ClosedInterfaces(t, typeof(IRequestAuthorizer<>)).Select(i => (Request: i.GetGenericArguments()[0], Type: t)))
            .ToLookup(x => x.Request, x => x.Type);
        var handlers = Production.Types().Where(t => !t.IsAbstract && !t.IsInterface)
            .SelectMany(t => HandlerInterfaces.SelectMany(h => Production.ClosedInterfaces(t, h)).Select(i => (Request: i.GetGenericArguments()[0], Type: t)))
            .ToLookup(x => x.Request, x => x.Type);
        var validators = Production.Types().Where(t => !t.IsAbstract && !t.IsInterface)
            .SelectMany(t => Production.ClosedInterfaces(t, typeof(IValidator<>)).Select(i => (Request: i.GetGenericArguments()[0], Type: t)))
            .ToLookup(x => x.Request, x => x.Type);
        var problems = new List<string>();
        var requests = Requests().ToArray();
        // Not vacuous: the catalog module's 8 legacy commands are among the checked requests.
        Assert.True(requests.Count(r => r.Namespace?.StartsWith("Vietstar.Catalog.", StringComparison.Ordinal) == true
            && Production.ClosedInterfaces(r, typeof(IAppCommand<>)).Any()) >= 8, "catalog commands are not discovered");
        // ... and so are the identity module's commands (users, roles, grants, sessions, maintenance).
        Assert.True(requests.Count(r => r.Namespace?.StartsWith("Vietstar.Identity.", StringComparison.Ordinal) == true
            && Production.ClosedInterfaces(r, typeof(IAppCommand<>)).Any()) >= 15, "identity commands are not discovered");
        foreach (var request in requests)
        {
            if (authorizers[request].Count() != 1)
            {
                problems.Add($"{request.FullName}: {authorizers[request].Count()} authorizers");
            }
            if (handlers[request].Distinct().Count() != 1)
            {
                problems.Add($"{request.FullName}: {handlers[request].Distinct().Count()} handlers");
            }
            if (validators[request].Count() > 1)
            {
                problems.Add($"{request.FullName}: {validators[request].Count()} validators");
            }
        }
        Assert.Empty(problems);
    }

    [Fact]
    public void Command_names_are_unique_and_well_formed()
    {
        var names = Requests().Where(t => Production.ClosedInterfaces(t, typeof(IAppCommand<>)).Any())
            .Select(t => (Type: t, Name: CommandName(t)))
            .ToArray();
        Assert.All(names, n => Assert.Matches("^[A-Za-z0-9._:/-]{1,128}$", n.Name));
        Assert.Empty(names.GroupBy(n => n.Name, StringComparer.Ordinal).Where(g => g.Count() > 1).Select(g => g.Key));
    }

    /// <summary>Reads the static abstract <c>IAppCommand.Name</c> through the interface map.</summary>
    internal static string CommandName(Type command)
    {
        var contract = command.GetInterfaces().First(i => i.IsGenericType && i.GetGenericTypeDefinition() == typeof(IAppCommand<>));
        var map = command.GetInterfaceMap(contract);
        var getter = map.InterfaceMethods.Select((m, i) => (m, i)).Single(x => x.m.Name == "get_Name").i;
        return (string)map.TargetMethods[getter].Invoke(null, null)!;
    }
}
