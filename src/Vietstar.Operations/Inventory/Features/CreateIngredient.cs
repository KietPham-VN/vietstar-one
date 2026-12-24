using FluentValidation;
using Mediator;
using Microsoft.EntityFrameworkCore;
using Vietstar.Application;
using Vietstar.Database;
using Vietstar.Database.Pipeline;
using Vietstar.Operations.Inventory.Persistence;
using Vietstar.Operations.Persistence;
using Vietstar.SharedKernel;

namespace Vietstar.Operations.Inventory.Features;

/// <summary>Creates a raw or semi-finished ingredient counted in its base unit (US-POS-011).</summary>
public sealed record CreateIngredient(string Name, BaseUnit BaseUnit, string? IdempotencyKey = null, IngredientKind Kind = IngredientKind.Raw)
    : IAppCommand<IngredientView>, IIdempotentCommand, ICompanyRequest
{
    static string IAppCommand<IngredientView>.Name => "operations.ingredient.create";

    string? IIdempotentCommand.IdempotencyKey => string.IsNullOrEmpty(IdempotencyKey) ? null : IdempotencyKey;

    // A raw ingredient keeps the 06.1 form, so receipts stored before 06.3 stay valid.
    public byte[] CanonicalRequest()
    {
        var json = CanonicalJson.Array().Text(Name).Text(BaseUnit.Code());
        return (Kind == IngredientKind.Raw ? json : json.Text(Kind.Code())).EndArray().ToUtf8Bytes();
    }
}

internal sealed class CreateIngredientValidator : AbstractValidator<CreateIngredient>
{
    public CreateIngredientValidator()
    {
        RuleFor(x => x.Name).Must(name => Text.Fits(name, 80));
        RuleFor(x => x.BaseUnit).IsInEnum();
        RuleFor(x => x.Kind).IsInEnum();
    }
}

internal sealed class CreateIngredientAuthorizer(IAccessControl access) : IRequestAuthorizer<CreateIngredient>
{
    public ValueTask AuthorizeAsync(CreateIngredient request, OperationContext context, CancellationToken cancellationToken) =>
        OperationsAccess.RequireCompanyAsync(access, context, OperationsPermissions.IngredientsManage, GrantLock.Shared, cancellationToken);
}

internal sealed class CreateIngredientHandler(DatabaseSession session, AuditLog audit, IClock clock) : ICommandHandler<CreateIngredient, IngredientView>
{
    public async ValueTask<IngredientView> Handle(CreateIngredient command, CancellationToken cancellationToken)
    {
        var row = new IngredientRow
        {
            Id = UuidV7.New(),
            Name = command.Name.Trim(),
            BaseUnit = command.BaseUnit.Code(),
            Kind = command.Kind.Code(),
            Version = 1,
            CreatedAt = clock.UtcNow,
            UpdatedAt = clock.UtcNow,
        };
        var db = session.Db<OperationsDbContext>();
        db.Add(row);
        try
        {
            await db.SaveChangesAsync(cancellationToken).ConfigureAwait(false);
        }
        catch (Exception error) when (DatabaseErrors.IsUniqueViolation(error, IngredientConfiguration.NameKey))
        {
            throw new VietstarException(ErrorCode.Conflict, "an ingredient with this name exists");
        }
        await audit.AppendAsync(new AuditEntry("operations.ingredient.created", "operations.ingredient", row.Id)
        {
            Detail = new IngredientCreatedDetail(new(row.Name), command.BaseUnit, command.Kind),
        }, cancellationToken).ConfigureAwait(false);
        return IngredientViews.Of(row, []);
    }
}

/// <summary>Every ingredient, by name.</summary>
/// <summary>
/// The ingredients by name, a page at a time (keyset, <see cref="NamePages"/>); a <paramref name="PageSize"/> of 0
/// lists all of them at once, for the pickers of the recipe and stock forms. <paramref name="Sort"/> asks for
/// Vietnamese name order or for raw before semi-finished ingredients (names in order within a kind).
/// </summary>
public sealed record ListIngredients(int PageSize = 0, string PageToken = "", string Sort = "") : IAppQuery<Page<IngredientView>>, IAnyBranchRequest
{
    static string IAppQuery<Page<IngredientView>>.Name => "operations.ingredient.list";

