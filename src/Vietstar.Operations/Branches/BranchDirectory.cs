using Microsoft.EntityFrameworkCore;
using Vietstar.Database;
using Vietstar.Operations.Branches.Persistence;
using Vietstar.Operations.Persistence;
using Vietstar.SharedKernel;

namespace Vietstar.Operations.Branches;

/// <summary>What other areas need of a branch, inside the caller's transaction (ADR 0012, point 3).</summary>
internal static class BranchDirectory
{
    /// <summary>
    /// Locks the branch row (<c>FOR UPDATE</c>, until commit) and requires it to be active: NOT_FOUND for an unknown
    /// branch, FAILED_PRECONDITION for an inactive one (ADR 0014, point 9). Serializes shift openings per branch.
    /// </summary>
    public static async Task LockActiveAsync(DatabaseSession session, Guid branch, CancellationToken cancellationToken)
    {
        await using var command = session.Sql("SELECT status FROM operations_branches WHERE id = $1 FOR UPDATE").With(branch);
        RequireActive(await command.ExecuteScalarAsync(cancellationToken).ConfigureAwait(false) as string);
    }

    /// <summary>Requires the branch to exist and be active, without locking it.</summary>
    /// <summary>The code of each branch, by id.</summary>
    public static Task<Dictionary<Guid, string>> CodesAsync(DatabaseSession session, IReadOnlyCollection<Guid> branches, CancellationToken cancellationToken) =>
        session.Db<OperationsDbContext>().Set<BranchRow>().Where(b => branches.Contains(b.Id)).ToDictionaryAsync(b => b.Id, b => b.Code, cancellationToken);

    public static async Task RequireActiveAsync(DatabaseSession session, Guid branch, CancellationToken cancellationToken)
    {
        await using var command = session.Sql("SELECT status FROM operations_branches WHERE id = $1").With(branch);
        RequireActive(await command.ExecuteScalarAsync(cancellationToken).ConfigureAwait(false) as string);
    }

    /// <summary>Requires the branch to exist (reads of an inactive branch stay possible); NOT_FOUND otherwise.</summary>
    public static async Task RequireExistingAsync(DatabaseSession session, Guid branch, CancellationToken cancellationToken)
    {
        await using var command = session.Sql("SELECT 1 FROM operations_branches WHERE id = $1").With(branch);
        if (await command.ExecuteScalarAsync(cancellationToken).ConfigureAwait(false) is null)
        {
            throw new VietstarException(ErrorCode.NotFound);
        }
    }

    /// <summary>The next branch-unique order number. Holds the branch row's lock until commit.</summary>
    public static async Task<long> NextOrderNumberAsync(DatabaseSession session, Guid branch, CancellationToken cancellationToken)
    {
        await using var command = session.Sql(
            "UPDATE operations_branches SET last_order_number = last_order_number + 1 WHERE id = $1 AND status = 'active' RETURNING last_order_number")
            .With(branch);
        return await command.ExecuteScalarAsync(cancellationToken).ConfigureAwait(false) as long?
            ?? throw new VietstarException(ErrorCode.FailedPrecondition, "the branch is not active");
    }

    private static void RequireActive(string? status)
    {
        switch (status)
        {
            case null:
                throw new VietstarException(ErrorCode.NotFound);
            case Persistence.BranchStatus.Active:
                return;
            default:
                throw new VietstarException(ErrorCode.FailedPrecondition, "the branch is not active");
        }
    }
}
