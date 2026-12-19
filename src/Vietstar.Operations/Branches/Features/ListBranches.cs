using Mediator;
using Microsoft.EntityFrameworkCore;
using Vietstar.Application;
using Vietstar.Database;
using Vietstar.Operations.Branches.Persistence;
using Vietstar.Operations.Persistence;
using Vietstar.SharedKernel;

namespace Vietstar.Operations.Branches.Features;

/// <summary>
/// The branches the caller may see, by code: every branch for a Global holder of <c>operations.branches.read</c>, else
/// the branches of its Branch grants, active or not (ADR 0014, point 3).
/// </summary>
public sealed record ListBranches : IAppQuery<IReadOnlyList<BranchView>>, IAnyBranchRequest
{
    static string IAppQuery<IReadOnlyList<BranchView>>.Name => "operations.branch.list";
}

internal sealed class ListBranchesAuthorizer(IAccessControl access) : IRequestAuthorizer<ListBranches>
{
    public async ValueTask AuthorizeAsync(ListBranches request, OperationContext context, CancellationToken cancellationToken) =>
        await OperationsAccess.BranchesAsync(access, context, OperationsPermissions.BranchesRead, cancellationToken).ConfigureAwait(false);
}

internal sealed class ListBranchesHandler(DatabaseSession session, IAccessControl access, IRequestContext request)
    : IQueryHandler<ListBranches, IReadOnlyList<BranchView>>
{
    public async ValueTask<IReadOnlyList<BranchView>> Handle(ListBranches query, CancellationToken cancellationToken)
    {
        var allowed = await OperationsAccess.BranchesAsync(access, request.Current, OperationsPermissions.BranchesRead, cancellationToken)
            .ConfigureAwait(false);
        var branches = allowed.Branches.ToArray();
        var rows = await session.Db<OperationsDbContext>().Set<BranchRow>()
            .Where(x => allowed.All || branches.Contains(x.Id))
            .OrderBy(x => x.Code).ToListAsync(cancellationToken).ConfigureAwait(false);
        return [.. rows.Select(BranchViews.Of)];
    }
}
