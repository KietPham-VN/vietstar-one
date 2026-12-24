using Vietstar.Application;
using Vietstar.Operations.Audit.Features;
using Vietstar.Operations.Inventory;
using Vietstar.Operations.Inventory.Features;
using Vietstar.Operations.Sales;
using Vietstar.Operations.Sales.Features;
using Vietstar.Operations.Shifts;
using Vietstar.Operations.Shifts.Features;
using Vietstar.Operations.Tests.Support;
using Vietstar.SharedKernel;

namespace Vietstar.Operations.Tests;

/// <summary>The orders and filters of the ingredient, stock movement and operational audit lists (issues #101 and #108).</summary>
public sealed class ListOrderTests
{
    [Fact]
    public async Task Ingredients_sort_by_vietnamese_name_and_by_kind_across_pages()
    {
        await using var h = await OperationsHost.StartAsync();
        (string Name, IngredientKind Kind)[] added =
            [("Đường", IngredientKind.Raw), ("Dâu", IngredientKind.Raw), ("Ấm", IngredientKind.SemiFinished), ("An", IngredientKind.Raw), ("Cốt trà", IngredientKind.SemiFinished)];
        foreach (var (name, kind) in added)
        {
            await h.SendAsync<IngredientView>(new CreateIngredient(name, BaseUnit.Gram, null, kind));
        }
        async Task<List<string>> List(string sort)
        {
            var rows = new List<string>();
            var token = string.Empty;
            do
            {
                var page = await h.SendAsync<Page<IngredientView>>(new ListIngredients(2, token, sort));
                rows.AddRange(page.Rows.Select(i => i.Name));
                token = page.NextPageToken ?? string.Empty;
            }
            while (token.Length > 0);
            return rows;
        }

        Assert.Equal(["An", "Ấm", "Cốt trà", "Dâu", "Đường"], await List("name"));
        Assert.Equal(["Đường", "Dâu", "Cốt trà", "Ấm", "An"], await List("-name"));
        Assert.Equal(["An", "Dâu", "Đường", "Ấm", "Cốt trà"], await List("kind"));
        Assert.Equal(["Ấm", "Cốt trà", "An", "Dâu", "Đường"], await List("-kind"));

        var token = (await h.SendAsync<Page<IngredientView>>(new ListIngredients(2, Sort: "name"))).NextPageToken!;
        Assert.Equal(ErrorCode.InvalidInput, await h.FailureAsync<Page<IngredientView>>(new ListIngredients(2, token)));
        Assert.Equal(ErrorCode.InvalidInput, await h.FailureAsync<Page<IngredientView>>(new ListIngredients(2, token, "kind")));
        Assert.Equal(ErrorCode.InvalidInput, await h.FailureAsync<Page<IngredientView>>(new ListIngredients(2, Sort: "base_unit")));
    }

    [Fact]
    public async Task Movements_sort_by_the_time_they_happened_with_equal_times_across_pages()
    {
        await using var h = await OperationsHost.StartAsync();
        var demo = await Demo.BuildAsync(h, listed: false);
        var now = h.Clock.UtcNow;
        // Recorded in this order; the third is a receipt from an hour earlier, and the others share their time.
        foreach (var (reference, at) in new[] { ("PN-1", now), ("PN-2", now), ("PN-3", now.AddHours(-1)), ("PN-4", now), ("PN-5", now) })
        {
            await h.SendAsync<StockMovementView>(new ReceiveStock(demo.Branch.Id, demo.Beans.Id, 1_000, EnteredUnit.Gram, 0, at, reference, null));
        }
        async Task<List<string?>> List(bool oldest)
        {
            var rows = new List<string?>();
            Guid? after = null;
            do
            {
                var page = await h.SendAsync<StockMovementPage>(new ListStockMovements(demo.Branch.Id, demo.Beans.Id, PageSize: 2, After: after, OldestFirst: oldest));
                rows.AddRange(page.Movements.Select(m => m.Reference));
                after = page.Next;
            }
            while (after is not null);
            return rows;
        }

        Assert.Equal(["PN-5", "PN-4", "PN-2", "PN-1", "PN-3"], await List(oldest: false));
        Assert.Equal(["PN-3", "PN-1", "PN-2", "PN-4", "PN-5"], await List(oldest: true));
        // The widest period a caller can send.
        Assert.Equal(5, (await h.SendAsync<StockMovementPage>(new ListStockMovements(
            demo.Branch.Id, demo.Beans.Id, From: DateTimeOffset.MinValue, To: DateTimeOffset.MaxValue))).Movements.Count);
        // A token of another ingredient's movements is refused.
        var milk = await h.SendAsync<StockMovementView>(new ReceiveStock(demo.Branch.Id, demo.Milk.Id, 1_000, EnteredUnit.Millilitre, 0, now, null, null));
        Assert.Equal(ErrorCode.InvalidInput, await h.FailureAsync<StockMovementPage>(new ListStockMovements(demo.Branch.Id, demo.Beans.Id, After: milk.Id)));
    }

