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

/// <summary>Creates a menu category, placed last (US-POS-007).</summary>
public sealed record CreateMenuCategory(string Name, string? IdempotencyKey = null)
    : IAppCommand<MenuCategoryView>, IIdempotentCommand, ICompanyRequest
{
    static string IAppCommand<MenuCategoryView>.Name => "operations.menu_category.create";

    string? IIdempotentCommand.IdempotencyKey => string.IsNullOrEmpty(IdempotencyKey) ? null : IdempotencyKey;

    public byte[] CanonicalRequest() => CanonicalJson.Array().Text(Name).EndArray().ToUtf8Bytes();
}

internal sealed class CreateMenuCategoryValidator : AbstractValidator<CreateMenuCategory>
{
    public CreateMenuCategoryValidator() => RuleFor(x => x.Name).Must(name => Text.Fits(name, 60));
}

internal sealed class CreateMenuCategoryAuthorizer(IAccessControl access) : IRequestAuthorizer<CreateMenuCategory>
{
    public ValueTask AuthorizeAsync(CreateMenuCategory request, OperationContext context, CancellationToken cancellationToken) =>
        OperationsAccess.RequireCompanyAsync(access, context, OperationsPermissions.MenuManage, GrantLock.Shared, cancellationToken);
}

internal sealed class CreateMenuCategoryHandler(DatabaseSession session, AuditLog audit, IClock clock)
    : ICommandHandler<CreateMenuCategory, MenuCategoryView>
{
    public async ValueTask<MenuCategoryView> Handle(CreateMenuCategory command, CancellationToken cancellationToken)
    {
        var db = session.Db<OperationsDbContext>();
        var last = await db.Set<CategoryRow>().MaxAsync(x => (int?)x.Position, cancellationToken).ConfigureAwait(false);
        // A new category goes last; past the last position it could not be changed afterwards (UpdateMenuCategory).
        if (last >= UpdateMenuCategoryValidator.MaxPosition)
        {
            throw new VietstarException(ErrorCode.FailedPrecondition, "the last category position is taken; move a category first");
        }
        var row = new CategoryRow
        {
            Id = UuidV7.New(),
            Name = command.Name.Trim(),
            Position = (last ?? 0) + 1,
            Version = 1,
            CreatedAt = clock.UtcNow,
            UpdatedAt = clock.UtcNow,
        };
        db.Add(row);
        try
        {
            await db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
        }
        catch (Exception error) when (DatabaseErrors.IsUniqueViolation(error, CategoryConfiguration.NameKey))
        {
            throw new VietstarException(ErrorCode.Conflict, "a category with this name exists");
        }
        await audit.AppendAsync(new AuditEntry("operations.menu_category.created", "operations.menu_category", row.Id)
        {
            Detail = new MenuCategoryCreatedDetail(new(row.Name)),
        }, cancellationToken).ConfigureAwait(false);
        return MenuViews.Of(row);
    }
}

/// <summary>Audit detail of a new menu category (ADR 0015).</summary>
public sealed record MenuCategoryCreatedDetail(AuditText Name) : IAuditDetail;
