using System.Text.Json.Nodes;
using FluentValidation;
using Mediator;
using Vietstar.Application;
using Vietstar.Database;
using Vietstar.Database.Pipeline;
using Vietstar.SharedKernel;

namespace Vietstar.Outbox.Tests;

/// <summary>
/// The legacy <c>Increment</c> fixture command: adds <see cref="Delta"/> to a fixture aggregate under optimistic
/// concurrency and records one <see cref="EventType"/> event, through the shared command pipeline.
/// </summary>
public sealed record Increment(Guid Id, long Expected, long Delta, string? IdempotencyKey = null) : IAppCommand<long>, IIdempotentCommand
{
    public const string EventType = "fixture.incremented";
    public const string CommandName = "fixture.increment";

    static string IAppCommand<long>.Name => CommandName;

    public byte[] CanonicalRequest() =>
        CanonicalJson.Array().Text(Id.ToString()).Number(Expected).Number(Delta).EndArray().ToUtf8Bytes();
}

internal sealed class IncrementValidator : AbstractValidator<Increment>
{
    public IncrementValidator() => RuleFor(x => x.Delta).GreaterThan(0);
}

/// <summary>Principals may increment; anonymous callers must sign in; services are refused.</summary>
internal sealed class IncrementAuthorizer : IRequestAuthorizer<Increment>
{
    public ValueTask AuthorizeAsync(Increment request, OperationContext context, CancellationToken cancellationToken) =>
        context.Actor switch
        {
            Actor.PrincipalActor => ValueTask.CompletedTask,
            Actor.AnonymousActor => throw new VietstarException(ErrorCode.Unauthenticated),
            _ => throw new VietstarException(ErrorCode.PermissionDenied),
        };
}

internal sealed class IncrementHandler(DatabaseSession session, AuditLog audit, IRequestContext requestContext, IClock clock)
    : ICommandHandler<Increment, long>
{
    public async ValueTask<long> Handle(Increment command, CancellationToken cancellationToken)
    {
        var expected = AggregateVersion.From(command.Expected);
        var next = expected.Next();
        int updated;
        await using (var write = session.Sql("""
            UPDATE fixture_aggregate
            SET version = $2, amount = amount + $3
            WHERE id = $1 AND version = $4
            """))
        {
            write.Parameters.AddWithValue(command.Id);
            write.Parameters.AddWithValue(next.Value);
            write.Parameters.AddWithValue(command.Delta);
            write.Parameters.AddWithValue(expected.Value);
            updated = await write.ExecuteNonQueryAsync(cancellationToken);
        }
        switch (updated)
        {
            case 0:
                throw new VietstarException(ErrorCode.ConcurrencyConflict);
            case > 1:
                throw new VietstarException(ErrorCode.Internal);
        }
        session.Events.Record(
            EventMetadata.Create(new AggregateRef(AggregateId.From(command.Id), "fixture", next), Increment.EventType, 1, requestContext.Current, clock),
            new JsonObject { ["delta"] = command.Delta });
        await audit.AppendAsync(Increment.CommandName, "fixture", command.Id, cancellationToken);
        return next.Value;
    }
}

/// <summary>A consumer's projection row of one aggregate.</summary>
public sealed record ProjectionRow(long Amount, long Deliveries);

/// <summary>The legacy <c>ReadProjection</c> query.</summary>
public sealed record ReadProjection(string Consumer, Guid Id) : IAppQuery<ProjectionRow?>
{
    static string IAppQuery<ProjectionRow?>.Name => "fixture.projection";
}

internal sealed class ReadProjectionAuthorizer : IRequestAuthorizer<ReadProjection>
{
    public ValueTask AuthorizeAsync(ReadProjection request, OperationContext context, CancellationToken cancellationToken) =>
        context.Actor is Actor.PrincipalActor ? ValueTask.CompletedTask : throw new VietstarException(ErrorCode.PermissionDenied);
}

internal sealed class ReadProjectionHandler(DatabaseSession session) : IQueryHandler<ReadProjection, ProjectionRow?>
{
    public async ValueTask<ProjectionRow?> Handle(ReadProjection query, CancellationToken cancellationToken)
    {
        await using var read = session.Sql("SELECT amount, deliveries FROM fixture_projection WHERE consumer = $1 AND id = $2");
        read.Parameters.AddWithValue(query.Consumer);
        read.Parameters.AddWithValue(query.Id);
        await using var reader = await read.ExecuteReaderAsync(cancellationToken);
        return await reader.ReadAsync(cancellationToken) ? new ProjectionRow(reader.GetInt64(0), reader.GetInt64(1)) : null;
    }
}
