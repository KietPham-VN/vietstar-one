namespace Vietstar.Operations.Recipes;

/// <summary>What a recipe is for: a menu variant or a modifier, exactly one of them.</summary>
public sealed record RecipeSubject(Guid? VariantId, Guid? ModifierId)
{
    public static RecipeSubject Variant(Guid variant) => new(variant, null);

    public static RecipeSubject Modifier(Guid modifier) => new(null, modifier);

    public bool IsValid => VariantId is null != ModifierId is null;
}

/// <summary>
/// A recipe version of a variant or a modifier, for the company (no branch) or one branch. Line quantities are
/// thousandths of each ingredient's base unit; a withdrawn branch version no longer applies.
/// </summary>
public sealed record RecipeView(
    Guid Id,
    Guid? VariantId,
    Guid? ModifierId,
    Guid? BranchId,
    int Version,
    DateTimeOffset PublishedAt,
    DateTimeOffset? WithdrawnAt,
    IReadOnlyList<RecipeLineView> Lines)
{
    public bool Equals(RecipeView? other) =>
        other is not null && Id == other.Id && VariantId == other.VariantId && ModifierId == other.ModifierId && BranchId == other.BranchId
        && Version == other.Version && PublishedAt == other.PublishedAt && WithdrawnAt == other.WithdrawnAt && Lines.SequenceEqual(other.Lines);

    public override int GetHashCode() => HashCode.Combine(Id, Version, WithdrawnAt);
}

public sealed record RecipeLineView(Guid IngredientId, string IngredientName, BaseUnit BaseUnit, long QuantityMilli, ServiceModes Modes);

/// <summary>A recipe line to publish: a quantity in thousandths of the entered unit, for the given service modes.</summary>
public sealed record RecipeLineInput(Guid IngredientId, long QuantityMilli, EnteredUnit Unit, ServiceModes Modes = ServiceModes.All);

/// <summary>The versions of one subject in one scope, newest first, and the recipe that applies there now.</summary>
public sealed record RecipeHistoryView(IReadOnlyList<RecipeView> Versions, RecipeView? Effective)
{
    public bool Equals(RecipeHistoryView? other) =>
        other is not null && Versions.SequenceEqual(other.Versions) && Equals(Effective, other.Effective);

    public override int GetHashCode() => HashCode.Combine(Versions.Count, Effective);
}
