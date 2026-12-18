using Vietstar.Operations.Branches;
using Vietstar.Operations.Branches.Features;
using Vietstar.Operations.Inventory;
using Vietstar.Operations.Inventory.Features;
using Vietstar.Operations.Menu;
using Vietstar.Operations.Menu.Features;
using Vietstar.Operations.Recipes;
using Vietstar.Operations.Recipes.Features;

namespace Vietstar.Operations.Tests.Support;

/// <summary>The demonstration data of roadmap section 9.2, built through the module's own commands.</summary>
public sealed record Demo(
    BranchView Branch,
    MenuItemView Coffee,
    IngredientView Beans,
    IngredientView Milk,
    IngredientView Ice,
    IngredientView Cup)
{
    public VariantView Medium => Coffee.Variants.Single(v => v.Name == "M");
    public VariantView Large => Coffee.Variants.Single(v => v.Name == "L");

    /// <summary>
    /// Branch Q1; "Cà phê sữa đá" in M at 29,000 and L at 35,000; four ingredients; the M recipe of AC-US-POS-013-01
    /// (18 g beans, 30 ml condensed milk, 150 g ice, 1 cup) and an L recipe; with <paramref name="listed"/> the item is
    /// listed at the branch; with <paramref name="stocked"/> 5 kg of beans are received.
    /// </summary>
    public static async Task<Demo> BuildAsync(OperationsHost h, bool listed = true, bool stocked = false, string code = "Q1")
    {
        var branch = await h.SendAsync<BranchView>(new CreateBranch(code, $"Vietstar {code}", "12 Lê Lợi, Quận 1"));
        var category = await h.SendAsync<MenuCategoryView>(new CreateMenuCategory($"Cà phê {code}"));
        var coffee = await h.SendAsync<MenuItemView>(new CreateMenuItem(category.Id, $"Cà phê sữa đá {code}", [new("M", 29_000), new("L", 35_000)]));
        var beans = await h.SendAsync<IngredientView>(new CreateIngredient($"Cà phê hạt {code}", BaseUnit.Gram));
        var milk = await h.SendAsync<IngredientView>(new CreateIngredient($"Sữa đặc {code}", BaseUnit.Millilitre));
        var ice = await h.SendAsync<IngredientView>(new CreateIngredient($"Đá viên {code}", BaseUnit.Gram));
        var cup = await h.SendAsync<IngredientView>(new CreateIngredient($"Ly nhựa {code}", BaseUnit.Piece));
        var demo = new Demo(branch, coffee, beans, milk, ice, cup);
        await h.SendAsync<RecipeView>(new PublishRecipe(demo.Medium.Id,
        [
            new(beans.Id, 18_000, EnteredUnit.Gram),
            new(milk.Id, 30_000, EnteredUnit.Millilitre),
            new(ice.Id, 150_000, EnteredUnit.Gram),
            new(cup.Id, 1_000, EnteredUnit.Piece),
        ]));
        await h.SendAsync<RecipeView>(new PublishRecipe(demo.Large.Id,
        [
            new(beans.Id, 25_000, EnteredUnit.Gram),
            new(milk.Id, 40_000, EnteredUnit.Millilitre),
            new(ice.Id, 200_000, EnteredUnit.Gram),
            new(cup.Id, 1_000, EnteredUnit.Piece),
        ]));
        if (listed)
        {
            await h.SendAsync<BranchMenuView>(new ListBranchMenuItem(branch.Id, coffee.Id));
        }
        if (stocked)
        {
            await h.SendAsync<StockMovementView>(new ReceiveStock(branch.Id, beans.Id, 5_000, EnteredUnit.Kilogram, 250_000_000_000,
                h.Clock.UtcNow.AddMinutes(-5), "PN-001", null));
        }
        return demo;
    }
}
