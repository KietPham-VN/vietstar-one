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

// US-POS-008, BR-POS-019: modifier groups are company master data. A group says how many of its modifiers a line may
// carry; a modifier has a price of at least 0. Modifiers and groups are deactivated, never deleted (BR-POS-020).

/// <summary>Creates a modifier group with its modifiers, in order.</summary>
public sealed record CreateModifierGroup(string Name, int MinSelected, int MaxSelected, IReadOnlyList<ModifierInput> Modifiers, string? IdempotencyKey = null)
    : IAppCommand<ModifierGroupView>, IIdempotentCommand, ICompanyRequest
{
    static string IAppCommand<ModifierGroupView>.Name => "operations.modifier_group.create";

    string? IIdempotentCommand.IdempotencyKey => string.IsNullOrEmpty(IdempotencyKey) ? null : IdempotencyKey;

    public byte[] CanonicalRequest()
    {
        var json = CanonicalJson.Array().Text(Name).Number(MinSelected).Number(MaxSelected).BeginArray();
        foreach (var modifier in Modifiers)
        {
            json.BeginArray().Text(modifier.Name).Number(modifier.Price).EndArray();
        }
        return json.EndArray().EndArray().ToUtf8Bytes();
    }
}

/// <summary>
/// Changes a group's name, limits and modifiers from the version the caller read. Every existing modifier is sent, by
/// identifier; a modifier without one is added.
/// </summary>
public sealed record UpdateModifierGroup(
    Guid GroupId, string Name, int MinSelected, int MaxSelected, IReadOnlyList<ModifierChange> Modifiers, long ExpectedVersion, string? IdempotencyKey = null)
    : IAppCommand<ModifierGroupView>, IIdempotentCommand, ICompanyRequest
{
    static string IAppCommand<ModifierGroupView>.Name => "operations.modifier_group.update";

    string? IIdempotentCommand.IdempotencyKey => string.IsNullOrEmpty(IdempotencyKey) ? null : IdempotencyKey;

    public byte[] CanonicalRequest()
    {
        var json = CanonicalJson.Array().Text(GroupId.ToString("D")).Text(Name).Number(MinSelected).Number(MaxSelected).BeginArray();
        foreach (var modifier in Modifiers)
        {
            json.BeginArray().Text(modifier.Id?.ToString("D") ?? string.Empty).Text(modifier.Name).Number(modifier.Price).Number(modifier.Active ? 1 : 0).EndArray();
        }
        return json.EndArray().Number(ExpectedVersion).EndArray().ToUtf8Bytes();
    }
}

/// <summary>Stops or resumes offering a whole group.</summary>
public sealed record SetModifierGroupActive(Guid GroupId, bool Active, long ExpectedVersion, string? IdempotencyKey = null)
    : IAppCommand<ModifierGroupView>, IIdempotentCommand, ICompanyRequest
{
    static string IAppCommand<ModifierGroupView>.Name => "operations.modifier_group.set_active";

    string? IIdempotentCommand.IdempotencyKey => string.IsNullOrEmpty(IdempotencyKey) ? null : IdempotencyKey;

    public byte[] CanonicalRequest() =>
        CanonicalJson.Array().Text(GroupId.ToString("D")).Number(Active ? 1 : 0).Number(ExpectedVersion).EndArray().ToUtf8Bytes();
}

/// <summary>Audit detail of a new group.</summary>
public sealed record ModifierGroupCreatedDetail(AuditText Name, int MinSelected, int MaxSelected, int Modifiers) : IAuditDetail;

/// <summary>Audit detail of a group edit: each changed value before and after.</summary>
public sealed record ModifierGroupUpdatedDetail(Change<AuditText>? Name, Change<int>? MinSelected, Change<int>? MaxSelected) : IAuditDetail;

/// <summary>Audit detail of a modifier edit, prices in whole VND (BR-POS-021).</summary>
public sealed record ModifierUpdatedDetail(Guid GroupId, Change<AuditText>? Name, Change<long>? Price, Change<bool>? Active) : IAuditDetail;