    /// <summary>The scope of the default order keeps the form of the tokens already handed out.</summary>
    internal string Scope => Order is { } order ? $"ingredients-v2|{order}" : "ingredients-v1";

    internal ListSort? Order => ListSort.Parse(Sort, "name", "kind");

    internal bool All => PageSize == 0;
}

internal sealed class ListIngredientsValidator : AbstractValidator<ListIngredients>
{
    public ListIngredientsValidator() =>
        RuleFor(x => x).Must(x => Valid(x))
            .WithMessage("a page size of 0 (every ingredient) or 1 to 200 and a token of this list");

    private static bool Valid(ListIngredients query)
    {
        try
        {
            _ = query.Order;
            return query.All ? string.IsNullOrEmpty(query.PageToken) : NamePages.Valid(query.PageSize, query.PageToken, query.Scope);
        }
        catch (VietstarException error) when (error.Code == ErrorCode.InvalidInput)
        {
            return false;
        }
    }
}

internal sealed class ListIngredientsAuthorizer(IAccessControl access, DatabaseSession session) : IRequestAuthorizer<ListIngredients>
{
    // Company master data, the same for every branch: read by its holders at any active branch, managed at Global.
    public ValueTask AuthorizeAsync(ListIngredients request, OperationContext context, CancellationToken cancellationToken) =>
        OperationsAccess.RequireAtActiveBranchAsync(access, session, context, OperationsPermissions.IngredientsRead, cancellationToken);
}

internal sealed class ListIngredientsHandler(DatabaseSession session) : IQueryHandler<ListIngredients, Page<IngredientView>>
{
    public async ValueTask<Page<IngredientView>> Handle(ListIngredients query, CancellationToken cancellationToken)
    {
        var db = session.Db<OperationsDbContext>();
        var ingredients = db.Set<IngredientRow>().AsNoTracking();
        var size = query.All ? (PageSize?)null : NamePages.Size(query.PageSize);
        var after = query.All ? null : NamePages.After(query.PageToken, query.Scope);
        if (query.Order is { } order)
        {
            ingredients = IngredientOrder.Apply(ingredients, order, after);
        }
        else
        {
            if (after is not null)
            {
                var (name, id) = (after.SortKey, after.TieBreaker);
                ingredients = ingredients.Where(x => EF.Functions.GreaterThan(ValueTuple.Create(x.Name, x.Id), ValueTuple.Create(name, id)));
            }
            ingredients = ingredients.OrderBy(x => x.Name).ThenBy(x => x.Id);
        }
        if (size is { } limit)
        {
            ingredients = ingredients.Take(limit.FetchLimit);
        }
        var rows = await ingredients.ToListAsync(cancellationToken).ConfigureAwait(false);
        var ids = rows.Select(x => x.Id).ToList();
        var packs = (await db.Set<PackUnitRow>().AsNoTracking().Where(x => ids.Contains(x.IngredientId)).OrderBy(x => x.CreatedAt).ThenBy(x => x.Id)
            .ToListAsync(cancellationToken).ConfigureAwait(false)).ToLookup(x => x.IngredientId);
        IngredientView View(IngredientRow row) => IngredientViews.Of(row, packs[row.Id]);
        return size is { } pageSize
            ? NamePages.Of(rows, pageSize, x => IngredientOrder.Key(x, query.Order), x => x.Id, query.Scope, View)
            : new Page<IngredientView>([.. rows.Select(View)], null);
    }
}

/// <summary>The orders of the ingredient list a caller may ask for, each a keyset over (kind, name, id) or (name, id).</summary>
internal static class IngredientOrder
{
    private const string Vietnamese = "vi-x-icu";

