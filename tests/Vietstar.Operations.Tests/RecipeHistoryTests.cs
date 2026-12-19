using System.Text.Json;
using Vietstar.Operations.Inventory;
using Vietstar.Operations.Inventory.Features;
using Vietstar.Operations.Recipes;
using Vietstar.Operations.Recipes.Features;
using Vietstar.Operations.Tests.Support;

namespace Vietstar.Operations.Tests;

/// <summary>Recipe versions and the consumption they leave behind (US-POS-016, scenario 20).</summary>
public sealed class RecipeHistoryTests
{
    [Fact]
    public async Task A_new_version_leaves_earlier_consumption_unchanged()
    {
        // AC-US-POS-016-01 to 016-03; scenario 20.
        await using var h = await OperationsHost.StartAsync();
        var demo = await Demo.BuildAsync(h, stocked: true);
        var first = await h.SendAsync<RecipeView>(new GetRecipe(demo.Medium.Id));

        var prepared = await Kitchen.SellAsync(h, demo.Branch.Id, demo.Medium.Id);
        var pendingOrder = await Kitchen.OrderAsync(h, demo.Branch.Id);
        var pending = await Kitchen.LineAsync(h, pendingOrder.Id, demo.Medium.Id);
        var balance = await BeansAsync(h, demo);

        var second = await h.SendAsync<RecipeView>(new PublishRecipe(demo.Medium.Id, [new(demo.Beans.Id, 20_000, EnteredUnit.Gram)]));
        Assert.Equal(2, second.Version);
        // Nothing is recalculated.
        Assert.Equal(balance, await BeansAsync(h, demo));
        Assert.Equal(18_000, await Kitchen.ConsumedAsync(h, prepared.Id, demo.Beans.Id));
        Assert.Equal([first.Id], await Kitchen.RecipesAsync(h, prepared.Id, demo.Beans.Id));

        // Resolution happens when preparation starts.
        var later = await Kitchen.PrepareAsync(h, pending.Id);
        Assert.Equal(second.Id, later.RecipeId);
        Assert.Equal(20_000, await Kitchen.ConsumedAsync(h, pending.Id, demo.Beans.Id));
        Assert.Equal(0, await Kitchen.ConsumedAsync(h, pending.Id, demo.Milk.Id));

        var history = await h.SendAsync<RecipeHistoryView>(new GetRecipeHistory(RecipeSubject.Variant(demo.Medium.Id)));
        Assert.Equal([2, 1], history.Versions.Select(v => v.Version));
        Assert.Equal(first, history.Versions[1]);
        Assert.Equal(second, history.Effective);
    }

    [Fact]
    public async Task Each_version_is_audited_with_its_subject_scope_and_versions()
    {
        // AC-US-POS-016-05. AC-US-POS-016-04: no request changes a published version's lines (contract).
        await using var h = await OperationsHost.StartAsync();
        var demo = await Demo.BuildAsync(h, listed: false);
        await h.SendAsync<RecipeView>(new PublishRecipe(demo.Medium.Id, [new(demo.Beans.Id, 20_000, EnteredUnit.Gram)]));
        var own = await h.SendAsync<RecipeView>(new PublishBranchRecipe(demo.Branch.Id, RecipeSubject.Variant(demo.Medium.Id), [new(demo.Beans.Id, 21_000, EnteredUnit.Gram)]));
        await h.SendAsync<RecipeView>(new WithdrawBranchRecipe(demo.Branch.Id, RecipeSubject.Variant(demo.Medium.Id), own.Version));

        var company = JsonElement.Parse(await h.ScalarAsync<string>(
            "SELECT detail::text FROM audit_records WHERE action = 'operations.recipe.published' AND detail ->> 'variantId' = $1::text AND branch_id IS NULL ORDER BY occurred_at DESC, id DESC LIMIT 1",
            demo.Medium.Id.ToString()));
        Assert.Equal((1, 2), (company.GetProperty("version").GetProperty("before").GetInt32(), company.GetProperty("version").GetProperty("after").GetInt32()));
        Assert.False(company.TryGetProperty("branchId", out var scope) && scope.ValueKind != JsonValueKind.Null);

        Assert.Equal(1, await h.CountAsync(
            "SELECT count(*) FROM audit_records WHERE action = 'operations.recipe.published' AND resource_id = $1 AND branch_id = $2 AND detail -> 'version' ->> 'after' = '1'",
            own.Id, demo.Branch.Id));
        Assert.Equal(1, await h.CountAsync(
            "SELECT count(*) FROM audit_records WHERE action = 'operations.recipe.withdrawn' AND resource_id = $1 AND branch_id = $2", own.Id, demo.Branch.Id));
    }

    private static async Task<long> BeansAsync(OperationsHost h, Demo demo) =>
        (await h.SendAsync<IReadOnlyList<StockBalanceView>>(new ListStockBalances(demo.Branch.Id))).Single(b => b.IngredientId == demo.Beans.Id).QuantityMilli;
}
