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

// US-POS-007: the company menu is master data managed at Global (BR-POS-006). Sizes and items are deactivated, never
// deleted (BR-POS-020), and every change is audited with its values before and after (BR-POS-021, AC-US-POS-007-07).
// Lines already on orders keep the names and prices stored on them (BR-POS-017, 018).

/// <summary>
/// Changes an item's name, category and sizes from the version the caller read. Every existing size is sent, by
/// identifier, with its name, default price and state; a size without an identifier is added. At least one stays active.
/// </summary>
public sealed record UpdateMenuItem(
    Guid ItemId, Guid CategoryId, string Name, IReadOnlyList<VariantChange> Variants, long ExpectedVersion, string? IdempotencyKey = null)
    : IAppCommand<MenuItemView>, IIdempotentCommand, ICompanyRequest
{
    static string IAppCommand<MenuItemView>.Name => "operations.menu_item.update";

    string? IIdempotentCommand.IdempotencyKey => string.IsNullOrEmpty(IdempotencyKey) ? null : IdempotencyKey;

    public byte[] CanonicalRequest()
    {
        var json = CanonicalJson.Array().Text(ItemId.ToString("D")).Text(CategoryId.ToString("D")).Text(Name).BeginArray();
        foreach (var variant in Variants)
        {
            json.BeginArray().Text(variant.Id?.ToString("D") ?? string.Empty).Text(variant.Name).Number(variant.Price).Number(variant.Active ? 1 : 0).EndArray();
        }
        return json.EndArray().Number(ExpectedVersion).EndArray().ToUtf8Bytes();
    }
}

/// <summary>Stops or resumes selling an item at every branch (AC-US-POS-007-03); there is no request that deletes one (AC-US-POS-007-05).</summary>
public sealed record SetMenuItemActive(Guid ItemId, bool Active, long ExpectedVersion, string? IdempotencyKey = null)
    : IAppCommand<MenuItemView>, IIdempotentCommand, ICompanyRequest
{
    static string IAppCommand<MenuItemView>.Name => "operations.menu_item.set_active";

    string? IIdempotentCommand.IdempotencyKey => string.IsNullOrEmpty(IdempotencyKey) ? null : IdempotencyKey;

    public byte[] CanonicalRequest() =>
        CanonicalJson.Array().Text(ItemId.ToString("D")).Number(Active ? 1 : 0).Number(ExpectedVersion).EndArray().ToUtf8Bytes();
}

/// <summary>Audit detail of an item edit: each changed value before and after; unchanged ones are absent.</summary>
public sealed record MenuItemUpdatedDetail(Change<Guid>? CategoryId, Change<AuditText>? Name) : IAuditDetail;

/// <summary>Audit detail of a size edit, prices in whole VND.</summary>
public sealed record MenuVariantUpdatedDetail(Guid ItemId, Change<AuditText>? Name, Change<long>? Price, Change<bool>? Active) : IAuditDetail;

/// <summary>Audit detail of a size added to an item.</summary>
public sealed record MenuVariantAddedDetail(Guid ItemId, AuditText Name, long Price) : IAuditDetail;

/// <summary>Audit detail of a deactivation or reactivation of menu master data.</summary>
public sealed record MenuStatusDetail(Change<bool> Active) : IAuditDetail;

internal sealed class UpdateMenuItemValidator : AbstractValidator<UpdateMenuItem>
{
    public UpdateMenuItemValidator()
    {
        RuleFor(x => x.Name).Must(name => Text.Fits(name, 80));
        RuleFor(x => x.ExpectedVersion).GreaterThan(0);
        RuleFor(x => x.Variants).NotNull().Must(Valid)
            .WithMessage("one to ten sizes with distinct names and identifiers, at least one active; an unnamed size only alone");
    }

    private static bool Valid(IReadOnlyList<VariantChange> variants)
    {
        if (variants.Count is < 1 or > 10 || variants.Any(v => v is null || v.Name is null || v.Price is < 0 or > CreateMenuItem.MaxPrice))
        {
            return false;
        }
        var names = variants.Select(v => v.Name.Trim()).ToList();
        var ids = variants.Where(v => v.Id is not null).Select(v => v.Id).ToList();
        return names.Distinct(StringComparer.Ordinal).Count() == names.Count
            && names.All(n => n.Length <= 30)
            && (names.Count == 1 || names.All(n => n.Length > 0))
            && ids.Distinct().Count() == ids.Count
            && variants.Any(v => v.Active);
    }
}

internal sealed class SetMenuItemActiveValidator : AbstractValidator<SetMenuItemActive>
{
    public SetMenuItemActiveValidator() => RuleFor(x => x.ExpectedVersion).GreaterThan(0);
}

internal sealed class UpdateMenuItemAuthorizer(IAccessControl access) : IRequestAuthorizer<UpdateMenuItem>
{
    public ValueTask AuthorizeAsync(UpdateMenuItem request, OperationContext context, CancellationToken cancellationToken) =>
        OperationsAccess.RequireCompanyAsync(access, context, OperationsPermissions.MenuManage, GrantLock.Shared, cancellationToken);
}

internal sealed class SetMenuItemActiveAuthorizer(IAccessControl access) : IRequestAuthorizer<SetMenuItemActive>
{
    public ValueTask AuthorizeAsync(SetMenuItemActive request, OperationContext context, CancellationToken cancellationToken) =>
        OperationsAccess.RequireCompanyAsync(access, context, OperationsPermissions.MenuManage, GrantLock.Shared, cancellationToken);
}

