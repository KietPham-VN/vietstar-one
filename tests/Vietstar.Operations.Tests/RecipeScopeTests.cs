using Vietstar.Application;
using Vietstar.Operations.Branches;
using Vietstar.Operations.Branches.Features;
using Vietstar.Operations.Inventory;
using Vietstar.Operations.Inventory.Features;
using Vietstar.Operations.Menu;
using Vietstar.Operations.Menu.Features;
using Vietstar.Operations.Recipes;
using Vietstar.Operations.Recipes.Features;
using Vietstar.Operations.Tests.Support;
using Vietstar.SharedKernel;

namespace Vietstar.Operations.Tests;

/// <summary>Service-mode lines, modifier recipes and branch recipes (US-POS-013 to 015; PBD-01, PBD-10).</summary>
public sealed class RecipeScopeTests
{
    private const ServiceModes Packaged = ServiceModes.Takeaway | ServiceModes.Delivery;

    [Fact]
    public async Task A_line_applies_to_its_service_modes_only()
    {
        // AC-US-POS-013-01 with packaging, 013-02 (takeaway; dine-in orders arrive in 06.5), 013-03.
        await using var h = await OperationsHost.StartAsync();
        var demo = await Demo.BuildAsync(h);
        var lid = await h.SendAsync<IngredientView>(new CreateIngredient("Nắp ly", BaseUnit.Piece));
        var recipe = await h.SendAsync<RecipeView>(new PublishRecipe(demo.Medium.Id,
        [
            new(demo.Beans.Id, 18_000, EnteredUnit.Gram),
            new(demo.Ice.Id, 150_000, EnteredUnit.Gram, ServiceModes.DineIn),
            new(demo.Ice.Id, 120_000, EnteredUnit.Gram, Packaged),
            new(demo.Cup.Id, 1_000, EnteredUnit.Piece, Packaged),
            new(lid.Id, 1_000, EnteredUnit.Piece, Packaged),
        ]));
        Assert.Equal([ServiceModes.All, ServiceModes.DineIn, Packaged, Packaged, Packaged], recipe.Lines.Select(l => l.Modes));
        Assert.Equal(recipe, await h.SendAsync<RecipeView>(new GetRecipe(demo.Medium.Id)));

        var medium = await Kitchen.SellAsync(h, demo.Branch.Id, demo.Medium.Id, 2);
        Assert.Equal(36_000, await Kitchen.ConsumedAsync(h, medium.Id, demo.Beans.Id));
        Assert.Equal(240_000, await Kitchen.ConsumedAsync(h, medium.Id, demo.Ice.Id));
        Assert.Equal(2_000, await Kitchen.ConsumedAsync(h, medium.Id, lid.Id));
        var large = await Kitchen.SellAsync(h, demo.Branch.Id, demo.Large.Id);
        Assert.Equal((25_000L, 200_000L), (await Kitchen.ConsumedAsync(h, large.Id, demo.Beans.Id), await Kitchen.ConsumedAsync(h, large.Id, demo.Ice.Id)));
    }

    [Fact]
    public async Task Overlapping_or_empty_service_modes_are_refused()
    {
        // AC-US-POS-013-06.
        await using var h = await OperationsHost.StartAsync();
        var demo = await Demo.BuildAsync(h, listed: false);
        var variant = demo.Medium.Id;
        Assert.Equal(ErrorCode.InvalidInput, await h.FailureAsync<RecipeView>(new PublishRecipe(variant,
            [new(demo.Ice.Id, 150_000, EnteredUnit.Gram), new(demo.Ice.Id, 120_000, EnteredUnit.Gram, ServiceModes.Takeaway)])));
        Assert.Equal(ErrorCode.InvalidInput, await h.FailureAsync<RecipeView>(new PublishRecipe(variant,
            [new(demo.Ice.Id, 150_000, EnteredUnit.Gram, ServiceModes.DineIn | ServiceModes.Takeaway), new(demo.Ice.Id, 120_000, EnteredUnit.Gram, Packaged)])));
        Assert.Equal(ErrorCode.InvalidInput, await h.FailureAsync<RecipeView>(new PublishRecipe(variant, [new(demo.Ice.Id, 150_000, EnteredUnit.Gram, ServiceModes.None)])));
        Assert.Equal(ErrorCode.InvalidInput, await h.FailureAsync<RecipeView>(new PublishRecipe(variant, [new(demo.Ice.Id, 150_000, EnteredUnit.Gram, (ServiceModes)8)])));
        Assert.Equal(1, (await h.SendAsync<RecipeView>(new GetRecipe(variant))).Version);
    }