    /// <summary>A row's cursor key: its name, after its kind and a bar when the list is ordered by kind.</summary>
    public static string Key(IngredientRow row, ListSort? order) => order?.Key == "kind" ? $"{row.Kind}|{row.Name}" : row.Name;

    public static IQueryable<IngredientRow> Apply(IQueryable<IngredientRow> rows, ListSort order, KeysetCursor<string, Guid>? after) =>
        order.Key == "kind" ? ByKind(rows, order.Descending, after) : ByName(rows, order.Descending, after);

    private static IQueryable<IngredientRow> ByKind(IQueryable<IngredientRow> rows, bool descending, KeysetCursor<string, Guid>? after)
    {
        if (after is not null)
        {
            var (kind, name) = after.SortKey.Split('|', 2) is [var k, var n] ? (k, n) : throw new VietstarException(ErrorCode.InvalidInput);
            var id = after.TieBreaker;
            // The rest of the kind the page ended in, then the other kind.
            rows = rows.Where(x => (x.Kind == kind
                    && EF.Functions.GreaterThan(ValueTuple.Create(EF.Functions.Collate(x.Name, Vietnamese), x.Id), ValueTuple.Create(name, id)))
                || (descending ? x.Kind.CompareTo(kind) < 0 : x.Kind.CompareTo(kind) > 0));
        }
        var kinds = descending ? rows.OrderByDescending(x => x.Kind) : rows.OrderBy(x => x.Kind);
        return kinds.ThenBy(x => EF.Functions.Collate(x.Name, Vietnamese)).ThenBy(x => x.Id);
    }

    private static IQueryable<IngredientRow> ByName(IQueryable<IngredientRow> rows, bool descending, KeysetCursor<string, Guid>? after)
    {
        if (after is not null)
        {
            var (name, id) = (after.SortKey, after.TieBreaker);
            rows = descending
                ? rows.Where(x => EF.Functions.LessThan(ValueTuple.Create(EF.Functions.Collate(x.Name, Vietnamese), x.Id), ValueTuple.Create(name, id)))
                : rows.Where(x => EF.Functions.GreaterThan(ValueTuple.Create(EF.Functions.Collate(x.Name, Vietnamese), x.Id), ValueTuple.Create(name, id)));
        }
        return descending
            ? rows.OrderByDescending(x => EF.Functions.Collate(x.Name, Vietnamese)).ThenByDescending(x => x.Id)
            : rows.OrderBy(x => EF.Functions.Collate(x.Name, Vietnamese)).ThenBy(x => x.Id);
    }
}

internal static class IngredientViews
{
    public static IngredientView Of(IngredientRow row, IEnumerable<PackUnitRow> packs) => new(
        row.Id, row.Name, Units.ParseBase(row.BaseUnit), row.Status == Active, row.Version, IngredientKinds.Parse(row.Kind),
        [.. packs.Select(p => new PackUnitView(p.Id, p.Name, Quantity.FromDecimal(p.Factor).Milli, p.Status == Active))]);

    public const string Active = "active";

    public const string Inactive = "inactive";

    /// <summary>The ingredient as stored, with its pack units.</summary>
    public static async Task<IngredientView> LoadAsync(DatabaseSession session, Guid ingredient, CancellationToken cancellationToken)
    {
        var db = session.Db<OperationsDbContext>();
        var row = await db.Set<IngredientRow>().AsNoTracking().SingleAsync(x => x.Id == ingredient, cancellationToken).ConfigureAwait(false);
        var packs = await db.Set<PackUnitRow>().AsNoTracking().Where(x => x.IngredientId == ingredient).OrderBy(x => x.CreatedAt).ThenBy(x => x.Id)
            .ToListAsync(cancellationToken).ConfigureAwait(false);
        return Of(row, packs);
    }
}

/// <summary>Audit detail of a new ingredient (ADR 0015).</summary>
public sealed record IngredientCreatedDetail(AuditText Name, BaseUnit BaseUnit, IngredientKind Kind) : IAuditDetail;
