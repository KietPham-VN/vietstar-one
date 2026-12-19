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
/// Creates a menu item with its sizes and default prices (US-POS-007, BR-POS-014). An item without sizes is sent with
/// one size named "", its default variant.
/// </summary>
public sealed record CreateMenuItem(Guid CategoryId, string Name, IReadOnlyList<VariantInput> Variants, string? IdempotencyKey = null)
    : IAppCommand<MenuItemView>, IIdempotentCommand, ICompanyRequest
{
    public const long MaxPrice = 100_000_000;

    static string IAppCommand<MenuItemView>.Name => "operations.menu_item.create";

    string? IIdempotentCommand.IdempotencyKey => string.IsNullOrEmpty(IdempotencyKey) ? null : IdempotencyKey;

    public byte[] CanonicalRequest()
    {
        var json = CanonicalJson.Array().Text(CategoryId.ToString("D")).Text(Name).BeginArray();
        foreach (var variant in Variants)
        {
            json.BeginArray().Text(variant.Name).Number(variant.Price).EndArray();
        }
        return json.EndArray().EndArray().ToUtf8Bytes();
    }
}

internal sealed class CreateMenuItemValidator : AbstractValidator<CreateMenuItem>
{
    public CreateMenuItemValidator()
    {
        RuleFor(x => x.Name).Must(name => Text.Fits(name, 80));
        RuleFor(x => x.Variants).NotNull().Must(Valid).WithMessage("one to ten sizes with distinct names; an unnamed size only alone");
    }

    private static bool Valid(IReadOnlyList<VariantInput> variants)
    {
        if (variants.Count is < 1 or > 10 || variants.Any(v => v is null || v.Name is null || v.Price is < 0 or > CreateMenuItem.MaxPrice))
        {
            return false;
        }
        var names = variants.Select(v => v.Name.Trim()).ToList();
        return names.Distinct(StringComparer.Ordinal).Count() == names.Count
            && names.All(n => n.Length <= 30)
            && (names.Count == 1 || names.All(n => n.Length > 0));
    }
}

internal sealed class CreateMenuItemAuthorizer(IAccessControl access) : IRequestAuthorizer<CreateMenuItem>
{
    public ValueTask AuthorizeAsync(CreateMenuItem request, OperationContext context, CancellationToken cancellationToken) =>
        OperationsAccess.RequireCompanyAsync(access, context, OperationsPermissions.MenuManage, GrantLock.Shared, cancellationToken);
}

internal sealed class CreateMenuItemHandler(DatabaseSession session, AuditLog audit, IClock clock) : ICommandHandler<CreateMenuItem, MenuItemView>
{
    public async ValueTask<MenuItemView> Handle(CreateMenuItem command, CancellationToken cancellationToken)
    {
        var db = session.Db<OperationsDbContext>();
        if (!await db.Set<CategoryRow>().AnyAsync(x => x.Id == command.CategoryId, cancellationToken).ConfigureAwait(false))
        {
            throw new VietstarException(ErrorCode.NotFound);
        }
        var now = clock.UtcNow;
        var item = new ItemRow { Id = UuidV7.New(), CategoryId = command.CategoryId, Name = command.Name.Trim(), Version = 1, CreatedAt = now, UpdatedAt = now };
        var variants = command.Variants
            .Select((v, i) => new VariantRow { Id = UuidV7.New(), ItemId = item.Id, Name = v.Name.Trim(), DefaultPrice = v.Price, Position = i + 1 })
            .ToList();
        // One save: EF Core inserts the item before its variants (foreign key order).
        db.Add(item);
        db.AddRange(variants);
        try
        {
            await db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
        }
        catch (Exception error) when (DatabaseErrors.IsUniqueViolation(error, ItemConfiguration.NameKey))
        {
            throw new VietstarException(ErrorCode.Conflict, "an item with this name exists");
        }
        await audit.AppendAsync(new AuditEntry("operations.menu_item.created", "operations.menu_item", item.Id)
        {
            Detail = new MenuItemCreatedDetail(item.CategoryId, new(item.Name), variants.Count),
        }, cancellationToken).ConfigureAwait(false);
        return MenuViews.Of(item, variants);
    }
}

internal static class MenuViews
{
    public static MenuCategoryView Of(CategoryRow row) => new(row.Id, row.Name, row.Position, row.Status == MenuStatus.Active);

    public static MenuItemView Of(ItemRow item, IEnumerable<VariantRow> variants) => new(
        item.Id, item.CategoryId, item.Name, item.Status == MenuStatus.Active, item.Version,
        [.. variants.OrderBy(v => v.Position).Select(v => new VariantView(v.Id, v.Name, v.DefaultPrice, v.Status == MenuStatus.Active))]);
}

/// <summary>Audit detail of a new menu item (ADR 0015).</summary>
public sealed record MenuItemCreatedDetail(Guid CategoryId, AuditText Name, int Variants) : IAuditDetail;
