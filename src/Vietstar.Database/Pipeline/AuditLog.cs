using Vietstar.Application;
using Vietstar.SharedKernel;

namespace Vietstar.Database.Pipeline;

/// <summary>
/// Appends business audit records in the current pipeline transaction, so the record commits or rolls back
/// with the change it describes. Same columns and semantics as the legacy <c>append_audit</c>.
/// </summary>
public sealed class AuditLog(DatabaseSession session, IRequestContext requestContext, IClock clock)
{
    /// <param name="action">Dotted past-tense label, e.g. <c>catalog.product.created</c>.</param>
    /// <param name="resourceType">Dotted resource type, e.g. <c>catalog.product</c>.</param>
    /// <param name="resourceId">The affected resource.</param>
    /// <param name="actorId">The audited actor (null for anonymous work).</param>
    /// <param name="cancellationToken">Cancels the insert.</param>
    public async Task AppendAsync(string action, string resourceType, Guid resourceId, Guid? actorId, CancellationToken cancellationToken)
    {
        var context = requestContext.Current;
        await using var command = session.Sql(
            """
            INSERT INTO audit_records (
                id, request_id, correlation_id, causation_id, actor_id,
                action, resource_type, resource_id, occurred_at
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
            """);
        command.Parameters.AddWithValue(UuidV7.New());
        command.Parameters.AddWithValue(context.RequestId.Value);
        command.Parameters.AddWithValue(context.CorrelationId.Value);
        command.Parameters.AddWithValue((object?)context.CausationId?.Value ?? DBNull.Value);
        command.Parameters.AddWithValue((object?)actorId ?? DBNull.Value);
        command.Parameters.AddWithValue(action);
        command.Parameters.AddWithValue(resourceType);
        command.Parameters.AddWithValue(resourceId);
        command.Parameters.AddWithValue(clock.UtcNow);
        await command.ExecuteNonQueryAsync(cancellationToken).ConfigureAwait(false);
    }

    /// <summary>Audits with the request's own actor.</summary>
    public Task AppendAsync(string action, string resourceType, Guid resourceId, CancellationToken cancellationToken) =>
        AppendAsync(action, resourceType, resourceId, requestContext.Current.Actor.AuditActorId, cancellationToken);
}
