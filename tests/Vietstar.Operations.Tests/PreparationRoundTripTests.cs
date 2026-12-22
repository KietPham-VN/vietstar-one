using Microsoft.Extensions.DependencyInjection;
using Vietstar.Database;
using Vietstar.Operations.Inventory;
using Vietstar.Operations.Inventory.Features;
using Vietstar.Operations.Menu;
using Vietstar.Operations.Menu.Features;
using Vietstar.Operations.Recipes;
using Vietstar.Operations.Recipes.Features;
using Vietstar.Operations.Sales;
using Vietstar.Operations.Sales.Features;
using Vietstar.Operations.Tests.Support;
using Vietstar.TestSupport;

namespace Vietstar.Operations.Tests;

/// <summary>
/// Starting a line resolves its recipes together and changes its stock balances in one batch (PERF-019), with the
/// recipes, movements and balances it had when each was a statement of its own, and the lock order of ADR 0012.
/// </summary>
public sealed class PreparationRoundTripTests
{
    private sealed record Toppings(Demo Demo, IngredientView Pearls, IngredientView Jelly, Guid Pearl, Guid Coconut, Guid LessIce, Guid Milk);

    /// <summary>The demonstration drink with four modifiers: three with a recipe, one ("Ít đá") without.</summary>
    private static async Task<Toppings> ToppingsAsync(OperationsHost h)
    {
        var demo = await Demo.BuildAsync(h, stocked: true);
        var pearls = await h.SendAsync<IngredientView>(new CreateIngredient("Trân châu đen", BaseUnit.Gram));
        var jelly = await h.SendAsync<IngredientView>(new CreateIngredient("Thạch dừa", BaseUnit.Gram));
        var group = await h.SendAsync<ModifierGroupView>(new CreateModifierGroup("Topping", 0, 4,
            [new("Trân châu", 7_000), new("Thạch", 5_000), new("Ít đá", 0), new("Thêm sữa", 3_000)]));
        await h.SendAsync<MenuItemView>(new SetItemModifierGroups(demo.Coffee.Id, [group.Id], demo.Coffee.Version));
        Guid Modifier(string name) => group.Modifiers.Single(m => m.Name == name).Id;
        await h.SendAsync<RecipeView>(new PublishModifierRecipe(Modifier("Trân châu"), [new(pearls.Id, 40_000, EnteredUnit.Gram)]));
        await h.SendAsync<RecipeView>(new PublishModifierRecipe(Modifier("Thạch"), [new(jelly.Id, 30_000, EnteredUnit.Gram)]));
        await h.SendAsync<RecipeView>(new PublishModifierRecipe(Modifier("Thêm sữa"), [new(demo.Milk.Id, 10_000, EnteredUnit.Millilitre)]));
        return new Toppings(demo, pearls, jelly, Modifier("Trân châu"), Modifier("Thạch"), Modifier("Ít đá"), Modifier("Thêm sữa"));
    }

    [Fact]
    public async Task Starting_a_line_resolves_its_recipes_together_and_posts_its_stock_in_one_batch()
    {
        var log = new StatementLog();
        await using var h = await OperationsHost.StartAsync(services: s =>
            s.AddSingleton(log.CreateDataSource(new DatabaseOptions { Url = Environment.GetEnvironmentVariable("DATABASE_URL")! }.ConnectionString())));
        var t = await ToppingsAsync(h);
        var order = await Kitchen.OrderAsync(h, t.Demo.Branch.Id);
        var line = await Kitchen.LineAsync(h, order.Id, t.Demo.Medium.Id, 2, [t.Pearl, t.Coconut, t.LessIce, t.Milk]);

        log.Clear();
        await Kitchen.PrepareAsync(h, line.Id);

        // Five subjects (the drink and four modifiers): one statement for their versions, one for their lines.
        Assert.Equal(1, log.Count("FROM operations_recipes AS"));
        Assert.Equal(1, log.Count("FROM operations_recipe_lines AS"));
        // Seven movements: their balance statements are one entry, in ascending ingredient order.
        var balances = Assert.Single(log.Statements, static sql => sql.Contains("INSERT INTO operations_stock_balances", StringComparison.Ordinal));
        Assert.Equal(7, balances.Split("INSERT INTO operations_stock_balances").Length - 1);
        Assert.Equal(7, await h.CountAsync("SELECT count(*) FROM operations_stock_movements WHERE source_line_id = $1", line.Id));
        // 35 when each subject and each movement had its own statements (10 for versions, 4 for lines, 7 for balances).
        Assert.True(log.RoundTrips <= 17, $"{log.RoundTrips} round trips:\n{string.Join("\n---\n", log.Statements)}");
    }

