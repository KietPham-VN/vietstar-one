using FluentValidation;
using Mediator;
using Microsoft.EntityFrameworkCore;
using Vietstar.Application;
using Vietstar.Database;
using Vietstar.Database.Pipeline;
using Vietstar.Operations.Branches;
using Vietstar.Operations.Menu.Persistence;
using Vietstar.Operations.Persistence;
using Vietstar.SharedKernel;

namespace Vietstar.Operations.Menu.Features;

// US-POS-009 and 010, PBD-01: a branch stores only what differs from the company menu (its listing, sold-out marks and
// prices), checked with operations.branch_menu.manage at that branch. Every change is audited (BR-POS-021).

/// <summary>
/// Sets the branch's price of a variant, or removes it with <c>null</c> so that the default applies (BR-POS-011). Open
/// lines keep their stored price (BR-POS-018).
/// </summary>
public sealed record SetBranchVariantPrice(Guid BranchId, Guid VariantId, long? Price, string? IdempotencyKey = null)
    : IAppCommand<BranchMenuSettingsView>, IIdempotentCommand, IBranchRequest
{
    static string IAppCommand<BranchMenuSettingsView>.Name => "operations.branch_menu.set_price";

    string? IIdempotentCommand.IdempotencyKey => string.IsNullOrEmpty(IdempotencyKey) ? null : IdempotencyKey;

    public byte[] CanonicalRequest() =>
        CanonicalJson.Array().Text(BranchId.ToString("D")).Text(VariantId.ToString("D")).NumberOrNull(Price).EndArray().ToUtf8Bytes();
}

/// <summary>Marks a listed item temporarily sold out at the branch, or available again (AC-US-POS-009-05, BR-POS-016).</summary>
public sealed record SetBranchItemSoldOut(Guid BranchId, Guid ItemId, bool SoldOut, string? IdempotencyKey = null)
    : IAppCommand<BranchMenuSettingsView>, IIdempotentCommand, IBranchRequest
{
    static string IAppCommand<BranchMenuSettingsView>.Name => "operations.branch_menu.set_item_sold_out";

    string? IIdempotentCommand.IdempotencyKey => string.IsNullOrEmpty(IdempotencyKey) ? null : IdempotencyKey;

    public byte[] CanonicalRequest() =>
        CanonicalJson.Array().Text(BranchId.ToString("D")).Text(ItemId.ToString("D")).Number(SoldOut ? 1 : 0).EndArray().ToUtf8Bytes();
}

/// <summary>Marks a modifier temporarily sold out at the branch, or available again (BR-POS-019).</summary>
public sealed record SetBranchModifierSoldOut(Guid BranchId, Guid ModifierId, bool SoldOut, string? IdempotencyKey = null)
    : IAppCommand<BranchMenuSettingsView>, IIdempotentCommand, IBranchRequest
{
    static string IAppCommand<BranchMenuSettingsView>.Name => "operations.branch_menu.set_modifier_sold_out";

    string? IIdempotentCommand.IdempotencyKey => string.IsNullOrEmpty(IdempotencyKey) ? null : IdempotencyKey;

    public byte[] CanonicalRequest() =>
        CanonicalJson.Array().Text(BranchId.ToString("D")).Text(ModifierId.ToString("D")).Number(SoldOut ? 1 : 0).EndArray().ToUtf8Bytes();
}

/// <summary>Takes an item off the branch's POS (AC-US-POS-010-03). The branch's prices stay for a later listing.</summary>
public sealed record UnlistBranchMenuItem(Guid BranchId, Guid ItemId, string? IdempotencyKey = null)
    : IAppCommand<BranchMenuSettingsView>, IIdempotentCommand, IBranchRequest
{
    static string IAppCommand<BranchMenuSettingsView>.Name => "operations.branch_menu.unlist_item";

    string? IIdempotentCommand.IdempotencyKey => string.IsNullOrEmpty(IdempotencyKey) ? null : IdempotencyKey;

    public byte[] CanonicalRequest() => CanonicalJson.Array().Text(BranchId.ToString("D")).Text(ItemId.ToString("D")).EndArray().ToUtf8Bytes();
}

/// <summary>The branch's own menu values (PBD-01), for its menu settings screen.</summary>
public sealed record GetBranchMenuSettings(Guid BranchId) : IAppQuery<BranchMenuSettingsView>, IBranchRequest
{
    static string IAppQuery<BranchMenuSettingsView>.Name => "operations.branch_menu.settings";
}

