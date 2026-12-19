using System.Text;
using Vietstar.Operations.Menu;
using Vietstar.Operations.Menu.Features;
using Vietstar.Operations.Sales;
using Vietstar.Operations.Sales.Features;
using Vietstar.Operations.Shifts;
using Vietstar.Operations.Shifts.Features;
using Vietstar.Operations.Tests.Support;
using Vietstar.SharedKernel;

namespace Vietstar.Operations.Tests;

/// <summary>Modifier groups, their attachment to items and lines with modifiers (US-POS-008, BR-POS-017, 019).</summary>
public sealed class ModifierTests
{
    private sealed record Setup(Demo Demo, ModifierGroupView Toppings, ModifierGroupView Ice, OrderView Order)
    {
        public Guid Pearls => Toppings.Modifiers.Single(m => m.Name == "Trân châu").Id;
        public Guid Jelly => Toppings.Modifiers.Single(m => m.Name == "Thạch").Id;
        public Guid LessIce => Ice.Modifiers.Single(m => m.Name == "Ít đá").Id;
        public Guid NoIce => Ice.Modifiers.Single(m => m.Name == "Không đá").Id;
    }

    /// <summary>"Topping" 0 to 3 and "Đá" exactly 1, both offered with the demo coffee, and an open takeaway order.</summary>
    private static async Task<Setup> SetupAsync(OperationsHost h)
    {
        var demo = await Demo.BuildAsync(h);
        var toppings = await h.SendAsync<ModifierGroupView>(new CreateModifierGroup("Topping", 0, 3, [new("Trân châu", 7_000), new("Thạch", 5_000)]));
        var ice = await h.SendAsync<ModifierGroupView>(new CreateModifierGroup("Đá", 1, 1, [new("Ít đá", 0), new("Không đá", 0)]));
        await h.SendAsync<MenuItemView>(new SetItemModifierGroups(demo.Coffee.Id, [toppings.Id, ice.Id], demo.Coffee.Version));
        await h.SendAsync<ShiftView>(new OpenShift(demo.Branch.Id, 0));
        var order = await h.SendAsync<OrderView>(new CreateOrder(demo.Branch.Id, null));
        return new Setup(demo, toppings, ice, order);
    }

    [Fact]
    public async Task An_attached_group_is_offered_and_a_line_with_modifiers_is_priced_and_stored()
    {
        // AC-US-POS-008-01, BR-POS-017.
        await using var h = await OperationsHost.StartAsync();
        var s = await SetupAsync(h);

        var menu = await h.SendAsync<BranchMenuView>(new GetBranchMenu(s.Demo.Branch.Id));
        var item = menu.Categories.Single().Items.Single();
        Assert.Equal(["Topping", "Đá"], item.ModifierGroups.Select(g => g.Name));
        Assert.Equal((0, 3), (item.ModifierGroups[0].MinSelected, item.ModifierGroups[0].MaxSelected));
        Assert.Equal([7_000L, 5_000L], item.ModifierGroups[0].Modifiers.Select(m => m.Price));

        var order = await h.SendAsync<OrderView>(new AddOrderLine(s.Order.Id, s.Demo.Medium.Id, 2, null, Modifiers: [s.Pearls, s.LessIce]));
        var line = Assert.Single(order.Lines);
        Assert.Equal(36_000, line.UnitPrice);
        Assert.Equal(72_000, line.Amount);
        Assert.Equal(72_000, order.Total);
        Assert.Equal([("Trân châu", 7_000L), ("Ít đá", 0L)], line.Modifiers.Select(m => (m.Name, m.Price)));
    }

    [Fact]
    public async Task Group_limits_are_enforced()
    {
        // AC-US-POS-008-02 and 008-03.
        await using var h = await OperationsHost.StartAsync();
        var s = await SetupAsync(h);

        Assert.Equal(ErrorCode.InvalidInput, await h.FailureAsync<OrderView>(new AddOrderLine(s.Order.Id, s.Demo.Medium.Id, 1, null, Modifiers: [s.LessIce, s.NoIce])));
        Assert.Equal(ErrorCode.InvalidInput, await h.FailureAsync<OrderView>(new AddOrderLine(s.Order.Id, s.Demo.Medium.Id, 1, null, Modifiers: [s.Pearls])));
        Assert.Equal(ErrorCode.InvalidInput, await h.FailureAsync<OrderView>(new AddOrderLine(s.Order.Id, s.Demo.Medium.Id, 1, null)));
        // A modifier of a group the item does not offer, or the same modifier twice.
        var other = await h.SendAsync<ModifierGroupView>(new CreateModifierGroup("Sốt", 0, 1, [new("Sô cô la", 3_000)]));
        Assert.Equal(ErrorCode.InvalidInput, await h.FailureAsync<OrderView>(
            new AddOrderLine(s.Order.Id, s.Demo.Medium.Id, 1, null, Modifiers: [s.LessIce, other.Modifiers[0].Id])));
        Assert.Equal(ErrorCode.InvalidInput, await h.FailureAsync<OrderView>(
            new AddOrderLine(s.Order.Id, s.Demo.Medium.Id, 1, null, Modifiers: [s.LessIce, s.Pearls, s.Pearls])));
        Assert.Empty((await h.SendAsync<OrderView>(new GetOrder(s.Order.Id))).Lines);
    }

