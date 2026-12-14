using System.Text.Json.Nodes;
using FluentValidation;
using Mediator;
using Microsoft.EntityFrameworkCore;
using Vietstar.Application;
using Vietstar.Database;
using Vietstar.Database.Pipeline;
using Vietstar.SharedKernel;

namespace Vietstar.Foundation.Tests;

public sealed record ItemView(Guid Id, string Name, long Version);

/// <summary>What the handler should do after its writes, to exercise failure paths.</summary>
public enum After { Nothing, Throw, SerializationFailure, CancelToken, BeginTransaction, CommitViaSql, NestedCommand }

/// <summary>Creates a test item, appends audit and an event. The full command shape every module uses.</summary>
public sealed record CreateItem(Guid Id, string Name, string? IdempotencyKey = null, After After = After.Nothing)
    : IAppCommand<ItemView>, IIdempotentCommand
{
    public static string Name_ => "test.items.create";
    static string IAppCommand<ItemView>.Name => Name_;

    // A cancellation source the handler can trip to simulate a client going away mid-request.
    public CancellationTokenSource? Cancel { get; init; }

    public byte[] CanonicalRequest() => CanonicalJson.Array().Text(Id.ToString()).Text(Name).EndArray().ToUtf8Bytes();
}

internal sealed class CreateItemValidator : AbstractValidator<CreateItem>
{
    public CreateItemValidator(Probe probe)
    {
        RuleFor(x => x.Name).NotEmpty().MaximumLength(50).Must(_ => { probe.Step("validate"); return true; });
    }
}

internal sealed class CreateItemAuthorizer(DatabaseSession session, Probe probe) : IRequestAuthorizer<CreateItem>
{
    public async ValueTask AuthorizeAsync(CreateItem request, OperationContext context, CancellationToken cancellationToken)
    {
        probe.Step("authorize");
        await TestAccess.RequireAsync(session, context, "test.items.create", cancellationToken);
    }
}

internal sealed class CreateItemHandler(DatabaseSession session, AuditLog audit, IRequestContext requestContext, IClock clock, Probe probe, ISender sender)
    : ICommandHandler<CreateItem, ItemView>
{
    public async ValueTask<ItemView> Handle(CreateItem command, CancellationToken cancellationToken)
    {
        probe.Step("handle");
        probe.HandlerRan();
        var db = session.Db<TestDbContext>();
        db.Items.Add(new TestItem { Id = command.Id, Name = command.Name, Version = 1 });
        await db.SaveChangesAsync(cancellationToken);
        await audit.AppendAsync("test.item.created", "test.item", command.Id, cancellationToken);
        session.Events.Record(
            EventMetadata.Create(new AggregateRef(AggregateId.From(command.Id), "test.item", AggregateVersion.From(1)), "test.item.created", 1, requestContext.Current, clock),
            new JsonObject { ["item_id"] = command.Id.ToString(), ["version"] = 1 });

        switch (command.After)
        {
            case After.Throw:
                throw new VietstarException(ErrorCode.FailedPrecondition);
            case After.SerializationFailure:
                await using (var fail = session.Sql("SELECT test_fail_serialization()"))
                {
                    await fail.ExecuteNonQueryAsync(cancellationToken);
                }
                break;
            case After.CancelToken:
                await command.Cancel!.CancelAsync();
                break;
            case After.BeginTransaction:
                await db.Database.BeginTransactionAsync(cancellationToken);
                break;
            case After.CommitViaSql:
                await db.Database.ExecuteSqlRawAsync("COMMIT", cancellationToken);
                break;
            case After.NestedCommand:
                await sender.Send(new CreateItem(Guid.CreateVersion7(), "nested"), cancellationToken);
                break;
            case After.Nothing:
            default:
                break;
        }
        return new ItemView(command.Id, command.Name, 1);
    }
}

/// <summary>A command that deliberately has no authorizer: the pipeline must refuse it.</summary>
public sealed record UnguardedCommand(Guid Id) : IAppCommand<Unit>
{
    static string IAppCommand<Unit>.Name => "test.items.unguarded";
}

internal sealed class UnguardedCommandHandler(DatabaseSession session, Probe probe) : ICommandHandler<UnguardedCommand, Unit>
{
    public async ValueTask<Unit> Handle(UnguardedCommand command, CancellationToken cancellationToken)
    {
        probe.HandlerRan();
        var db = session.Db<TestDbContext>();
        db.Items.Add(new TestItem { Id = command.Id, Name = "unguarded", Version = 1 });
        await db.SaveChangesAsync(cancellationToken);
        return Unit.Value;
    }
}

public sealed record GetItem(Guid Id, bool TryWrite = false) : IAppQuery<ItemView?>
{
    static string IAppQuery<ItemView?>.Name => "test.items.get";
}

internal sealed class GetItemAuthorizer(DatabaseSession session) : IRequestAuthorizer<GetItem>
{
    public ValueTask AuthorizeAsync(GetItem request, OperationContext context, CancellationToken cancellationToken) =>
        TestAccess.RequireAsync(session, context, "test.items.read", cancellationToken);
}

internal sealed class GetItemHandler(DatabaseSession session) : IQueryHandler<GetItem, ItemView?>
{
    public async ValueTask<ItemView?> Handle(GetItem query, CancellationToken cancellationToken)
    {
        var db = session.Db<TestDbContext>();
        if (query.TryWrite)
        {
            db.Items.Add(new TestItem { Id = query.Id, Name = "from-query", Version = 1 });
            await db.SaveChangesAsync(cancellationToken);
        }
        return await db.Items.Where(x => x.Id == query.Id).Select(x => new ItemView(x.Id, x.Name, x.Version)).SingleOrDefaultAsync(cancellationToken);
    }
}

/// <summary>Minimal permission check against the test table, inside the pipeline transaction.</summary>
internal static class TestAccess
{
    public static async ValueTask RequireAsync(DatabaseSession session, OperationContext context, string permission, CancellationToken cancellationToken)
    {
        var principal = context.Actor.PrincipalIdOrNull ?? throw new VietstarException(ErrorCode.Unauthenticated);
        await using var command = session.Sql("SELECT EXISTS (SELECT 1 FROM test_permissions WHERE principal_id = $1 AND permission = $2)");
        command.Parameters.AddWithValue(principal.Value);
        command.Parameters.AddWithValue(permission);
        if (!(bool)(await command.ExecuteScalarAsync(cancellationToken))!)
        {
            throw new VietstarException(ErrorCode.PermissionDenied);
        }
    }
}
