using Bogus;
using Vietstar.Operations.Branches;
using Vietstar.Operations.Branches.Features;
using Vietstar.Operations.Inventory;
using Vietstar.Operations.Inventory.Features;
using Vietstar.Operations.Menu;
using Vietstar.Operations.Menu.Features;
using Vietstar.Operations.Payments;
using Vietstar.Operations.Payments.Features;
using Vietstar.Operations.Recipes;
using Vietstar.Operations.Recipes.Features;
using Vietstar.Operations.Sales;
using Vietstar.Operations.Sales.Features;
using Vietstar.Operations.Shifts;
using Vietstar.Operations.Shifts.Features;

namespace Vietstar.Operations.Tests.Support;

/// <summary>How far a synthetic order line gets.</summary>
public enum Progress
{
    Ordered,
    Preparing,
    Prepared,
    Served,
}

public sealed record SyntheticIngredient(string Name, EnteredUnit Unit, long ReceivedMilli);

/// <summary>What one portion takes of an ingredient, in thousandths of the ingredient's base unit.</summary>
public sealed record SyntheticUse(int Ingredient, long Milli);

/// <summary>Something sold at a price with a recipe: a size of an item, or a modifier.</summary>
public sealed record SyntheticProduct(string Name, long Price, IReadOnlyList<SyntheticUse> Recipe);

public sealed record SyntheticLine(int Product, IReadOnlyList<int> Modifiers, int Quantity, Progress Progress);

public sealed record SyntheticOrder(IReadOnlyList<SyntheticLine> Lines, bool Paid);