    [Fact]
    public async Task Each_subject_takes_its_branch_recipe_unless_withdrawn_else_the_latest_company_recipe()
    {
        await using var h = await OperationsHost.StartAsync();
        var t = await ToppingsAsync(h);
        var branch = t.Demo.Branch.Id;
        // The drink: a branch recipe, published twice; the second applies.
        await h.SendAsync<RecipeView>(new PublishBranchRecipe(branch, RecipeSubject.Variant(t.Demo.Medium.Id), [new(t.Demo.Beans.Id, 20_000, EnteredUnit.Gram)]));
        var drink = await h.SendAsync<RecipeView>(new PublishBranchRecipe(branch, RecipeSubject.Variant(t.Demo.Medium.Id),
            [new(t.Demo.Beans.Id, 22_000, EnteredUnit.Gram), new(t.Demo.Cup.Id, 1_000, EnteredUnit.Piece)]));
        // Pearls: a branch recipe, withdrawn; the company's applies, in its second version.
        var pearlOwn = await h.SendAsync<RecipeView>(new PublishBranchRecipe(branch, RecipeSubject.Modifier(t.Pearl), [new(t.Pearls.Id, 55_000, EnteredUnit.Gram)]));
        await h.SendAsync<RecipeView>(new WithdrawBranchRecipe(branch, RecipeSubject.Modifier(t.Pearl), pearlOwn.Version));
        var pearl = await h.SendAsync<RecipeView>(new PublishModifierRecipe(t.Pearl, [new(t.Pearls.Id, 45_000, EnteredUnit.Gram)]));
        // Jelly: a branch recipe that uses the drink's beans too, so one ingredient is moved twice.
        var jelly = await h.SendAsync<RecipeView>(new PublishBranchRecipe(branch, RecipeSubject.Modifier(t.Coconut),
            [new(t.Jelly.Id, 35_000, EnteredUnit.Gram), new(t.Demo.Beans.Id, 1_000, EnteredUnit.Gram)]));

        var line = await Kitchen.SellAsync(h, branch, t.Demo.Medium.Id, 3, [t.Pearl, t.Coconut, t.LessIce, t.Milk]);

        Assert.Equal(drink.Id, line.RecipeId);
        Assert.Equal(135_000, await Kitchen.ConsumedAsync(h, line.Id, t.Pearls.Id));
        Assert.Equal(new[] { pearl.Id }, await Kitchen.RecipesAsync(h, line.Id, t.Pearls.Id));
        Assert.Equal(105_000, await Kitchen.ConsumedAsync(h, line.Id, t.Jelly.Id));
        Assert.Equal(new[] { jelly.Id }, await Kitchen.RecipesAsync(h, line.Id, t.Jelly.Id));
        Assert.Equal(69_000, await Kitchen.ConsumedAsync(h, line.Id, t.Demo.Beans.Id));
        Assert.Equal(new[] { drink.Id, jelly.Id }.Order(), await Kitchen.RecipesAsync(h, line.Id, t.Demo.Beans.Id));
        Assert.Equal(30_000, await Kitchen.ConsumedAsync(h, line.Id, t.Demo.Milk.Id));
        Assert.Equal(0, await Kitchen.ConsumedAsync(h, line.Id, t.Demo.Ice.Id));
        Assert.Equal(6, await h.CountAsync("SELECT count(*) FROM operations_stock_movements WHERE source_line_id = $1", line.Id));
        // Two movements of one ingredient leave successive balances: 5 kg − 66 g, then − 3 g (in either order).
        Assert.Equal(4_931_000L, await h.ScalarAsync<long>(
            "SELECT (min(balance_after) * 1000)::bigint FROM operations_stock_movements WHERE source_line_id = $1 AND ingredient_id = $2", line.Id, t.Demo.Beans.Id));
        Assert.Equal(4_931_000L, await h.ScalarAsync<long>(
            "SELECT (quantity * 1000)::bigint FROM operations_stock_balances WHERE branch_id = $1 AND ingredient_id = $2", branch, t.Demo.Beans.Id));
    }

    [Fact]
    public async Task Lines_started_at_once_neither_deadlock_nor_lose_a_movement()
    {
        await using var h = await OperationsHost.StartAsync();
        var t = await ToppingsAsync(h);
        var branch = t.Demo.Branch.Id;
        var order = await Kitchen.OrderAsync(h, branch);
        var lines = new List<Guid>();
        for (var i = 0; i < 12; i++)
        {
            // Different sets of ingredients that overlap: the drink's four, and the modifiers' in both orders.
            IReadOnlyList<Guid> modifiers = (i % 3) switch { 0 => [t.Milk, t.Pearl], 1 => [t.Coconut, t.Milk], _ => [t.Pearl, t.Coconut] };
            lines.Add((await Kitchen.LineAsync(h, order.Id, i % 2 == 0 ? t.Demo.Medium.Id : t.Demo.Large.Id, 1, modifiers)).Id);
        }

        await Task.WhenAll(lines.Select(line => h.SendAsync<OrderView>(new StartLinePreparation(line))));

        Assert.Equal(0, await h.CountAsync("SELECT count(*) FROM operations_order_lines WHERE order_id = $1 AND status <> 'preparing'", order.Id));
        // 6 M (30 ml) + 6 L (40 ml) + 8 "Thêm sữa" (10 ml).
        Assert.Equal(-500_000L, await h.ScalarAsync<long>(
            "SELECT (quantity * 1000)::bigint FROM operations_stock_balances WHERE branch_id = $1 AND ingredient_id = $2", branch, t.Demo.Milk.Id));
        // Every balance is the sum of its movements, and the last movement of each ingredient left that balance.
        Assert.Equal(0, await h.CountAsync(
            """
            SELECT count(*) FROM operations_stock_balances b
            WHERE b.branch_id = $1 AND (
                b.quantity <> (SELECT sum(m.quantity) FROM operations_stock_movements m WHERE m.branch_id = b.branch_id AND m.ingredient_id = b.ingredient_id)
                OR NOT EXISTS (SELECT 1 FROM operations_stock_movements m
                    WHERE m.branch_id = b.branch_id AND m.ingredient_id = b.ingredient_id AND m.balance_after = b.quantity))
            """, branch));
    }
}
