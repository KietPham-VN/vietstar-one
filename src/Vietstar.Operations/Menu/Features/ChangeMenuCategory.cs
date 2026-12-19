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

/// <summary>Renames a category and sets its place in the menu, from the version the caller read (US-POS-007).</summary>
public sealed record UpdateMenuCategory(Guid CategoryId, string Name, int Position, long ExpectedVersion, string? IdempotencyKey = null)
    : IAppCommand<MenuCategoryView>, IIdempotentCommand, ICompanyRequest
{
    static string IAppCommand<MenuCategoryView>.Name => "operations.menu_category.update";

    string? IIdempotentCommand.IdempotencyKey => string.IsNullOrEmpty(IdempotencyKey) ? null : IdempotencyKey;

    public byte[] CanonicalRequest() =>
        CanonicalJson.Array().Text(CategoryId.ToString("D")).Text(Name).Number(Position).Number(ExpectedVersion).EndArray().ToUtf8Bytes();
}

/// <summary>Hides or shows a category and its items at every branch; a category is never deleted (BR-POS-020).</summary>
public sealed record SetMenuCategoryActive(Guid CategoryId, bool Active, long ExpectedVersion, string? IdempotencyKey = null)
    : IAppCommand<MenuCategoryView>, IIdempotentCommand, ICompanyRequest
{
    static string IAppCommand<MenuCategoryView>.Name => "operations.menu_category.set_active";

    string? IIdempotentCommand.IdempotencyKey => string.IsNullOrEmpty(IdempotencyKey) ? null : IdempotencyKey;

    public byte[] CanonicalRequest() =>
        CanonicalJson.Array().Text(CategoryId.ToString("D")).Number(Active ? 1 : 0).Number(ExpectedVersion).EndArray().ToUtf8Bytes();
}

/// <summary>Audit detail of a category edit: each changed value before and after.</summary>
public sealed record MenuCategoryUpdatedDetail(Change<AuditText>? Name, Change<int>? Position) : IAuditDetail;

internal sealed class UpdateMenuCategoryValidator : AbstractValidator<UpdateMenuCategory>
{
    /// <summary>The last position a category can hold, on creation as on change.</summary>
    public const int MaxPosition = 1000;

    public UpdateMenuCategoryValidator()
    {
        RuleFor(x => x.Name).Must(name => Text.Fits(name, 60));
        RuleFor(x => x.Position).InclusiveBetween(1, MaxPosition);
        RuleFor(x => x.ExpectedVersion).GreaterThan(0);
    }
}

internal sealed class SetMenuCategoryActiveValidator : AbstractValidator<SetMenuCategoryActive>
{
    public SetMenuCategoryActiveValidator() => RuleFor(x => x.ExpectedVersion).GreaterThan(0);
}

internal sealed class UpdateMenuCategoryAuthorizer(IAccessControl access) : IRequestAuthorizer<UpdateMenuCategory>
{
    public ValueTask AuthorizeAsync(UpdateMenuCategory request, OperationContext context, CancellationToken cancellationToken) =>
        OperationsAccess.RequireCompanyAsync(access, context, OperationsPermissions.MenuManage, GrantLock.Shared, cancellationToken);
}

internal sealed class SetMenuCategoryActiveAuthorizer(IAccessControl access) : IRequestAuthorizer<SetMenuCategoryActive>
{
    public ValueTask AuthorizeAsync(SetMenuCategoryActive request, OperationContext context, CancellationToken cancellationToken) =>
        OperationsAccess.RequireCompanyAsync(access, context, OperationsPermissions.MenuManage, GrantLock.Shared, cancellationToken);
}

internal sealed class UpdateMenuCategoryHandler(DatabaseSession session, AuditLog audit, IClock clock)
    : ICommandHandler<UpdateMenuCategory, MenuCategoryView>
{
    public async ValueTask<MenuCategoryView> Handle(UpdateMenuCategory command, CancellationToken cancellationToken)
    {
        await MenuRecords.LockCategoryAsync(session, command.CategoryId, command.ExpectedVersion, cancellationToken).ConfigureAwait(false);
        var db = session.Db<OperationsDbContext>();
        var row = await db.Set<CategoryRow>().SingleAsync(x => x.Id == command.CategoryId, cancellationToken).ConfigureAwait(false);
        var name = command.Name.Trim();
        var detail = new MenuCategoryUpdatedDetail(
            row.Name == name ? null : new(new(row.Name), new(name)),
            row.Position == command.Position ? null : new(row.Position, command.Position));
        (row.Name, row.Position, row.Version, row.UpdatedAt) = (name, command.Position, row.Version + 1, clock.UtcNow);
        try
        {
            await db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
        }
        catch (Exception error) when (DatabaseErrors.IsUniqueViolation(error, CategoryConfiguration.NameKey))
        {
            throw new VietstarException(ErrorCode.Conflict, "a category with this name exists");
        }
        await audit.AppendAsync(new AuditEntry("operations.menu_category.updated", "operations.menu_category", row.Id) { Detail = detail }, cancellationToken)
            .ConfigureAwait(false);
        return MenuViews.Of(row);
    }
}

internal sealed class SetMenuCategoryActiveHandler(DatabaseSession session, AuditLog audit, IClock clock)
    : ICommandHandler<SetMenuCategoryActive, MenuCategoryView>
{
    public async ValueTask<MenuCategoryView> Handle(SetMenuCategoryActive command, CancellationToken cancellationToken)
    {
        await MenuRecords.LockCategoryAsync(session, command.CategoryId, command.ExpectedVersion, cancellationToken).ConfigureAwait(false);
        var db = session.Db<OperationsDbContext>();
        var row = await db.Set<CategoryRow>().SingleAsync(x => x.Id == command.CategoryId, cancellationToken).ConfigureAwait(false);
        var active = row.Status == MenuStatus.Active;
        if (active == command.Active)
        {
            throw new VietstarException(ErrorCode.FailedPrecondition, active ? "the category is already active" : "the category is already inactive");
        }
        (row.Status, row.Version, row.UpdatedAt) = (MenuViews.Status(command.Active), row.Version + 1, clock.UtcNow);
        await db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
        await audit.AppendAsync(new AuditEntry("operations.menu_category.status_changed", "operations.menu_category", row.Id)
        {
            Detail = new MenuStatusDetail(new(active, command.Active)),
        }, cancellationToken).ConfigureAwait(false);
        return MenuViews.Of(row);
    }
}