/// <summary>Audit detail of a modifier added to a group.</summary>
public sealed record ModifierAddedDetail(Guid GroupId, AuditText Name, long Price) : IAuditDetail;

/// <summary>The rules shared by the creation and the edit of a group.</summary>
internal static class ModifierGroupRules
{
    public const int MaxModifiers = 30;

    /// <summary>0 ≤ minimum ≤ maximum, 1 ≤ maximum ≤ 10, and the minimum reachable with the active modifiers.</summary>
    public static bool Limits(int min, int max, int active) => min >= 0 && max is >= 1 and <= 10 && min <= max && min <= active;

    public static bool Modifiers(IReadOnlyList<(string? Name, long Price)> modifiers)
    {
        if (modifiers.Count is < 1 or > MaxModifiers || modifiers.Any(m => !Text.Fits(m.Name, 60) || m.Price is < 0 or > CreateMenuItem.MaxPrice))
        {
            return false;
        }
        return modifiers.Select(m => m.Name!.Trim()).Distinct(StringComparer.Ordinal).Count() == modifiers.Count;
    }
}

internal sealed class CreateModifierGroupValidator : AbstractValidator<CreateModifierGroup>
{
    public CreateModifierGroupValidator()
    {
        RuleFor(x => x.Name).Must(name => Text.Fits(name, 60));
        RuleFor(x => x.Modifiers).NotNull().Must(m => m.All(x => x is not null) && ModifierGroupRules.Modifiers([.. m.Select(x => (x.Name, x.Price))]))
            .WithMessage("one to thirty modifiers with distinct names and prices of at least 0");
        RuleFor(x => x).Must(x => x.Modifiers is null || ModifierGroupRules.Limits(x.MinSelected, x.MaxSelected, x.Modifiers.Count))
            .WithName("limits").WithMessage("0 ≤ minimum ≤ maximum ≤ 10, a maximum of at least 1 and a minimum the modifiers can reach");
    }
}

internal sealed class UpdateModifierGroupValidator : AbstractValidator<UpdateModifierGroup>
{
    public UpdateModifierGroupValidator()
    {
        RuleFor(x => x.Name).Must(name => Text.Fits(name, 60));
        RuleFor(x => x.ExpectedVersion).GreaterThan(0);
        RuleFor(x => x.Modifiers).NotNull().Must(Valid).WithMessage("one to thirty modifiers with distinct names and identifiers and prices of at least 0");
        RuleFor(x => x).Must(x => x.Modifiers is null || ModifierGroupRules.Limits(x.MinSelected, x.MaxSelected, x.Modifiers.Count(m => m?.Active == true)))
            .WithName("limits").WithMessage("0 ≤ minimum ≤ maximum ≤ 10, a maximum of at least 1 and a minimum the active modifiers can reach");
    }

    private static bool Valid(IReadOnlyList<ModifierChange> modifiers)
    {
        if (modifiers.Any(m => m is null) || !ModifierGroupRules.Modifiers([.. modifiers.Select(x => (x.Name, x.Price))]))
        {
            return false;
        }
        var ids = modifiers.Where(m => m.Id is not null).Select(m => m.Id).ToList();
        return ids.Distinct().Count() == ids.Count;
    }
}

internal sealed class SetModifierGroupActiveValidator : AbstractValidator<SetModifierGroupActive>
{
    public SetModifierGroupActiveValidator() => RuleFor(x => x.ExpectedVersion).GreaterThan(0);
}

internal sealed class CreateModifierGroupAuthorizer(IAccessControl access) : IRequestAuthorizer<CreateModifierGroup>
{
    public ValueTask AuthorizeAsync(CreateModifierGroup request, OperationContext context, CancellationToken cancellationToken) =>
        OperationsAccess.RequireCompanyAsync(access, context, OperationsPermissions.MenuManage, GrantLock.Shared, cancellationToken);
}

internal sealed class UpdateModifierGroupAuthorizer(IAccessControl access) : IRequestAuthorizer<UpdateModifierGroup>
{
    public ValueTask AuthorizeAsync(UpdateModifierGroup request, OperationContext context, CancellationToken cancellationToken) =>
        OperationsAccess.RequireCompanyAsync(access, context, OperationsPermissions.MenuManage, GrantLock.Shared, cancellationToken);
}

