using Vietstar.Application;
using Vietstar.Operations.Inventory;
using Vietstar.Operations.Inventory.Features;
using Vietstar.Operations.Recipes;
using Vietstar.Operations.Recipes.Features;
using Vietstar.Operations.Tests.Support;
using Vietstar.SharedKernel;

namespace Vietstar.Operations.Tests;

/// <summary>Ingredient kinds, editing and deactivation (US-POS-011, BR-POS-027 to 029).</summary>
public sealed class IngredientLifecycleTests
{
    [Fact]
    public async Task Raw_and_semi_finished_ingredients_are_created_and_edited()
    {
        // AC-US-POS-011-01, 011-02 (production recipes choose outputs in 06.4).
        await using var h = await OperationsHost.StartAsync();
        var mix = await h.SendAsync<IngredientView>(new CreateIngredient("Hỗn hợp rau má", BaseUnit.Millilitre, Kind: IngredientKind.SemiFinished));
        Assert.Equal((IngredientKind.SemiFinished, BaseUnit.Millilitre, 1L), (mix.Kind, mix.BaseUnit, mix.Version));
        var beans = await h.SendAsync<IngredientView>(new CreateIngredient("Cà phê hạt", BaseUnit.Gram));
        Assert.Equal(IngredientKind.Raw, beans.Kind);

        var renamed = await h.SendAsync<IngredientView>(new UpdateIngredient(mix.Id, "Nước rau má cốt", IngredientKind.SemiFinished, BaseUnit.Millilitre, mix.Version));
        Assert.Equal(("Nước rau má cốt", 2L), (renamed.Name, renamed.Version));
        Assert.Equal(ErrorCode.ConcurrencyConflict,
            await h.FailureAsync<IngredientView>(new UpdateIngredient(mix.Id, "Rau má", IngredientKind.Raw, BaseUnit.Millilitre, mix.Version)));
        // AC-US-POS-011-06.
        Assert.Equal(ErrorCode.Conflict,
            await h.FailureAsync<IngredientView>(new UpdateIngredient(mix.Id, "Cà phê hạt", IngredientKind.SemiFinished, BaseUnit.Millilitre, renamed.Version)));
        Assert.Equal(ErrorCode.Conflict, await h.FailureAsync<IngredientView>(new CreateIngredient("Cà phê hạt", BaseUnit.Gram)));
        Assert.Equal(1, await h.CountAsync(
            "SELECT count(*) FROM audit_records WHERE action = 'operations.ingredient.updated' AND resource_id = $1 AND detail -> 'name' ->> 'after' = 'Nước rau má cốt'", mix.Id));
    }

    [Fact]
    public async Task The_base_unit_is_locked_once_the_ingredient_is_used()
    {
        // AC-US-POS-011-03.
        await using var h = await OperationsHost.StartAsync();
        var unused = await h.SendAsync<IngredientView>(new CreateIngredient("Đường", BaseUnit.Gram));
        var changed = await h.SendAsync<IngredientView>(new UpdateIngredient(unused.Id, "Đường", IngredientKind.Raw, BaseUnit.Millilitre, unused.Version));
        Assert.Equal(BaseUnit.Millilitre, changed.BaseUnit);

        var demo = await Demo.BuildAsync(h, listed: false);
        // Used by a recipe line.
        Assert.Equal(ErrorCode.FailedPrecondition,
            await h.FailureAsync<IngredientView>(new UpdateIngredient(demo.Milk.Id, demo.Milk.Name, IngredientKind.Raw, BaseUnit.Gram, demo.Milk.Version)));
        // Used by a stock movement only.
        var straw = await h.SendAsync<IngredientView>(new CreateIngredient("Ống hút", BaseUnit.Piece));
        await h.SendAsync<StockMovementView>(new ReceiveStock(demo.Branch.Id, straw.Id, 10_000, EnteredUnit.Piece, 0, h.Clock.UtcNow, null, null));
        Assert.Equal(ErrorCode.FailedPrecondition,
            await h.FailureAsync<IngredientView>(new UpdateIngredient(straw.Id, straw.Name, IngredientKind.Raw, BaseUnit.Gram, straw.Version)));
        // The name and kind may still change.
        await h.SendAsync<IngredientView>(new UpdateIngredient(straw.Id, "Ống hút giấy", IngredientKind.Raw, BaseUnit.Piece, straw.Version));
    }

    [Fact]
    public async Task Deactivation_is_refused_while_a_current_recipe_uses_the_ingredient()
    {
        // AC-US-POS-011-04 and 011-05.
        await using var h = await OperationsHost.StartAsync();
        var demo = await Demo.BuildAsync(h, listed: false);

        var refused = await h.ErrorAsync<IngredientView>(new SetIngredientActive(demo.Cup.Id, false, demo.Cup.Version));
        Assert.Equal(ErrorCode.FailedPrecondition, refused.Code);
        Assert.Contains(demo.Coffee.Name, refused.Message, StringComparison.Ordinal);

        // Once no current version uses it, it can be deactivated; an older version still names it.
        foreach (var variant in new[] { demo.Medium.Id, demo.Large.Id })
        {
            await h.SendAsync<RecipeView>(new PublishRecipe(variant, [new(demo.Beans.Id, 18_000, EnteredUnit.Gram)]));
        }
        var inactive = await h.SendAsync<IngredientView>(new SetIngredientActive(demo.Cup.Id, false, demo.Cup.Version));
        Assert.False(inactive.Active);
        Assert.Equal(ErrorCode.InvalidInput,
            await h.FailureAsync<StockMovementView>(new ReceiveStock(demo.Branch.Id, demo.Cup.Id, 1_000, EnteredUnit.Piece, 0, h.Clock.UtcNow, null, null)));
        Assert.Equal(ErrorCode.InvalidInput,
            await h.FailureAsync<RecipeView>(new PublishRecipe(demo.Medium.Id, [new(demo.Cup.Id, 1_000, EnteredUnit.Piece)])));
        Assert.Contains((await h.SendAsync<Page<IngredientView>>(new ListIngredients())).Rows, i => i.Id == demo.Cup.Id && !i.Active);

        var active = await h.SendAsync<IngredientView>(new SetIngredientActive(demo.Cup.Id, true, inactive.Version));
        Assert.True(active.Active);
        Assert.Equal(2, await h.CountAsync("SELECT count(*) FROM audit_records WHERE action = 'operations.ingredient.status_changed' AND resource_id = $1", demo.Cup.Id));
    }
}
