namespace Vietstar.Operations.Recipes;

/// <summary>A recipe version; line quantities are thousandths of each ingredient's base unit.</summary>
public sealed record RecipeView(Guid Id, Guid VariantId, int Version, DateTimeOffset PublishedAt, IReadOnlyList<RecipeLineView> Lines)
{
    public bool Equals(RecipeView? other) =>
        other is not null && Id == other.Id && VariantId == other.VariantId && Version == other.Version
        && PublishedAt == other.PublishedAt && Lines.SequenceEqual(other.Lines);

    public override int GetHashCode() => HashCode.Combine(Id, Version);
}

public sealed record RecipeLineView(Guid IngredientId, string IngredientName, BaseUnit BaseUnit, long QuantityMilli);

/// <summary>A recipe line to publish: a quantity in thousandths of the entered unit.</summary>
public sealed record RecipeLineInput(Guid IngredientId, long QuantityMilli, EnteredUnit Unit);