/// <summary>Audit detail of a branch price: the branch's own price and the effective price, before and after, in whole VND.</summary>
public sealed record BranchPriceDetail(Guid VariantId, Change<long?> Price, Change<long> Effective) : IAuditDetail;

/// <summary>Audit detail of a sold-out mark.</summary>
public sealed record BranchSoldOutDetail(Change<bool> SoldOut) : IAuditDetail;

internal sealed class SetBranchVariantPriceValidator : AbstractValidator<SetBranchVariantPrice>
{
    public SetBranchVariantPriceValidator() => RuleFor(x => x.Price).InclusiveBetween(0, CreateMenuItem.MaxPrice).When(x => x.Price is not null);
}

internal sealed class SetBranchVariantPriceAuthorizer(IAccessControl access) : IRequestAuthorizer<SetBranchVariantPrice>
{
    public ValueTask AuthorizeAsync(SetBranchVariantPrice request, OperationContext context, CancellationToken cancellationToken) =>
        OperationsAccess.RequireAtBranchAsync(access, context, OperationsPermissions.BranchMenuManage, request.BranchId, GrantLock.Shared, cancellationToken);
}

internal sealed class SetBranchItemSoldOutAuthorizer(IAccessControl access) : IRequestAuthorizer<SetBranchItemSoldOut>
{
    public ValueTask AuthorizeAsync(SetBranchItemSoldOut request, OperationContext context, CancellationToken cancellationToken) =>
        OperationsAccess.RequireAtBranchAsync(access, context, OperationsPermissions.BranchMenuManage, request.BranchId, GrantLock.Shared, cancellationToken);
}

internal sealed class SetBranchModifierSoldOutAuthorizer(IAccessControl access) : IRequestAuthorizer<SetBranchModifierSoldOut>
{
    public ValueTask AuthorizeAsync(SetBranchModifierSoldOut request, OperationContext context, CancellationToken cancellationToken) =>
        OperationsAccess.RequireAtBranchAsync(access, context, OperationsPermissions.BranchMenuManage, request.BranchId, GrantLock.Shared, cancellationToken);
}

internal sealed class UnlistBranchMenuItemAuthorizer(IAccessControl access) : IRequestAuthorizer<UnlistBranchMenuItem>
{
    public ValueTask AuthorizeAsync(UnlistBranchMenuItem request, OperationContext context, CancellationToken cancellationToken) =>
        OperationsAccess.RequireAtBranchAsync(access, context, OperationsPermissions.BranchMenuManage, request.BranchId, GrantLock.Shared, cancellationToken);
}

internal sealed class GetBranchMenuSettingsAuthorizer(IAccessControl access) : IRequestAuthorizer<GetBranchMenuSettings>
{
    public ValueTask AuthorizeAsync(GetBranchMenuSettings request, OperationContext context, CancellationToken cancellationToken) =>
        OperationsAccess.RequireAtBranchAsync(access, context, OperationsPermissions.MenuRead, request.BranchId, GrantLock.None, cancellationToken);
}