/// <summary>
/// A made-up day of one branch: its menu, recipes, stock receipts, orders and payments. The plan is data only and
/// follows from its seed, so a failing day is repeated by its number; <see cref="RunAsync"/> performs it through the
/// module's own commands, and the expected figures are computed here from the plan, not by the application.
/// </summary>
public sealed record SyntheticDay(
    int Seed, string Address, long OpeningCash, IReadOnlyList<SyntheticIngredient> Ingredients, IReadOnlyList<SyntheticProduct> Sizes,
    IReadOnlyList<SyntheticProduct> Modifiers, IReadOnlyList<SyntheticOrder> Orders)
{
    private const int OrderCount = 15;

    public static SyntheticDay Create(int seed)
    {
        // Its own randomizer: Bogus' global seed would be shared with tests that run beside this one.
        var fake = new Faker("vi") { Random = new Randomizer(seed) };
        var ingredients = fake.Make(fake.Random.Int(3, 6), i => new SyntheticIngredient(
            $"{fake.Commerce.ProductMaterial()} {i}", fake.Random.Enum<EnteredUnit>(), fake.Random.Long(1, 20_000_000)));
        var sizes = fake.Make(fake.Random.Int(1, 4), i => Product(fake, ingredients.Count, $"Size {i}", 200_000));
        var modifiers = fake.Make(fake.Random.Int(1, 3), i => Product(fake, ingredients.Count, $"Modifier {i}", 20_000));
        var orders = fake.Make(OrderCount, () => new SyntheticOrder(
            [.. fake.Make(fake.Random.Int(1, 4), () => new SyntheticLine(
                fake.Random.Int(0, sizes.Count - 1), [.. fake.Random.ListItems([.. Enumerable.Range(0, modifiers.Count)], fake.Random.Int(0, modifiers.Count))],
                fake.Random.Int(1, 9), fake.Random.Enum<Progress>()))],
            fake.Random.Bool(0.7f)));
        return new SyntheticDay(seed, fake.Address.StreetAddress(), fake.Random.Long(0, 2_000) * 1_000, [.. ingredients], [.. sizes], [.. modifiers], [.. orders]);
    }

    private static SyntheticProduct Product(Faker fake, int ingredients, string name, int maxPrice) => new(
        name, fake.Random.Int(0, maxPrice / 1_000) * 1_000L,
        [.. fake.Random.ListItems([.. Enumerable.Range(0, ingredients)], fake.Random.Int(1, ingredients))
            .Select(ingredient => new SyntheticUse(ingredient, fake.Random.Long(1, 300_000)))]);

    public long Amount(SyntheticLine line) => (Sizes[line.Product].Price + line.Modifiers.Sum(m => Modifiers[m].Price)) * line.Quantity;

    public long Total(SyntheticOrder order) => order.Lines.Sum(Amount);

    /// <summary>What was received of the ingredient less what the lines whose preparation started took, in thousandths of its base unit.</summary>
    public long Balance(int ingredient)
    {
        var balance = (long)(Ingredients[ingredient].ReceivedMilli * Ingredients[ingredient].Unit.Factor());
        foreach (var line in Orders.SelectMany(static o => o.Lines).Where(static l => l.Progress != Progress.Ordered))
        {
            foreach (var product in line.Modifiers.Select(m => Modifiers[m]).Append(Sizes[line.Product]))
            {
                balance -= line.Quantity * product.Recipe.Where(use => use.Ingredient == ingredient).Sum(static use => use.Milli);
            }
        }
        return balance;
    }

    /// <summary>Performs the day at a new branch; returns the branch and the ingredients' identifiers in the plan's order.</summary>
    public async Task<(Guid Branch, IReadOnlyList<Guid> Ingredients)> RunAsync(OperationsHost h)
    {
        var branch = (await h.SendAsync<BranchView>(new CreateBranch($"S{Seed}", $"Synthetic {Seed}", Address))).Id;
        var ingredients = new List<Guid>();
        foreach (var ingredient in Ingredients)
        {
            var created = await h.SendAsync<IngredientView>(new CreateIngredient(ingredient.Name, ingredient.Unit.Base()));
            await h.SendAsync<StockMovementView>(new ReceiveStock(branch, created.Id, ingredient.ReceivedMilli, ingredient.Unit, 0, h.Clock.UtcNow, null, null));
            ingredients.Add(created.Id);
        }
        var (sizes, modifiers) = await BuildMenuAsync(h, branch, ingredients);
        await h.SendAsync<ShiftView>(new OpenShift(branch, OpeningCash));
        foreach (var order in Orders)
        {
            await PlaceAsync(h, branch, order, sizes, modifiers);
        }
        return (branch, ingredients);
    }

    private async Task<(Guid[] Sizes, Guid[] Modifiers)> BuildMenuAsync(OperationsHost h, Guid branch, List<Guid> ingredients)
    {
        var category = await h.SendAsync<MenuCategoryView>(new CreateMenuCategory("Synthetic"));
        var item = await h.SendAsync<MenuItemView>(new CreateMenuItem(category.Id, "Synthetic", [.. Sizes.Select(static s => new VariantInput(s.Name, s.Price))]));
        var group = await h.SendAsync<ModifierGroupView>(
            new CreateModifierGroup("Synthetic", 0, Modifiers.Count, [.. Modifiers.Select(static m => new ModifierInput(m.Name, m.Price))]));
        await h.SendAsync<MenuItemView>(new SetItemModifierGroups(item.Id, [group.Id], item.Version));
        Guid[] sizes = [.. Sizes.Select(s => item.Variants.Single(v => v.Name == s.Name).Id)];
        Guid[] modifiers = [.. Modifiers.Select(m => group.Modifiers.Single(v => v.Name == m.Name).Id)];
        foreach (var (size, id) in Sizes.Zip(sizes))
        {
            await h.SendAsync<RecipeView>(new PublishRecipe(id, Lines(size)));
        }
        foreach (var (modifier, id) in Modifiers.Zip(modifiers))
        {
            await h.SendAsync<RecipeView>(new PublishModifierRecipe(id, Lines(modifier)));
        }
        await h.SendAsync<BranchMenuView>(new ListBranchMenuItem(branch, item.Id));
        return (sizes, modifiers);

        RecipeLineInput[] Lines(SyntheticProduct product) =>
            [.. product.Recipe.Select(use => new RecipeLineInput(ingredients[use.Ingredient], use.Milli, BaseEntry(Ingredients[use.Ingredient].Unit)))];
    }

    private static EnteredUnit BaseEntry(EnteredUnit unit) => unit switch
    {
        EnteredUnit.Kilogram => EnteredUnit.Gram,
        EnteredUnit.Litre => EnteredUnit.Millilitre,
        _ => unit,
    };

    private async Task PlaceAsync(OperationsHost h, Guid branch, SyntheticOrder plan, Guid[] sizes, Guid[] modifiers)
    {
        var order = await h.SendAsync<OrderView>(new CreateOrder(branch, null));
        foreach (var line in plan.Lines)
        {
            order = await h.SendAsync<OrderView>(
                new AddOrderLine(order.Id, sizes[line.Product], line.Quantity, null, Modifiers: [.. line.Modifiers.Select(m => modifiers[m])]));
        }
        if (plan.Paid)
        {
            await h.SendAsync<PaymentView>(new CollectCashPayment(order.Id, Total(plan)));
        }
        foreach (var (line, id) in plan.Lines.Zip(order.Lines.Select(static l => l.Id)))
        {
            if (line.Progress >= Progress.Preparing)
            {
                await h.SendAsync<OrderView>(new StartLinePreparation(id));
            }
            if (line.Progress >= Progress.Prepared)
            {
                await h.SendAsync<OrderView>(new MarkLinePrepared(id));
            }
            if (line.Progress == Progress.Served)
            {
                await h.SendAsync<OrderView>(new MarkLineServed(id));
            }
        }
    }
}