    [Fact]
    public async Task A_deactivated_modifier_is_not_offered_and_past_lines_keep_it()
    {
        // AC-US-POS-008-04.
        await using var h = await OperationsHost.StartAsync();
        var s = await SetupAsync(h);
        var order = await h.SendAsync<OrderView>(new AddOrderLine(s.Order.Id, s.Demo.Medium.Id, 1, null, Modifiers: [s.Pearls, s.LessIce]));

        var changed = await h.SendAsync<ModifierGroupView>(new UpdateModifierGroup(s.Toppings.Id, "Topping", 0, 3,
            [new(s.Pearls, "Trân châu", 8_000, false), new(s.Jelly, "Thạch", 5_000, true)], s.Toppings.Version));
        Assert.False(changed.Modifiers.Single(m => m.Id == s.Pearls).Active);

        var item = (await h.SendAsync<BranchMenuView>(new GetBranchMenu(s.Demo.Branch.Id))).Categories.Single().Items.Single();
        Assert.Equal(["Thạch"], item.ModifierGroups[0].Modifiers.Select(m => m.Name));
        Assert.Equal(ErrorCode.InvalidInput, await h.FailureAsync<OrderView>(new AddOrderLine(s.Order.Id, s.Demo.Medium.Id, 1, null, Modifiers: [s.Pearls, s.LessIce])));
        var past = (await h.SendAsync<OrderView>(new GetOrder(order.Id))).Lines.Single();
        Assert.Equal([("Trân châu", 7_000L), ("Ít đá", 0L)], past.Modifiers.Select(m => (m.Name, m.Price)));
        // The price change is audited before and after (BR-POS-021).
        Assert.Equal(1, await h.CountAsync("SELECT count(*) FROM audit_records WHERE action = 'operations.modifier.updated' AND resource_id = $1", s.Pearls));
    }

    [Fact]
    public async Task A_deactivated_group_is_not_offered()
    {
        await using var h = await OperationsHost.StartAsync();
        var s = await SetupAsync(h);
        await h.SendAsync<ModifierGroupView>(new SetModifierGroupActive(s.Ice.Id, false, s.Ice.Version));

        var item = (await h.SendAsync<BranchMenuView>(new GetBranchMenu(s.Demo.Branch.Id))).Categories.Single().Items.Single();
        Assert.Equal(["Topping"], item.ModifierGroups.Select(g => g.Name));
        // The minimum of an inactive group no longer applies.
        var order = await h.SendAsync<OrderView>(new AddOrderLine(s.Order.Id, s.Demo.Medium.Id, 1, null));
        Assert.Empty(order.Lines.Single().Modifiers);
    }

    [Fact]
    public async Task Group_definitions_are_validated()
    {
        await using var h = await OperationsHost.StartAsync();
        Assert.Equal(ErrorCode.InvalidInput, await h.FailureAsync<ModifierGroupView>(new CreateModifierGroup("A", 2, 1, [new("x", 0), new("y", 0)])));
        Assert.Equal(ErrorCode.InvalidInput, await h.FailureAsync<ModifierGroupView>(new CreateModifierGroup("A", 0, 0, [new("x", 0)])));
        Assert.Equal(ErrorCode.InvalidInput, await h.FailureAsync<ModifierGroupView>(new CreateModifierGroup("A", 0, 1, [])));
        Assert.Equal(ErrorCode.InvalidInput, await h.FailureAsync<ModifierGroupView>(new CreateModifierGroup("A", 0, 1, [new("x", -1)])));
        Assert.Equal(ErrorCode.InvalidInput, await h.FailureAsync<ModifierGroupView>(new CreateModifierGroup("A", 0, 2, [new("x", 0), new("x", 1)])));
        // The minimum cannot exceed the active modifiers.
        Assert.Equal(ErrorCode.InvalidInput, await h.FailureAsync<ModifierGroupView>(new CreateModifierGroup("A", 2, 2, [new("x", 0)])));
        await h.SendAsync<ModifierGroupView>(new CreateModifierGroup("A", 0, 1, [new("x", 0)]));
        Assert.Equal(ErrorCode.Conflict, await h.FailureAsync<ModifierGroupView>(new CreateModifierGroup("A", 0, 1, [new("y", 0)])));
    }

    [Fact]
    public async Task The_company_menu_lists_groups_and_their_attachments()
    {
        await using var h = await OperationsHost.StartAsync();
        var s = await SetupAsync(h);
        var menu = await h.SendAsync<MenuView>(new GetMenu());
        Assert.Equal(["Topping", "Đá"], menu.ModifierGroups.Select(g => g.Name));
        Assert.Equal([s.Toppings.Id, s.Ice.Id], menu.Items.Single().ModifierGroupIds);
        Assert.Equal(ErrorCode.NotFound, await h.FailureAsync<MenuItemView>(
            new SetItemModifierGroups(s.Demo.Coffee.Id, [Guid.NewGuid()], menu.Items.Single().Version)));
    }

    [Fact]
    public void A_line_without_modifiers_keeps_its_06_1_canonical_form()
    {
        // Stored command receipts keep their fingerprints (AGENTS.md, persistence).
        var order = Guid.Parse("0193f1a4-0000-7000-8000-000000000001");
        var variant = Guid.Parse("0193f1a4-0000-7000-8000-000000000002");
        Assert.Equal($"[\"{order:D}\",\"{variant:D}\",2,\"\"]", Encoding.UTF8.GetString(new AddOrderLine(order, variant, 2, null).CanonicalRequest()));
        Assert.Equal($"[\"{order:D}\",\"{variant:D}\",2,\"\"]", Encoding.UTF8.GetString(new AddOrderLine(order, variant, 2, null, Modifiers: []).CanonicalRequest()));
        Assert.NotEqual(new AddOrderLine(order, variant, 2, null).CanonicalRequest(),
            new AddOrderLine(order, variant, 2, null, Modifiers: [variant]).CanonicalRequest());
    }
}