internal sealed class UpdateMenuItemHandler(DatabaseSession session, AuditLog audit, IClock clock) : ICommandHandler<UpdateMenuItem, MenuItemView>
{
    public async ValueTask<MenuItemView> Handle(UpdateMenuItem command, CancellationToken cancellationToken)
    {
        await MenuRecords.LockItemAsync(session, command.ItemId, command.ExpectedVersion, cancellationToken).ConfigureAwait(false);
        var db = session.Db<OperationsDbContext>();
        if (!await db.Set<CategoryRow>().AnyAsync(x => x.Id == command.CategoryId, cancellationToken).ConfigureAwait(false))
        {
            throw new VietstarException(ErrorCode.NotFound);
        }
        var item = await db.Set<ItemRow>().SingleAsync(x => x.Id == command.ItemId, cancellationToken).ConfigureAwait(false);
        var variants = await db.Set<VariantRow>().Where(x => x.ItemId == command.ItemId).ToListAsync(cancellationToken).ConfigureAwait(false);
        var sent = command.Variants.Where(v => v.Id is not null).Select(v => v.Id!.Value).ToHashSet();
        if (!sent.SetEquals(variants.Select(v => v.Id)))
        {
            throw new VietstarException(ErrorCode.InvalidInput, "every size of the item is sent, by identifier; a size is deactivated, never removed");
        }
        var entries = new List<AuditEntry>();
        var name = command.Name.Trim();
        entries.Add(new AuditEntry("operations.menu_item.updated", "operations.menu_item", item.Id)
        {
            Detail = new MenuItemUpdatedDetail(
                item.CategoryId == command.CategoryId ? null : new(item.CategoryId, command.CategoryId),
                item.Name == name ? null : new(new(item.Name), new(name))),
        });
        (item.CategoryId, item.Name, item.Version, item.UpdatedAt) = (command.CategoryId, name, item.Version + 1, clock.UtcNow);
        var position = variants.Max(v => v.Position);
        foreach (var change in command.Variants)
        {
            var existing = change.Id is { } id ? variants.Single(v => v.Id == id) : null;
            entries.AddRange(existing is null ? [Add(db, item.Id, change, ++position)] : Change(existing, change));
        }
        await MenuRecords.SaveRenamedAsync(db, variants, SaveAsync, cancellationToken).ConfigureAwait(false);
        foreach (var entry in entries)
        {
            await audit.AppendAsync(entry, cancellationToken).ConfigureAwait(false);
        }
        return await MenuRecords.ItemAsync(session, item.Id, cancellationToken).ConfigureAwait(false);
    }

    private static AuditEntry Add(OperationsDbContext db, Guid item, VariantChange change, int position)
    {
        var row = new VariantRow
        {
            Id = UuidV7.New(),
            ItemId = item,
            Name = change.Name.Trim(),
            DefaultPrice = change.Price,
            Position = position,
            Status = MenuViews.Status(change.Active),
        };
        db.Add(row);
        return new AuditEntry("operations.menu_variant.added", "operations.menu_variant", row.Id)
        {
            Detail = new MenuVariantAddedDetail(item, new(row.Name), row.DefaultPrice),
        };
    }

    private static async Task SaveAsync(OperationsDbContext db, CancellationToken cancellationToken)
    {
        try
        {
            await db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
        }
        catch (Exception error) when (DatabaseErrors.IsUniqueViolation(error, ItemConfiguration.NameKey))
        {
            throw new VietstarException(ErrorCode.Conflict, "an item with this name exists");
        }
        catch (Exception error) when (DatabaseErrors.IsUniqueViolation(error, VariantConfiguration.NameKey))
        {
            throw new VietstarException(ErrorCode.Conflict, "two sizes of the item share a name");
        }
    }

    private static IEnumerable<AuditEntry> Change(VariantRow row, VariantChange change)
    {
        var name = change.Name.Trim();
        var active = row.Status == MenuStatus.Active;
        if (row.Name == name && row.DefaultPrice == change.Price && active == change.Active)
        {
            yield break;
        }
        var detail = new MenuVariantUpdatedDetail(
            row.ItemId,
            row.Name == name ? null : new(new(row.Name), new(name)),
            row.DefaultPrice == change.Price ? null : new(row.DefaultPrice, change.Price),
            active == change.Active ? null : new(active, change.Active));
        (row.Name, row.DefaultPrice, row.Status) = (name, change.Price, MenuViews.Status(change.Active));
        yield return new AuditEntry("operations.menu_variant.updated", "operations.menu_variant", row.Id) { Detail = detail };
    }
}

internal sealed class SetMenuItemActiveHandler(DatabaseSession session, AuditLog audit, IClock clock) : ICommandHandler<SetMenuItemActive, MenuItemView>
{
    public async ValueTask<MenuItemView> Handle(SetMenuItemActive command, CancellationToken cancellationToken)
    {
        await MenuRecords.LockItemAsync(session, command.ItemId, command.ExpectedVersion, cancellationToken).ConfigureAwait(false);
        var db = session.Db<OperationsDbContext>();
        var item = await db.Set<ItemRow>().SingleAsync(x => x.Id == command.ItemId, cancellationToken).ConfigureAwait(false);
        var active = item.Status == MenuStatus.Active;
        if (active == command.Active)
        {
            throw new VietstarException(ErrorCode.FailedPrecondition, active ? "the item is already active" : "the item is already inactive");
        }
        (item.Status, item.Version, item.UpdatedAt) = (MenuViews.Status(command.Active), item.Version + 1, clock.UtcNow);
        await db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
        await audit.AppendAsync(new AuditEntry("operations.menu_item.status_changed", "operations.menu_item", item.Id)
        {
            Detail = new MenuStatusDetail(new(active, command.Active)),
        }, cancellationToken).ConfigureAwait(false);
        return await MenuRecords.ItemAsync(session, item.Id, cancellationToken).ConfigureAwait(false);
    }
}