internal sealed class SetModifierGroupActiveAuthorizer(IAccessControl access) : IRequestAuthorizer<SetModifierGroupActive>
{
    public ValueTask AuthorizeAsync(SetModifierGroupActive request, OperationContext context, CancellationToken cancellationToken) =>
        OperationsAccess.RequireCompanyAsync(access, context, OperationsPermissions.MenuManage, GrantLock.Shared, cancellationToken);
}

internal sealed class CreateModifierGroupHandler(DatabaseSession session, AuditLog audit, IClock clock)
    : ICommandHandler<CreateModifierGroup, ModifierGroupView>
{
    public async ValueTask<ModifierGroupView> Handle(CreateModifierGroup command, CancellationToken cancellationToken)
    {
        var db = session.Db<OperationsDbContext>();
        var now = clock.UtcNow;
        var group = new ModifierGroupRow
        {
            Id = UuidV7.New(),
            Name = command.Name.Trim(),
            MinSelected = command.MinSelected,
            MaxSelected = command.MaxSelected,
            Version = 1,
            CreatedAt = now,
            UpdatedAt = now,
        };
        db.Add(group);
        db.AddRange(command.Modifiers.Select((m, i) => new ModifierRow
        {
            Id = UuidV7.New(),
            GroupId = group.Id,
            Name = m.Name.Trim(),
            Price = m.Price,
            Position = i + 1,
        }));
        await ModifierGroupSaving.SaveAsync(db, cancellationToken).ConfigureAwait(false);
        await audit.AppendAsync(new AuditEntry("operations.modifier_group.created", "operations.modifier_group", group.Id)
        {
            Detail = new ModifierGroupCreatedDetail(new(group.Name), group.MinSelected, group.MaxSelected, command.Modifiers.Count),
        }, cancellationToken).ConfigureAwait(false);
        return await MenuRecords.GroupAsync(session, group.Id, cancellationToken).ConfigureAwait(false);
    }
}