    [Fact]
    public async Task Audit_filters_combine_across_pages_and_never_widen_the_branches()
    {
        await using var h = await OperationsHost.StartAsync();
        var a = await Demo.BuildAsync(h, stocked: true, code: "Q1");
        var b = await Demo.BuildAsync(h, stocked: true, code: "Q3");
        foreach (var demo in new[] { a, b })
        {
            await h.SendAsync<ShiftView>(new OpenShift(demo.Branch.Id, 500_000));
            for (var i = 0; i < 3; i++)
            {
                var order = await h.SendAsync<OrderView>(new CreateOrder(demo.Branch.Id, null));
                await h.SendAsync<OrderView>(new AddOrderLine(order.Id, demo.Medium.Id, 1, null));
            }
        }
        var manager = await h.StaffAsync("manager.q1", AccessScope.Branch(a.Branch.Id), OperationsPermissions.AuditRead);
        async Task<List<OperationalAuditView>> List(ListOperationalAudit query, Actor? actor = null)
        {
            var rows = new List<OperationalAuditView>();
            var token = string.Empty;
            do
            {
                var page = await h.SendAsync<OperationalAuditPage>(query with { PageSize = 2, PageToken = token }, actor ?? h.Admin);
                rows.AddRange(page.Rows);
                token = page.NextPageToken ?? string.Empty;
            }
            while (token.Length > 0);
            Assert.Equal(rows.Count, rows.Select(r => r.Id).Distinct().Count());
            return rows;
        }

        var orders = await List(new ListOperationalAudit(Action: "operations.order.created", Actor: "root", Outcome: "succeeded"));
        Assert.Equal(6, orders.Count);
        Assert.Equal(orders.Select(r => r.Id).Reverse(), (await List(new ListOperationalAudit(Action: "operations.order.created", OldestFirst: true))).Select(r => r.Id));

        // A keyword: a resource's name, an order's number, an action's code or its name on the screen, an identifier.
        Assert.All(await List(new ListOperationalAudit(Search: "CÀ PHÊ SỮA đá q1", ResourceType: "operations.order_line")), r => Assert.Equal(a.Branch.Id, r.BranchId));
        Assert.Equal("operations.order.created", Assert.Single(await List(new ListOperationalAudit(Search: "q3-0002"))).Action);
        Assert.Equal(2, (await List(new ListOperationalAudit(Search: "shift.opened"))).Count);
        Assert.Equal(2, (await List(new ListOperationalAudit(Search: "mở ca", SearchActions: ["operations.shift.opened"]))).Count);
        Assert.Equal(orders[0].Id, Assert.Single(await List(new ListOperationalAudit(Search: orders[0].ResourceId.ToString()))).Id);
        Assert.Equal(orders[0].Id, Assert.Single(await List(new ListOperationalAudit(ResourceId: orders[0].ResourceId))).Id);
        Assert.Empty(await List(new ListOperationalAudit(Search: "%")));

        // Who: nobody unknown, no system record, everything by a user.
        Assert.Empty(await List(new ListOperationalAudit(ActorKind: AuditActorKind.Unknown)));
        Assert.Empty(await List(new ListOperationalAudit(ActorKind: AuditActorKind.System)));
        Assert.NotEmpty(await List(new ListOperationalAudit(ActorKind: AuditActorKind.User)));
        Assert.Empty(await List(new ListOperationalAudit(Outcome: "denied")));

        // Another branch's order, asked for by name, number and identifier.
        foreach (var query in new[]
        {
            new ListOperationalAudit(Search: "q3-0002"), new ListOperationalAudit(ResourceId: orders[0].ResourceId),
            new ListOperationalAudit(Search: b.Branch.Id.ToString()),
        })
        {
            Assert.Empty(await List(query, manager));
        }
        Assert.All(await List(new ListOperationalAudit(Actor: "root"), manager), r => Assert.Equal(a.Branch.Id, r.BranchId));

        Assert.Equal(6, (await List(new ListOperationalAudit(Action: "operations.order.created", From: BusinessDate.First, To: BusinessDate.Last))).Count);
        Assert.Equal(ErrorCode.InvalidInput, await h.FailureAsync<OperationalAuditPage>(new ListOperationalAudit(From: DateOnly.MinValue)));
        Assert.Equal(ErrorCode.InvalidInput, await h.FailureAsync<OperationalAuditPage>(new ListOperationalAudit(To: DateOnly.MaxValue)));
        Assert.Equal(ErrorCode.InvalidInput, await h.FailureAsync<OperationalAuditPage>(new ListOperationalAudit(Outcome: "maybe")));
        Assert.Equal(ErrorCode.InvalidInput, await h.FailureAsync<OperationalAuditPage>(new ListOperationalAudit(ResourceType: "identity.user")));
        Assert.Equal(ErrorCode.InvalidInput, await h.FailureAsync<OperationalAuditPage>(new ListOperationalAudit(Search: new string('a', 101))));
        var first = await h.SendAsync<OperationalAuditPage>(new ListOperationalAudit(PageSize: 1, Actor: "root"));
        Assert.Equal(ErrorCode.InvalidInput, await h.FailureAsync<OperationalAuditPage>(new ListOperationalAudit(PageSize: 1, PageToken: first.NextPageToken!, Actor: "manager")));
    }
}