    [Fact]
    public async Task Modifier_recipes_are_deducted_per_unit_besides_the_drink()
    {
        // AC-US-POS-014-01 to 014-03.
        await using var h = await OperationsHost.StartAsync();
        var demo = await Demo.BuildAsync(h, stocked: true);
        var pearls = await h.SendAsync<IngredientView>(new CreateIngredient("Trân châu đen", BaseUnit.Gram, Kind: IngredientKind.SemiFinished));
        var jelly = await h.SendAsync<IngredientView>(new CreateIngredient("Thạch dừa", BaseUnit.Gram));
        var group = await h.SendAsync<ModifierGroupView>(new CreateModifierGroup("Topping", 0, 4,
            [new("Trân châu", 7_000), new("Thạch", 5_000), new("Ít đá", 0), new("Thêm sữa", 3_000)]));
        await h.SendAsync<MenuItemView>(new SetItemModifierGroups(demo.Coffee.Id, [group.Id], demo.Coffee.Version));
        Guid Modifier(string name) => group.Modifiers.Single(m => m.Name == name).Id;

        var pearlRecipe = await h.SendAsync<RecipeView>(new PublishModifierRecipe(Modifier("Trân châu"), [new(pearls.Id, 40_000, EnteredUnit.Gram)]));
        Assert.Equal((Modifier("Trân châu"), (Guid?)null, (Guid?)null, 1), (pearlRecipe.ModifierId!.Value, pearlRecipe.VariantId, pearlRecipe.BranchId, pearlRecipe.Version));
        await h.SendAsync<RecipeView>(new PublishModifierRecipe(Modifier("Thạch"), [new(jelly.Id, 30_000, EnteredUnit.Gram)]));
        var milkRecipe = await h.SendAsync<RecipeView>(new PublishModifierRecipe(Modifier("Thêm sữa"), [new(demo.Milk.Id, 10_000, EnteredUnit.Millilitre)]));

        var line = await Kitchen.SellAsync(h, demo.Branch.Id, demo.Medium.Id, 2, [Modifier("Trân châu"), Modifier("Thạch"), Modifier("Ít đá"), Modifier("Thêm sữa")]);
        Assert.Equal(80_000, await Kitchen.ConsumedAsync(h, line.Id, pearls.Id));
        Assert.Equal(60_000, await Kitchen.ConsumedAsync(h, line.Id, jelly.Id));
        Assert.Equal(36_000, await Kitchen.ConsumedAsync(h, line.Id, demo.Beans.Id));
        // The drink's 30 ml and the modifier's 10 ml, as two movements naming their recipes.
        Assert.Equal(80_000, await Kitchen.ConsumedAsync(h, line.Id, demo.Milk.Id));
        Assert.Equal(new[] { line.RecipeId!.Value, milkRecipe.Id }.Order(), await Kitchen.RecipesAsync(h, line.Id, demo.Milk.Id));
        // "Ít đá" has no recipe and consumes nothing: 4 drink lines, 3 modifier lines.
        Assert.Equal(7, await h.CountAsync("SELECT count(*) FROM operations_stock_movements WHERE source_line_id = $1", line.Id));
    }

    [Fact]
    public async Task A_branch_recipe_applies_at_its_branch_until_withdrawn()
    {
        // AC-US-POS-015-01 and 015-02.
        await using var h = await OperationsHost.StartAsync();
        var demo = await Demo.BuildAsync(h, code: "QA");
        var b = await h.SendAsync<BranchView>(new CreateBranch("QB", "Vietstar QB", "1 Hai Bà Trưng"));
        await h.SendAsync<BranchMenuView>(new ListBranchMenuItem(b.Id, demo.Coffee.Id));
        var subject = RecipeSubject.Variant(demo.Medium.Id);

        var own = await h.SendAsync<RecipeView>(new PublishBranchRecipe(demo.Branch.Id, subject, [new(demo.Beans.Id, 20_000, EnteredUnit.Gram)]));
        Assert.Equal((demo.Branch.Id, 1), (own.BranchId!.Value, own.Version));
        var atA = await Kitchen.SellAsync(h, demo.Branch.Id, demo.Medium.Id);
        var atB = await Kitchen.SellAsync(h, b.Id, demo.Medium.Id);
        Assert.Equal((20_000L, 18_000L), (await Kitchen.ConsumedAsync(h, atA.Id, demo.Beans.Id), await Kitchen.ConsumedAsync(h, atB.Id, demo.Beans.Id)));
        Assert.Equal(own.Id, atA.RecipeId);
        Assert.Equal(0, await Kitchen.ConsumedAsync(h, atA.Id, demo.Milk.Id));

        var settings = await h.SendAsync<RecipeHistoryView>(new GetBranchRecipe(demo.Branch.Id, subject));
        Assert.Equal(own, settings.Effective);
        Assert.Equal([own], settings.Versions);

        var withdrawn = await h.SendAsync<RecipeView>(new WithdrawBranchRecipe(demo.Branch.Id, subject, own.Version));
        Assert.NotNull(withdrawn.WithdrawnAt);
        Assert.Equal(own.Lines, withdrawn.Lines);
        var after = await Kitchen.SellAsync(h, demo.Branch.Id, demo.Medium.Id);
        Assert.Equal((18_000L, 30_000L), (await Kitchen.ConsumedAsync(h, after.Id, demo.Beans.Id), await Kitchen.ConsumedAsync(h, after.Id, demo.Milk.Id)));
        settings = await h.SendAsync<RecipeHistoryView>(new GetBranchRecipe(demo.Branch.Id, subject));
        Assert.Equal((await h.SendAsync<RecipeView>(new GetRecipe(demo.Medium.Id))).Id, settings.Effective!.Id);
        Assert.Equal(ErrorCode.FailedPrecondition, await h.FailureAsync<RecipeView>(new WithdrawBranchRecipe(demo.Branch.Id, subject, own.Version)));

        // A later branch version is current again.
        var second = await h.SendAsync<RecipeView>(new PublishBranchRecipe(demo.Branch.Id, subject, [new(demo.Beans.Id, 22_000, EnteredUnit.Gram)]));
        Assert.Equal(2, second.Version);
        Assert.Equal(ErrorCode.ConcurrencyConflict, await h.FailureAsync<RecipeView>(new WithdrawBranchRecipe(demo.Branch.Id, subject, own.Version)));
        Assert.Equal(22_000, await Kitchen.ConsumedAsync(h, (await Kitchen.SellAsync(h, demo.Branch.Id, demo.Medium.Id)).Id, demo.Beans.Id));
    }