internal sealed class UpdateModifierGroupHandler(DatabaseSession session, AuditLog audit, IClock clock)
    : ICommandHandler<UpdateModifierGroup, ModifierGroupView>
{
    public async ValueTask<ModifierGroupView> Handle(UpdateModifierGroup command, CancellationToken cancellationToken)
    {
        await MenuRecords.LockGroupAsync(session, command.GroupId, command.ExpectedVersion, cancellationToken).ConfigureAwait(false);
        var db = session.Db<OperationsDbContext>();
        var group = await db.Set<ModifierGroupRow>().SingleAsync(x => x.Id == command.GroupId, cancellationToken).ConfigureAwait(false);
        var modifiers = await db.Set<ModifierRow>().Where(x => x.GroupId == command.GroupId).ToListAsync(cancellationToken).ConfigureAwait(false);
        var sent = command.Modifiers.Where(m => m.Id is not null).Select(m => m.Id!.Value).ToHashSet();
        if (!sent.SetEquals(modifiers.Select(m => m.Id)))
        {
            throw new VietstarException(ErrorCode.InvalidInput, "every modifier of the group is sent, by identifier; a modifier is deactivated, never removed");
        }
        var name = command.Name.Trim();
        var entries = new List<AuditEntry>
        {
            new("operations.modifier_group.updated", "operations.modifier_group", group.Id)
            {
                Detail = new ModifierGroupUpdatedDetail(
                    group.Name == name ? null : new(new(group.Name), new(name)),
                    group.MinSelected == command.MinSelected ? null : new(group.MinSelected, command.MinSelected),
                    group.MaxSelected == command.MaxSelected ? null : new(group.MaxSelected, command.MaxSelected)),
            },
        };
        (group.Name, group.MinSelected, group.MaxSelected, group.Version, group.UpdatedAt) =
            (name, command.MinSelected, command.MaxSelected, group.Version + 1, clock.UtcNow);
        var position = modifiers.Max(m => m.Position);
        foreach (var change in command.Modifiers)
        {
            var existing = change.Id is { } id ? modifiers.Single(m => m.Id == id) : null;
            entries.AddRange(existing is null ? [Add(db, group.Id, change, ++position)] : Change(existing, change));
        }
        await MenuRecords.SaveRenamedAsync(db, modifiers, ModifierGroupSaving.SaveAsync, cancellationToken).ConfigureAwait(false);
        foreach (var entry in entries)
        {
            await audit.AppendAsync(entry, cancellationToken).ConfigureAwait(false);
        }
        return await MenuRecords.GroupAsync(session, group.Id, cancellationToken).ConfigureAwait(false);
    }

    private static AuditEntry Add(OperationsDbContext db, Guid group, ModifierChange change, int position)
    {
        var row = new ModifierRow
        {
            Id = UuidV7.New(),
            GroupId = group,
            Name = change.Name.Trim(),
            Price = change.Price,
            Position = position,
            Status = MenuViews.Status(change.Active),
        };
        db.Add(row);
        return new AuditEntry("operations.modifier.added", "operations.modifier", row.Id) { Detail = new ModifierAddedDetail(group, new(row.Name), row.Price) };
    }

    private static IEnumerable<AuditEntry> Change(ModifierRow row, ModifierChange change)
    {
        var name = change.Name.Trim();
        var active = row.Status == MenuStatus.Active;
        if (row.Name == name && row.Price == change.Price && active == change.Active)
        {
            yield break;
        }
        var detail = new ModifierUpdatedDetail(
            row.GroupId,
            row.Name == name ? null : new(new(row.Name), new(name)),
            row.Price == change.Price ? null : new(row.Price, change.Price),
            active == change.Active ? null : new(active, change.Active));
        (row.Name, row.Price, row.Status) = (name, change.Price, MenuViews.Status(change.Active));
        yield return new AuditEntry("operations.modifier.updated", "operations.modifier", row.Id) { Detail = detail };
    }
}

internal sealed class SetModifierGroupActiveHandler(DatabaseSession session, AuditLog audit, IClock clock)
    : ICommandHandler<SetModifierGroupActive, ModifierGroupView>
{
    public async ValueTask<ModifierGroupView> Handle(SetModifierGroupActive command, CancellationToken cancellationToken)
    {
        await MenuRecords.LockGroupAsync(session, command.GroupId, command.ExpectedVersion, cancellationToken).ConfigureAwait(false);
        var db = session.Db<OperationsDbContext>();
        var group = await db.Set<ModifierGroupRow>().SingleAsync(x => x.Id == command.GroupId, cancellationToken).ConfigureAwait(false);
        var active = group.Status == MenuStatus.Active;
        if (active == command.Active)
        {
            throw new VietstarException(ErrorCode.FailedPrecondition, active ? "the group is already active" : "the group is already inactive");
        }
        (group.Status, group.Version, group.UpdatedAt) = (MenuViews.Status(command.Active), group.Version + 1, clock.UtcNow);
        await db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
        await audit.AppendAsync(new AuditEntry("operations.modifier_group.status_changed", "operations.modifier_group", group.Id)
        {
            Detail = new MenuStatusDetail(new(active, command.Active)),
        }, cancellationToken).ConfigureAwait(false);
        return await MenuRecords.GroupAsync(session, group.Id, cancellationToken).ConfigureAwait(false);
    }
}

internal static class ModifierGroupSaving
{
    public static async Task SaveAsync(OperationsDbContext db, CancellationToken cancellationToken)
    {
        try
        {
            await db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
        }
        catch (Exception error) when (DatabaseErrors.IsUniqueViolation(error, ModifierGroupConfiguration.NameKey))
        {
            throw new VietstarException(ErrorCode.Conflict, "a modifier group with this name exists");
        }
        catch (Exception error) when (DatabaseErrors.IsUniqueViolation(error, ModifierConfiguration.NameKey))
        {
            throw new VietstarException(ErrorCode.Conflict, "two modifiers of the group share a name");
        }
    }
}
