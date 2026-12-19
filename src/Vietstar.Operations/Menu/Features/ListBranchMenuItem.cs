using FluentValidation;
using Mediator;
using Vietstar.Application;
using Vietstar.Database;
using Vietstar.Database.Pipeline;
using Vietstar.Operations.Branches;
using Vietstar.Operations.Recipes;
using Vietstar.SharedKernel;

namespace Vietstar.Operations.Menu.Features;

/// <summary>
/// Lists an item at a branch at its default prices (US-POS-009). Refused while an active size has no recipe
/// (AC-US-POS-009-07). Listing an item that is already listed changes nothing. Returns the branch's POS menu.
/// </summary>
public sealed record ListBranchMenuItem(Guid BranchId, Guid ItemId, string? IdempotencyKey = null)
    : IAppCommand<BranchMenuView>, IIdempotentCommand, IBranchRequest
{
    static string IAppCommand<BranchMenuView>.Name => "operations.branch_menu.list_item";

    string? IIdempotentCommand.IdempotencyKey => string.IsNullOrEmpty(IdempotencyKey) ? null : IdempotencyKey;

    public byte[] CanonicalRequest() => CanonicalJson.Array().Text(BranchId.ToString("D")).Text(ItemId.ToString("D")).EndArray().ToUtf8Bytes();
}

internal sealed class ListBranchMenuItemValidator : AbstractValidator<ListBranchMenuItem>
{
    public ListBranchMenuItemValidator()
    {
        RuleFor(x => x.BranchId).NotEmpty();
        RuleFor(x => x.ItemId).NotEmpty();
    }
}

internal sealed class ListBranchMenuItemAuthorizer(IAccessControl access) : IRequestAuthorizer<ListBranchMenuItem>
{
    public ValueTask AuthorizeAsync(ListBranchMenuItem request, OperationContext context, CancellationToken cancellationToken) =>
        OperationsAccess.RequireAtBranchAsync(access, context, OperationsPermissions.BranchMenuManage, request.BranchId, GrantLock.Shared, cancellationToken);
}

internal sealed class ListBranchMenuItemHandler(DatabaseSession session, AuditLog audit, IRequestContext request, IClock clock)
    : ICommandHandler<ListBranchMenuItem, BranchMenuView>
{
    public async ValueTask<BranchMenuView> Handle(ListBranchMenuItem command, CancellationToken cancellationToken)
    {
        await BranchDirectory.RequireActiveAsync(session, command.BranchId, cancellationToken).ConfigureAwait(false);
        var variants = new List<Guid>();
        await using (var find = session.Sql(
            """
            SELECT v.id FROM operations_menu_items i
            LEFT JOIN operations_menu_variants v ON v.item_id = i.id AND v.status = 'active'
            WHERE i.id = $1 AND i.status = 'active'
            ORDER BY v.position
            """).With(command.ItemId))
        {
            await using var reader = await find.ExecuteReaderAsync(cancellationToken).ConfigureAwait(false);
            while (await reader.ReadAsync(cancellationToken).ConfigureAwait(false))
            {
                if (!reader.IsDBNull(0))
                {
                    variants.Add(reader.GetGuid(0));
                }
            }
        }
        if (variants.Count == 0)
        {
            throw new VietstarException(ErrorCode.NotFound);
        }
        var withRecipe = await RecipeBook.VariantsWithRecipeAsync(session, variants, cancellationToken).ConfigureAwait(false);
        if (variants.FirstOrDefault(v => !withRecipe.Contains(v)) is var missing && missing != Guid.Empty)
        {
            throw new VietstarException(ErrorCode.FailedPrecondition, $"recipe missing for variant {missing:D}");
        }
        await using (var insert = session.Sql(
            """
            INSERT INTO operations_branch_menu_items (branch_id, item_id, listed_at, listed_by)
            VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING
            """).With(command.BranchId).With(command.ItemId).With(clock.UtcNow).With(OperationsAccess.Staff(request.Current)))
        {
            await insert.ExecuteNonQueryAsync(cancellationToken).ConfigureAwait(false);
        }
        await audit.AppendAsync(new AuditEntry("operations.branch_menu.item_listed", "operations.menu_item", command.ItemId)
        {
            BranchId = command.BranchId,
            Detail = new BranchMenuItemListedDetail(command.ItemId),
        }, cancellationToken).ConfigureAwait(false);
        return await BranchMenus.LoadAsync(session, command.BranchId, cancellationToken).ConfigureAwait(false);
    }
}

/// <summary>Audit detail of listing an item on a branch menu (ADR 0015).</summary>
public sealed record BranchMenuItemListedDetail(Guid ItemId) : IAuditDetail;
