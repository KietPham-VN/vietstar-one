using FluentValidation;
using Mediator;
using Microsoft.EntityFrameworkCore;
using Vietstar.Application;
using Vietstar.Database;
using Vietstar.Database.Pipeline;
using Vietstar.Operations.Menu.Persistence;
using Vietstar.Operations.Persistence;
using Vietstar.SharedKernel;

namespace Vietstar.Operations.Menu.Features;

/// <summary>
/// Sets the modifier groups an item offers, in order (AC-US-POS-008-01). Lines already on orders keep the modifiers
/// stored on them.
/// </summary>
public sealed record SetItemModifierGroups(Guid ItemId, IReadOnlyList<Guid> GroupIds, long ExpectedVersion, string? IdempotencyKey = null)
    : IAppCommand<MenuItemView>, IIdempotentCommand, ICompanyRequest
{
    public const int MaxGroups = 10;

    static string IAppCommand<MenuItemView>.Name => "operations.menu_item.set_modifier_groups";

    string? IIdempotentCommand.IdempotencyKey => string.IsNullOrEmpty(IdempotencyKey) ? null : IdempotencyKey;

    public byte[] CanonicalRequest() =>
        CanonicalJson.Array().Text(ItemId.ToString("D")).Texts(GroupIds.Select(g => g.ToString("D"))).Number(ExpectedVersion).EndArray().ToUtf8Bytes();
}

/// <summary>Audit detail of the groups an item offers: how many before and after.</summary>
public sealed record ItemModifierGroupsDetail(Change<int> Groups) : IAuditDetail;

internal sealed class SetItemModifierGroupsValidator : AbstractValidator<SetItemModifierGroups>
{
    public SetItemModifierGroupsValidator()
    {
        RuleFor(x => x.ExpectedVersion).GreaterThan(0);
        RuleFor(x => x.GroupIds).NotNull().Must(ids => ids.Count <= SetItemModifierGroups.MaxGroups && ids.Distinct().Count() == ids.Count)
            .WithMessage("at most ten distinct groups");
    }
}

internal sealed class SetItemModifierGroupsAuthorizer(IAccessControl access) : IRequestAuthorizer<SetItemModifierGroups>
{
    public ValueTask AuthorizeAsync(SetItemModifierGroups request, OperationContext context, CancellationToken cancellationToken) =>
        OperationsAccess.RequireCompanyAsync(access, context, OperationsPermissions.MenuManage, GrantLock.Shared, cancellationToken);
}

internal sealed class SetItemModifierGroupsHandler(DatabaseSession session, AuditLog audit, IClock clock)
    : ICommandHandler<SetItemModifierGroups, MenuItemView>
{
    public async ValueTask<MenuItemView> Handle(SetItemModifierGroups command, CancellationToken cancellationToken)
    {
        await MenuRecords.LockItemAsync(session, command.ItemId, command.ExpectedVersion, cancellationToken).ConfigureAwait(false);
        var db = session.Db<OperationsDbContext>();
        var groups = command.GroupIds.ToList();
        if (await db.Set<ModifierGroupRow>().CountAsync(g => groups.Contains(g.Id), cancellationToken).ConfigureAwait(false) != groups.Count)
        {
            throw new VietstarException(ErrorCode.NotFound);
        }
        var current = await db.Set<ItemModifierGroupRow>().Where(x => x.ItemId == command.ItemId).ToListAsync(cancellationToken).ConfigureAwait(false);
        // A kept attachment is updated in place: removing and adding the same key in one save would conflict.
        db.RemoveRange(current.Where(x => !groups.Contains(x.GroupId)));
        for (var i = 0; i < groups.Count; i++)
        {
            if (current.Find(x => x.GroupId == groups[i]) is { } kept)
            {
                kept.Position = i + 1;
            }
            else
            {
                db.Add(new ItemModifierGroupRow { ItemId = command.ItemId, GroupId = groups[i], Position = i + 1 });
            }
        }
        var item = await db.Set<ItemRow>().SingleAsync(x => x.Id == command.ItemId, cancellationToken).ConfigureAwait(false);
        (item.Version, item.UpdatedAt) = (item.Version + 1, clock.UtcNow);
        await db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
        await audit.AppendAsync(new AuditEntry("operations.menu_item.modifier_groups_set", "operations.menu_item", item.Id)
        {
            Detail = new ItemModifierGroupsDetail(new(current.Count, groups.Count)),
        }, cancellationToken).ConfigureAwait(false);
        return await MenuRecords.ItemAsync(session, item.Id, cancellationToken).ConfigureAwait(false);
    }
}
