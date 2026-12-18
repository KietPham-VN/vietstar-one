using Vietstar.Operations.Menu;
using Vietstar.Operations.Menu.Features;
using Vietstar.Operations.Recipes;
using Vietstar.Operations.Recipes.Features;
using Vietstar.Operations.Tests.Support;
using Vietstar.SharedKernel;

namespace Vietstar.Operations.Tests;

public sealed class RecipeTests
{
    [Fact]
    public async Task A_published_recipe_is_the_current_version_1()
    {
        // AC-US-POS-013-01, without packaging by service mode (06.3).
        await using var h = await OperationsHost.StartAsync();
        var demo = await Demo.BuildAsync(h, listed: false);

        var recipe = await h.SendAsync<RecipeView>(new GetRecipe(demo.Medium.Id));
        Assert.Equal(1, recipe.Version);
        Assert.Equal([18_000L, 30_000L, 150_000L, 1_000L], recipe.Lines.Select(l => l.QuantityMilli));
        Assert.Equal([demo.Beans.Id, demo.Milk.Id, demo.Ice.Id, demo.Cup.Id], recipe.Lines.Select(l => l.IngredientId));
        Assert.Equal(1, await h.CountAsync("SELECT count(*) FROM audit_records WHERE action = 'operations.recipe.published' AND resource_id = $1", recipe.Id));

        var second = await h.SendAsync<RecipeView>(new PublishRecipe(demo.Medium.Id, [new(demo.Beans.Id, 20, EnteredUnit.Gram)]));
        Assert.Equal(2, second.Version);
        Assert.Equal(second, await h.SendAsync<RecipeView>(new GetRecipe(demo.Medium.Id)));
    }

    [Fact]
    public async Task Quantities_in_kilograms_and_litres_are_stored_in_the_base_unit()
    {
        await using var h = await OperationsHost.StartAsync();
        var demo = await Demo.BuildAsync(h, listed: false);
        var recipe = await h.SendAsync<RecipeView>(new PublishRecipe(demo.Large.Id,
            [new(demo.Beans.Id, 25, EnteredUnit.Kilogram), new(demo.Milk.Id, 40, EnteredUnit.Litre)]));
        Assert.Equal([25_000L, 40_000L], recipe.Lines.Select(l => l.QuantityMilli));
    }

    [Fact]
    public async Task Invalid_recipe_lines_are_refused()
    {
        // AC-US-POS-013-04, AC-US-POS-013-05.
        await using var h = await OperationsHost.StartAsync();
        var demo = await Demo.BuildAsync(h, listed: false);
        var variant = demo.Medium.Id;
        Assert.Equal(ErrorCode.InvalidInput, await h.FailureAsync<RecipeView>(new PublishRecipe(variant, [])));
        Assert.Equal(ErrorCode.InvalidInput, await h.FailureAsync<RecipeView>(new PublishRecipe(variant, [new(demo.Beans.Id, 0, EnteredUnit.Gram)])));
        Assert.Equal(ErrorCode.InvalidInput, await h.FailureAsync<RecipeView>(new PublishRecipe(variant, [new(demo.Beans.Id, -5, EnteredUnit.Gram)])));
        Assert.Equal(ErrorCode.InvalidInput, await h.FailureAsync<RecipeView>(new PublishRecipe(variant, [new(demo.Beans.Id, 5, EnteredUnit.Millilitre)])));
        Assert.Equal(ErrorCode.InvalidInput, await h.FailureAsync<RecipeView>(new PublishRecipe(variant, [new(demo.Beans.Id, 5, EnteredUnit.Gram), new(demo.Beans.Id, 6, EnteredUnit.Gram)])));
        Assert.Equal(ErrorCode.InvalidInput, await h.FailureAsync<RecipeView>(new PublishRecipe(variant, [new(Guid.NewGuid(), 5, EnteredUnit.Gram)])));
        Assert.Equal(ErrorCode.NotFound, await h.FailureAsync<RecipeView>(new PublishRecipe(Guid.NewGuid(), [new(demo.Beans.Id, 5, EnteredUnit.Gram)])));
        Assert.Equal(1, (await h.SendAsync<RecipeView>(new GetRecipe(variant))).Version);
    }

    [Fact]
    public async Task A_variant_without_a_recipe_has_none_to_read()
    {
        await using var h = await OperationsHost.StartAsync();
        var category = await h.SendAsync<MenuCategoryView>(new CreateMenuCategory("Trà"));
        var tea = await h.SendAsync<MenuItemView>(new CreateMenuItem(category.Id, "Trà đào", [new("M", 30_000)]));
        Assert.Equal(ErrorCode.NotFound, await h.FailureAsync<RecipeView>(new GetRecipe(tea.Variants[0].Id)));
    }
}
