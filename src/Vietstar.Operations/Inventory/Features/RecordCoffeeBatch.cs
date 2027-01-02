using FluentValidation;
using Mediator;
using Vietstar.Application;
using Vietstar.Database;
using Vietstar.Database.Pipeline;
using Vietstar.Operations.Branches;
using Vietstar.SharedKernel;

namespace Vietstar.Operations.Inventory.Features;

/// <summary>Records the actual input and yield of a coffee batch at one branch.</summary>
public sealed record RecordCoffeeBatch(
    Guid BranchId, Guid GroundsId, long GroundsMilli, Guid BrewedCoffeeId, long BrewedCoffeeMilli, string IdempotencyKey)
    : IAppCommand<Guid>, IIdempotentCommand, IBranchRequest
{
    static string IAppCommand<Guid>.Name => "operations.stock.record_coffee_batch";

    public byte[] CanonicalRequest() => CanonicalJson.Array()
        .Text(BranchId.ToString("D")).Text(GroundsId.ToString("D")).Number(GroundsMilli)
        .Text(BrewedCoffeeId.ToString("D")).Number(BrewedCoffeeMilli).EndArray().ToUtf8Bytes();
}

internal sealed class RecordCoffeeBatchValidator : AbstractValidator<RecordCoffeeBatch>
{
    public RecordCoffeeBatchValidator()
    {
        RuleFor(x => x.IdempotencyKey).NotEmpty();
        RuleFor(x => x.GroundsMilli).InclusiveBetween(1, Quantity.MaxMilli);
        RuleFor(x => x.BrewedCoffeeMilli).InclusiveBetween(1, Quantity.MaxMilli);
    }
}

internal sealed class RecordCoffeeBatchAuthorizer(IAccessControl access) : IRequestAuthorizer<RecordCoffeeBatch>
{
    public ValueTask AuthorizeAsync(RecordCoffeeBatch request, OperationContext context, CancellationToken cancellationToken) =>
        OperationsAccess.RequireAtBranchAsync(access, context, OperationsPermissions.StockReceive, request.BranchId, GrantLock.Shared, cancellationToken);
}

internal sealed class RecordCoffeeBatchHandler(DatabaseSession session, AuditLog audit, IRequestContext request, IClock clock)
    : ICommandHandler<RecordCoffeeBatch, Guid>
{
    public async ValueTask<Guid> Handle(RecordCoffeeBatch command, CancellationToken cancellationToken)
    {
        await BranchDirectory.RequireActiveAsync(session, command.BranchId, cancellationToken).ConfigureAwait(false);
        await RequireIngredientsAsync(command, cancellationToken).ConfigureAwait(false);
        var batch = UuidV7.New();
        var now = clock.UtcNow;
        var actor = OperationsAccess.Staff(request.Current);
        var grounds = Quantity.FromMilli(command.GroundsMilli);
        var brewed = Quantity.FromMilli(command.BrewedCoffeeMilli);
        await StockLedger.PostAsync(session,
            [
                new(command.BranchId, command.GroundsId, StockMovementTypes.BatchConsumption, -grounds, "coffee_batch", batch, now, actor),
                new(command.BranchId, command.BrewedCoffeeId, StockMovementTypes.BatchProduction, brewed, "coffee_batch", batch, now, actor),
            ], now, cancellationToken).ConfigureAwait(false);
        await audit.AppendAsync(new AuditEntry("operations.stock.coffee_batch_recorded", "operations.coffee_batch", batch)
        {
            BranchId = command.BranchId,
            Detail = new CoffeeBatchDetail(command.GroundsId, grounds.Value, command.BrewedCoffeeId, brewed.Value),
        }, cancellationToken).ConfigureAwait(false);
        return batch;
    }

    private async Task RequireIngredientsAsync(RecordCoffeeBatch batch, CancellationToken cancellationToken)
    {
        await using var select = session.Sql(
            """
            SELECT count(*) FROM (
                SELECT id FROM operations_ingredients
                WHERE status = 'active' AND (
                    (id = $1 AND base_unit = 'g' AND kind = 'raw') OR
                    (id = $2 AND base_unit = 'ml' AND kind = 'semi_finished'))
                ORDER BY id FOR SHARE
            ) AS matching
            """).With(batch.GroundsId).With(batch.BrewedCoffeeId);
        if (await select.ExecuteScalarAsync(cancellationToken).ConfigureAwait(false) is not 2L)
        {
            throw new VietstarException(ErrorCode.InvalidInput, "a coffee batch needs active raw grounds in grams and semi-finished coffee in millilitres");
        }
    }
}

public sealed record CoffeeBatchDetail(Guid GroundsId, decimal GroundsGrams, Guid BrewedCoffeeId, decimal BrewedCoffeeMillilitres) : IAuditDetail;
