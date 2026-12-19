using Npgsql;
using NpgsqlTypes;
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

    /// <summary>
    /// Appends a record with the optional parts of ADR 0015 (branch, reason code, note, typed detail), with the request's
    /// own actor. The outcome is <c>succeeded</c>: a record written in the command's transaction exists only if the
    /// change commits.
    /// </summary>
    public async Task AppendAsync(AuditEntry entry, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(entry);
        var note = entry.NormalizedNote();
        var reason = entry.CheckedReasonCode();
        var detail = entry.SerializedDetail();
        var context = requestContext.Current;
        await using var command = session.Sql(
            """
            INSERT INTO audit_records (
                id, request_id, correlation_id, causation_id, actor_id,
                action, resource_type, resource_id, occurred_at, branch_id, reason_code, note, detail
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
            """);
        command.Parameters.AddWithValue(UuidV7.New());
        command.Parameters.AddWithValue(context.RequestId.Value);
        command.Parameters.AddWithValue(context.CorrelationId.Value);
        command.Parameters.AddWithValue((object?)context.CausationId?.Value ?? DBNull.Value);
        command.Parameters.AddWithValue((object?)context.Actor.AuditActorId ?? DBNull.Value);
        command.Parameters.AddWithValue(entry.Action);
        command.Parameters.AddWithValue(entry.ResourceType);
        command.Parameters.AddWithValue(entry.ResourceId);
        command.Parameters.AddWithValue(clock.UtcNow);
        command.Parameters.Add(new NpgsqlParameter { Value = (object?)entry.BranchId ?? DBNull.Value, NpgsqlDbType = NpgsqlDbType.Uuid });
        command.Parameters.Add(new NpgsqlParameter { Value = (object?)reason ?? DBNull.Value, NpgsqlDbType = NpgsqlDbType.Text });
        command.Parameters.Add(new NpgsqlParameter { Value = (object?)note ?? DBNull.Value, NpgsqlDbType = NpgsqlDbType.Text });
        command.Parameters.Add(new NpgsqlParameter { Value = (object?)detail ?? DBNull.Value, NpgsqlDbType = NpgsqlDbType.Jsonb });
        await command.ExecuteNonQueryAsync(cancellationToken).ConfigureAwait(false);
    }

    /// <summary>Audits with the request's own actor.</summary>
    public Task AppendAsync(string action, string resourceType, Guid resourceId, CancellationToken cancellationToken) =>
        AppendAsync(action, resourceType, resourceId, requestContext.Current.Actor.AuditActorId, cancellationToken);
}