internal sealed class SetBranchVariantPriceHandler(DatabaseSession session, AuditLog audit, IRequestContext request, IClock clock)
    : ICommandHandler<SetBranchVariantPrice, BranchMenuSettingsView>
{
    public async ValueTask<BranchMenuSettingsView> Handle(SetBranchVariantPrice command, CancellationToken cancellationToken)
    {
        await BranchDirectory.RequireActiveAsync(session, command.BranchId, cancellationToken).ConfigureAwait(false);
        // The variant row is locked so that two changes of its price at the branch are audited in order.
        long defaultPrice;
        long? before;
        await using (var read = session.Sql(
            """
            SELECT v.default_price, p.price
            FROM operations_menu_variants v
            LEFT JOIN operations_branch_variant_prices p ON p.branch_id = $1 AND p.variant_id = v.id
            WHERE v.id = $2 FOR UPDATE OF v
            """).With(command.BranchId).With(command.VariantId))
        {
            await using var reader = await read.ExecuteReaderAsync(cancellationToken).ConfigureAwait(false);
            if (!await reader.ReadAsync(cancellationToken).ConfigureAwait(false))
            {
                throw new VietstarException(ErrorCode.NotFound);
            }
            (defaultPrice, before) = (reader.GetInt64(0), reader.IsDBNull(1) ? null : reader.GetInt64(1));
        }
        if (before != command.Price)
        {
            if (command.Price is { } price)
            {
                await using var upsert = session.Sql(
                    """
                    INSERT INTO operations_branch_variant_prices (branch_id, variant_id, price, updated_at, updated_by) VALUES ($1, $2, $3, $4, $5)
                    ON CONFLICT (branch_id, variant_id) DO UPDATE SET price = excluded.price, updated_at = excluded.updated_at, updated_by = excluded.updated_by
                    """).With(command.BranchId).With(command.VariantId).With(price).With(clock.UtcNow).With(OperationsAccess.Staff(request.Current));
                await upsert.ExecuteNonQueryAsync(cancellationToken).ConfigureAwait(false);
            }
            else
            {
                await session.Db<OperationsDbContext>().Set<BranchVariantPriceRow>()
                    .Where(x => x.BranchId == command.BranchId && x.VariantId == command.VariantId)
                    .ExecuteDeleteAsync(cancellationToken).ConfigureAwait(false);
            }
            await audit.AppendAsync(new AuditEntry("operations.branch_menu.price_set", "operations.menu_variant", command.VariantId)
            {
                BranchId = command.BranchId,
                Detail = new BranchPriceDetail(command.VariantId, new(before, command.Price), new(before ?? defaultPrice, command.Price ?? defaultPrice)),
            }, cancellationToken).ConfigureAwait(false);
        }
        return await BranchMenuSettings.LoadAsync(session, command.BranchId, cancellationToken).ConfigureAwait(false);
    }
}

internal sealed class SetBranchItemSoldOutHandler(DatabaseSession session, AuditLog audit)
    : ICommandHandler<SetBranchItemSoldOut, BranchMenuSettingsView>
{
    public async ValueTask<BranchMenuSettingsView> Handle(SetBranchItemSoldOut command, CancellationToken cancellationToken)
    {
        await BranchDirectory.RequireActiveAsync(session, command.BranchId, cancellationToken).ConfigureAwait(false);
        bool before;
        await using (var read = session.Sql("SELECT sold_out FROM operations_branch_menu_items WHERE branch_id = $1 AND item_id = $2 FOR UPDATE")
            .With(command.BranchId).With(command.ItemId))
        {
            before = await read.ExecuteScalarAsync(cancellationToken).ConfigureAwait(false) as bool?
                ?? throw new VietstarException(ErrorCode.FailedPrecondition, "the item is not listed at this branch");
        }
        if (before != command.SoldOut)
        {
            await session.Db<OperationsDbContext>().Set<BranchItemRow>()
                .Where(x => x.BranchId == command.BranchId && x.ItemId == command.ItemId)
                .ExecuteUpdateAsync(x => x.SetProperty(r => r.SoldOut, command.SoldOut), cancellationToken).ConfigureAwait(false);
            await audit.AppendAsync(new AuditEntry("operations.branch_menu.item_sold_out_set", "operations.menu_item", command.ItemId)
            {
                BranchId = command.BranchId,
                Detail = new BranchSoldOutDetail(new(before, command.SoldOut)),
            }, cancellationToken).ConfigureAwait(false);
        }
        return await BranchMenuSettings.LoadAsync(session, command.BranchId, cancellationToken).ConfigureAwait(false);
    }
}

