using Mediator;
using Vietstar.Application;
using Vietstar.Database;
using Vietstar.SharedKernel;

namespace Vietstar.Catalog.Features.ExpireLeads;

/// <summary>
/// Housekeeping: deletes at most <see cref="Batch"/> leads whose retention has ended, oldest expiry first. Rows another
/// worker is deleting are skipped, so several workers never wait on or delete the same rows. It removes only what
/// the retention policy already hides from everyone, so it writes no audit record.
/// </summary>
public sealed record ExpireLeads(int Batch = ExpireLeads.DefaultBatch) : IAppCommand<long>
{
    public const int DefaultBatch = 500;

    static string IAppCommand<long>.Name => "catalog.lead.expire";
}

internal sealed class ExpireLeadsAuthorizer : IRequestAuthorizer<ExpireLeads>
{
    public ValueTask AuthorizeAsync(ExpireLeads request, OperationContext context, CancellationToken cancellationToken)
    {
        CatalogAccess.RequireMaintenance(context);
        return ValueTask.CompletedTask;
    }
}

internal sealed class ExpireLeadsHandler(DatabaseSession session, IClock clock) : ICommandHandler<ExpireLeads, long>
{
    public async ValueTask<long> Handle(ExpireLeads command, CancellationToken cancellationToken)
    {
        await using var delete = session.Sql(
            """
            DELETE FROM catalog_leads WHERE id IN (
                SELECT id FROM catalog_leads WHERE expires_at <= $1
                ORDER BY expires_at, id LIMIT $2
                FOR UPDATE SKIP LOCKED)
            """);
        delete.Parameters.AddWithValue(clock.UtcNow);
        delete.Parameters.AddWithValue(Math.Clamp(command.Batch, 1, 10_000));
        return await delete.ExecuteNonQueryAsync(cancellationToken).ConfigureAwait(false);
    }
}
