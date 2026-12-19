namespace Vietstar.Operations.Menu;

/// <summary>
/// A menu category. A receipt stored before increment 06.3 replays with <paramref name="Version"/> 0, which no edit
/// accepts: the caller reads the menu again, as after any stale version.
/// </summary>
public sealed record MenuCategoryView(Guid Id, string Name, int Position, bool Active, long Version);

/// <summary>A size and its default price in whole VND; the size of an item without sizes is named "".</summary>
public sealed record VariantView(Guid Id, string Name, long Price, bool Active);

/// <summary>A menu item with its sizes and the modifier groups it offers, in order.</summary>
public sealed record MenuItemView(
    Guid Id, Guid CategoryId, string Name, bool Active, long Version, IReadOnlyList<VariantView> Variants, IReadOnlyList<Guid> ModifierGroupIds)
{
    /// <summary>Empty, not null, in a receipt stored before increment 06.3, which has no modifier groups.</summary>
    public IReadOnlyList<Guid> ModifierGroupIds { get; init; } = ModifierGroupIds ?? [];

    public bool Equals(MenuItemView? other) =>
        other is not null && Id == other.Id && CategoryId == other.CategoryId && Name == other.Name && Active == other.Active
        && Version == other.Version && Variants.SequenceEqual(other.Variants) && ModifierGroupIds.SequenceEqual(other.ModifierGroupIds);

    public override int GetHashCode() => HashCode.Combine(Id, Version);
}

/// <summary>A modifier and its price in whole VND (BR-POS-019).</summary>
public sealed record ModifierView(Guid Id, string Name, long Price, bool Active);

/// <summary>A modifier group: a line carries between <paramref name="MinSelected"/> and <paramref name="MaxSelected"/> of its modifiers.</summary>
public sealed record ModifierGroupView(
    Guid Id, string Name, int MinSelected, int MaxSelected, bool Active, long Version, IReadOnlyList<ModifierView> Modifiers)
{
    public bool Equals(ModifierGroupView? other) =>
        other is not null && Id == other.Id && Name == other.Name && MinSelected == other.MinSelected && MaxSelected == other.MaxSelected
        && Active == other.Active && Version == other.Version && Modifiers.SequenceEqual(other.Modifiers);

    public override int GetHashCode() => HashCode.Combine(Id, Version);
}

/// <summary>The company menu (master data).</summary>
public sealed record MenuView(IReadOnlyList<MenuCategoryView> Categories, IReadOnlyList<MenuItemView> Items, IReadOnlyList<ModifierGroupView> ModifierGroups);

/// <summary>
/// What a branch's POS offers now (BR-POS-015, 016): listed, active items with a recipe at their effective prices; an
/// item or modifier marked sold out is included and flagged, to be shown disabled.
/// </summary>
public sealed record BranchMenuView(Guid BranchId, IReadOnlyList<BranchMenuCategory> Categories);

public sealed record BranchMenuCategory(Guid CategoryId, string Name, IReadOnlyList<BranchMenuItem> Items);

public sealed record BranchMenuItem(
    Guid ItemId, string Name, bool SoldOut, IReadOnlyList<BranchMenuVariant> Variants, IReadOnlyList<BranchMenuModifierGroup> ModifierGroups)
{
    /// <summary>Empty, not null, in a response stored before increment 06.3, which has no modifier groups.</summary>
    public IReadOnlyList<BranchMenuModifierGroup> ModifierGroups { get; init; } = ModifierGroups ?? [];
}

/// <summary>A size at its effective price: the branch's price when it has one, otherwise the default (BR-POS-011).</summary>
public sealed record BranchMenuVariant(Guid VariantId, string Name, long Price);

public sealed record BranchMenuModifierGroup(Guid GroupId, string Name, int MinSelected, int MaxSelected, IReadOnlyList<BranchMenuModifier> Modifiers);

public sealed record BranchMenuModifier(Guid ModifierId, string Name, long Price, bool SoldOut);

/// <summary>A branch's own menu values (PBD-01): its listed items and their sold-out marks, its prices, its sold-out modifiers.</summary>
public sealed record BranchMenuSettingsView(
    Guid BranchId, IReadOnlyList<BranchListing> Items, IReadOnlyList<BranchPrice> Prices, IReadOnlyList<Guid> SoldOutModifiers)
{
    public bool Equals(BranchMenuSettingsView? other) =>
        other is not null && BranchId == other.BranchId && Items.SequenceEqual(other.Items) && Prices.SequenceEqual(other.Prices)
        && SoldOutModifiers.SequenceEqual(other.SoldOutModifiers);

    public override int GetHashCode() => BranchId.GetHashCode();
}

public sealed record BranchListing(Guid ItemId, bool SoldOut);

/// <summary>An item listed at a branch with the branch's values (PBD-01), a row of its menu settings list.</summary>
public sealed record BranchMenuListingView(Guid ItemId, string Name, string CategoryName, bool Active, bool SoldOut, IReadOnlyList<BranchMenuListingSize> Sizes);

/// <summary>A size of a listed item: its default price and the branch's own, null while the default applies (BR-POS-011).</summary>
public sealed record BranchMenuListingSize(Guid VariantId, string Name, bool Active, long DefaultPrice, long? BranchPrice);

public sealed record BranchPrice(Guid VariantId, long Price);

/// <summary>A size to create: its name ("" for an item without sizes) and default price in whole VND.</summary>
public sealed record VariantInput(string Name, long Price);

/// <summary>A size in an item edit: an existing one by identifier, or a new one without.</summary>
public sealed record VariantChange(Guid? Id, string Name, long Price, bool Active);

/// <summary>A modifier to create, its price in whole VND.</summary>
public sealed record ModifierInput(string Name, long Price);

/// <summary>A modifier in a group edit: an existing one by identifier, or a new one without.</summary>
public sealed record ModifierChange(Guid? Id, string Name, long Price, bool Active);
