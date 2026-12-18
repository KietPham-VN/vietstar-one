namespace Vietstar.Operations.Menu;

public sealed record MenuCategoryView(Guid Id, string Name, int Position, bool Active);

/// <summary>A size and its default price in whole VND; the size of an item without sizes is named "".</summary>
public sealed record VariantView(Guid Id, string Name, long Price, bool Active);

public sealed record MenuItemView(Guid Id, Guid CategoryId, string Name, bool Active, long Version, IReadOnlyList<VariantView> Variants)
{
    public bool Equals(MenuItemView? other) =>
        other is not null && Id == other.Id && CategoryId == other.CategoryId && Name == other.Name && Active == other.Active
        && Version == other.Version && Variants.SequenceEqual(other.Variants);

    public override int GetHashCode() => HashCode.Combine(Id, Version);
}

/// <summary>The company menu (master data).</summary>
public sealed record MenuView(IReadOnlyList<MenuCategoryView> Categories, IReadOnlyList<MenuItemView> Items);

/// <summary>What a branch's POS may sell now: listed, active, priced and with a recipe (BR-POS-015).</summary>
public sealed record BranchMenuView(Guid BranchId, IReadOnlyList<BranchMenuCategory> Categories);

public sealed record BranchMenuCategory(Guid CategoryId, string Name, IReadOnlyList<BranchMenuItem> Items);

public sealed record BranchMenuItem(Guid ItemId, string Name, IReadOnlyList<BranchMenuVariant> Variants);

public sealed record BranchMenuVariant(Guid VariantId, string Name, long Price);

/// <summary>A size to create: its name ("" for an item without sizes) and default price in whole VND.</summary>
public sealed record VariantInput(string Name, long Price);