    [Fact]
    public async Task A_branch_recipe_needs_the_company_recipe_of_its_variant()
    {
        await using var h = await OperationsHost.StartAsync();
        var demo = await Demo.BuildAsync(h, listed: false);
        var category = await h.SendAsync<MenuCategoryView>(new CreateMenuCategory("Trà"));
        var tea = await h.SendAsync<MenuItemView>(new CreateMenuItem(category.Id, "Trà đào", [new("M", 30_000)]));
        Assert.Equal(ErrorCode.FailedPrecondition, await h.FailureAsync<RecipeView>(
            new PublishBranchRecipe(demo.Branch.Id, RecipeSubject.Variant(tea.Variants[0].Id), [new(demo.Beans.Id, 1_000, EnteredUnit.Gram)])));
        Assert.Equal(ErrorCode.FailedPrecondition, await h.FailureAsync<RecipeView>(
            new WithdrawBranchRecipe(demo.Branch.Id, RecipeSubject.Variant(demo.Medium.Id), 1)));
        Assert.Equal(ErrorCode.InvalidInput, await h.FailureAsync<RecipeView>(
            new PublishBranchRecipe(demo.Branch.Id, new RecipeSubject(demo.Medium.Id, Guid.NewGuid()), [new(demo.Beans.Id, 1_000, EnteredUnit.Gram)])));
        Assert.Equal(ErrorCode.NotFound, await h.FailureAsync<RecipeView>(
            new PublishModifierRecipe(Guid.NewGuid(), [new(demo.Beans.Id, 1_000, EnteredUnit.Gram)])));
    }

    [Fact]
    public async Task Branch_recipes_are_managed_at_their_branch_only()
    {
        // AC-US-POS-015-03; operations.recipes.manage may now be granted at a branch (plan 06.3, decision 7).
        await using var h = await OperationsHost.StartAsync();
        var a = await Demo.BuildAsync(h, listed: false, code: "QA");
        var b = await Demo.BuildAsync(h, listed: false, code: "QB");
        var managerA = await h.StaffAsync("bep.a", AccessScope.Branch(a.Branch.Id), OperationsPermissions.RecipesManage, OperationsPermissions.RecipesRead);

        await h.SendAsync<RecipeView>(new PublishBranchRecipe(a.Branch.Id, RecipeSubject.Variant(a.Medium.Id), [new(a.Beans.Id, 20_000, EnteredUnit.Gram)]), managerA);
        Assert.Equal(ErrorCode.PermissionDenied, await h.FailureAsync<RecipeView>(
            new PublishBranchRecipe(b.Branch.Id, RecipeSubject.Variant(b.Medium.Id), [new(b.Beans.Id, 20_000, EnteredUnit.Gram)]), managerA));
        Assert.Equal(ErrorCode.PermissionDenied, await h.FailureAsync<RecipeView>(
            new PublishRecipe(a.Medium.Id, [new(a.Beans.Id, 20_000, EnteredUnit.Gram)]), managerA));
        Assert.Equal(ErrorCode.PermissionDenied, await h.FailureAsync<RecipeHistoryView>(new GetBranchRecipe(b.Branch.Id, RecipeSubject.Variant(b.Medium.Id)), managerA));
        Assert.Single((await h.SendAsync<RecipeHistoryView>(new GetBranchRecipe(a.Branch.Id, RecipeSubject.Variant(a.Medium.Id)), managerA)).Versions);
        Assert.True(OperationsPermissions.Branchable(OperationsPermissions.RecipesManage));
    }
}
