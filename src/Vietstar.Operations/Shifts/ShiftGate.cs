using Vietstar.Database;
using Vietstar.SharedKernel;

namespace Vietstar.Operations.Shifts;

/// <summary>What other areas need of shifts, inside the caller's transaction (ADR 0012, point 3).</summary>
internal static class ShiftGate
{
    /// <summary>
    /// The branch's open shift that <paramref name="user"/> takes part in (BR-POS-069, 134). FAILED_PRECONDITION when
    /// the branch has no open shift or the user is not one of its participants.
    /// </summary>
    public static async Task<Guid> RequireParticipantAsync(DatabaseSession session, Guid branch, Guid user, CancellationToken cancellationToken)
    {
        Guid? shift = null;
        var participates = false;
        await using (var command = session.Sql(
            """
            SELECT s.id, EXISTS (SELECT 1 FROM operations_shift_participants p WHERE p.shift_id = s.id AND p.user_id = $2)
            FROM operations_shifts s WHERE s.branch_id = $1 AND s.status = 'open'
            """).With(branch).With(user))
        {
            await using var reader = await command.ExecuteReaderAsync(cancellationToken).ConfigureAwait(false);
            if (await reader.ReadAsync(cancellationToken).ConfigureAwait(false))
            {
                shift = reader.GetGuid(0);
                participates = reader.GetBoolean(1);
            }
        }
        return shift switch
        {
            null => throw new VietstarException(ErrorCode.FailedPrecondition, "the branch has no open shift"),
            { } id when participates => id,
            _ => throw new VietstarException(ErrorCode.FailedPrecondition, "the caller does not take part in the open shift"),
        };
    }
}
