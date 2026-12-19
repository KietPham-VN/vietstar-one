using Vietstar.Application;
using Vietstar.Database;

namespace Vietstar.Operations.Branches;

/// <summary>
/// The registry of the Branch scope (ADR 0014, point 2): a grant may name a branch that exists and is active, and only
/// this module's branch permissions. Identity and catalog permissions and the company-wide operations codes stay
/// Global, so no grant at a branch can delegate administration (OQ-07) or appear to manage company data. The row is read <c>FOR SHARE</c>, so a deactivation running at the same time waits for the
/// grant or the grant for it.
/// </summary>
internal sealed class BranchScopeRegistry : IScopeRegistry
{
    public async Task<bool> AcceptsAsync(
        DatabaseSession session, AccessScope scope, IReadOnlyCollection<string> permissions, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(session);
        ArgumentNullException.ThrowIfNull(permissions);
        if (scope is not AccessScope.BranchScope branch || !permissions.All(OperationsPermissions.Branchable))
        {
            return false;
        }
        await using var command = session.Sql("SELECT status FROM operations_branches WHERE id = $1 FOR SHARE").With(branch.Id);
        return await command.ExecuteScalarAsync(cancellationToken).ConfigureAwait(false) is Persistence.BranchStatus.Active;
    }
}
