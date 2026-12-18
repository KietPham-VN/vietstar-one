using Mediator;
using Microsoft.EntityFrameworkCore;
using Vietstar.Application;
using Vietstar.Database;
using Vietstar.Operations.Branches.Persistence;
using Vietstar.Operations.Persistence;
using Vietstar.SharedKernel;

namespace Vietstar.Operations.Branches.Features;

/// <summary>
/// Every branch, by code. Company-wide in 06.1 (checked at Global); the list filtered to the caller's branches
/// arrives with branch grants in 06.2 (ADR 0014, point 3).
/// </summary>
public sealed record ListBranches : IAppQuery<IReadOnlyList<BranchView>>, ICompanyRequest
{
    static string IAppQuery<IReadOnlyList<BranchView>>.Name => "operations.branch.list";
}

internal sealed class ListBranchesAuthorizer(IAccessControl access) : IRequestAuthorizer<ListBranches>
{
    public ValueTask AuthorizeAsync(ListBranches request, OperationContext context, CancellationToken cancellationToken) =>
        OperationsAccess.RequireCompanyAsync(access, context, OperationsPermissions.BranchesRead, GrantLock.None, cancellationToken);
}

internal sealed class ListBranchesHandler(DatabaseSession session) : IQueryHandler<ListBranches, IReadOnlyList<BranchView>>
{
    public async ValueTask<IReadOnlyList<BranchView>> Handle(ListBranches query, CancellationToken cancellationToken)
    {
        var rows = await session.Db<OperationsDbContext>().Set<BranchRow>()
            .OrderBy(x => x.Code).ToListAsync(cancellationToken).ConfigureAwait(false);
        return [.. rows.Select(BranchViews.Of)];
    }
}