internal sealed class SetBranchModifierSoldOutHandler(DatabaseSession session, AuditLog audit, IRequestContext request, IClock clock)
    : ICommandHandler<SetBranchModifierSoldOut, BranchMenuSettingsView>
{
    public async ValueTask<BranchMenuSettingsView> Handle(SetBranchModifierSoldOut command, CancellationToken cancellationToken)
    {
        await BranchDirectory.RequireActiveAsync(session, command.BranchId, cancellationToken).ConfigureAwait(false);
        await using (var find = session.Sql("SELECT 1 FROM operations_modifiers WHERE id = $1 FOR UPDATE").With(command.ModifierId))
        {
            if (await find.ExecuteScalarAsync(cancellationToken).ConfigureAwait(false) is null)
            {
                throw new VietstarException(ErrorCode.NotFound);
            }
        }
        int changed;
        if (command.SoldOut)
        {
            await using var insert = session.Sql(
                """
                INSERT INTO operations_branch_sold_out_modifiers (branch_id, modifier_id, marked_at, marked_by) VALUES ($1, $2, $3, $4)
                ON CONFLICT DO NOTHING
                """).With(command.BranchId).With(command.ModifierId).With(clock.UtcNow).With(OperationsAccess.Staff(request.Current));
            changed = await insert.ExecuteNonQueryAsync(cancellationToken).ConfigureAwait(false);
        }
        else
        {
            changed = await session.Db<OperationsDbContext>().Set<BranchModifierRow>()
                .Where(x => x.BranchId == command.BranchId && x.ModifierId == command.ModifierId)
                .ExecuteDeleteAsync(cancellationToken).ConfigureAwait(false);
        }
        if (changed > 0)
        {
            await audit.AppendAsync(new AuditEntry("operations.branch_menu.modifier_sold_out_set", "operations.modifier", command.ModifierId)
            {
                BranchId = command.BranchId,
                Detail = new BranchSoldOutDetail(new(!command.SoldOut, command.SoldOut)),
            }, cancellationToken).ConfigureAwait(false);
        }
        return await BranchMenuSettings.LoadAsync(session, command.BranchId, cancellationToken).ConfigureAwait(false);
    }
}

internal sealed class UnlistBranchMenuItemHandler(DatabaseSession session, AuditLog audit)
    : ICommandHandler<UnlistBranchMenuItem, BranchMenuSettingsView>
{
    public async ValueTask<BranchMenuSettingsView> Handle(UnlistBranchMenuItem command, CancellationToken cancellationToken)
    {
        await BranchDirectory.RequireActiveAsync(session, command.BranchId, cancellationToken).ConfigureAwait(false);
        var removed = await session.Db<OperationsDbContext>().Set<BranchItemRow>()
            .Where(x => x.BranchId == command.BranchId && x.ItemId == command.ItemId)
            .ExecuteDeleteAsync(cancellationToken).ConfigureAwait(false);
        if (removed == 0)
        {
            throw new VietstarException(ErrorCode.FailedPrecondition, "the item is not listed at this branch");
        }
        await audit.AppendAsync(new AuditEntry("operations.branch_menu.item_unlisted", "operations.menu_item", command.ItemId)
        {
            BranchId = command.BranchId,
            Detail = new BranchMenuItemListedDetail(command.ItemId),
        }, cancellationToken).ConfigureAwait(false);
        return await BranchMenuSettings.LoadAsync(session, command.BranchId, cancellationToken).ConfigureAwait(false);
    }
}

internal sealed class GetBranchMenuSettingsHandler(DatabaseSession session) : IQueryHandler<GetBranchMenuSettings, BranchMenuSettingsView>
{
    public async ValueTask<BranchMenuSettingsView> Handle(GetBranchMenuSettings query, CancellationToken cancellationToken)
    {
        await BranchDirectory.RequireExistingAsync(session, query.BranchId, cancellationToken).ConfigureAwait(false);
        return await BranchMenuSettings.LoadAsync(session, query.BranchId, cancellationToken).ConfigureAwait(false);
    }
}

internal static class BranchMenuSettings
{
    public static async Task<BranchMenuSettingsView> LoadAsync(DatabaseSession session, Guid branch, CancellationToken cancellationToken)
    {
        var db = session.Db<OperationsDbContext>();
        var items = await db.Set<BranchItemRow>().AsNoTracking().Where(x => x.BranchId == branch).OrderBy(x => x.ItemId)
            .Select(x => new BranchListing(x.ItemId, x.SoldOut)).ToListAsync(cancellationToken).ConfigureAwait(false);
        var prices = await db.Set<BranchVariantPriceRow>().AsNoTracking().Where(x => x.BranchId == branch).OrderBy(x => x.VariantId)
            .Select(x => new BranchPrice(x.VariantId, x.Price)).ToListAsync(cancellationToken).ConfigureAwait(false);
        var soldOut = await db.Set<BranchModifierRow>().AsNoTracking().Where(x => x.BranchId == branch).OrderBy(x => x.ModifierId)
            .Select(x => x.ModifierId).ToListAsync(cancellationToken).ConfigureAwait(false);
        return new BranchMenuSettingsView(branch, items, prices, soldOut);
    }
}
