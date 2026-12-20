using System.Text.Json;
using Vietstar.Application;
using Vietstar.Operations.Audit.Features;
using Vietstar.Operations.Inventory;
using Vietstar.Operations.Inventory.Features;
using Vietstar.Operations.Payments;
using Vietstar.Operations.Payments.Features;
using Vietstar.Operations.Sales;
using Vietstar.Operations.Sales.Features;
using Vietstar.Operations.Shifts;
using Vietstar.Operations.Shifts.Features;
using Vietstar.Operations.Tests.Support;
using Vietstar.SharedKernel;

namespace Vietstar.Operations.Tests;

/// <summary>The operational audit trail: what each record holds and who reads it (ADR 0015; US-POS-068; BR-POS-163).</summary>
public sealed class OperationalAuditTests
{
    private static Task<OperationalAuditPage> ListAsync(OperationsHost h, ListOperationalAudit query, Actor? actor = null) =>
        actor is null ? h.SendAsync<OperationalAuditPage>(query) : h.SendAsync<OperationalAuditPage>(query, actor);

    /// <summary>Two branches, each with a sale paid in cash and a stock receipt.</summary>
    private static async Task<(Demo A, Demo B)> TwoBranchesAsync(OperationsHost h)
    {
        var a = await Demo.BuildAsync(h, stocked: true, code: "Q1");
        var b = await Demo.BuildAsync(h, stocked: true, code: "Q3");
        foreach (var demo in new[] { a, b })
        {
            await h.SendAsync<ShiftView>(new OpenShift(demo.Branch.Id, 500_000));
            var order = await h.SendAsync<OrderView>(new CreateOrder(demo.Branch.Id, "Bàn 4"));
            order = await h.SendAsync<OrderView>(new AddOrderLine(order.Id, demo.Medium.Id, 2, "ít đá"));
            await h.SendAsync<PaymentView>(new CollectCashPayment(order.Id, 100_000));
        }
        return (a, b);
    }

    [Fact]
    public async Task Each_operation_records_its_branch_outcome_and_typed_detail()
    {
        await using var h = await OperationsHost.StartAsync();
        var (a, _) = await TwoBranchesAsync(h);

        var records = (await ListAsync(h, new ListOperationalAudit(a.Branch.Id, PageSize: 200))).Rows;
        Assert.All(records, r => Assert.Equal((a.Branch.Id, "succeeded"), (r.BranchId!.Value, r.Outcome)));
        Assert.All(records, r => Assert.Equal(h.AdminId.Value, r.ActorId));
        Assert.All(records, r => Assert.Equal("root.admin", r.ActorName));
        var payment = Assert.Single(records, r => r.Action == "operations.payment.cash_collected");
        var detail = JsonElement.Parse(payment.Detail!);
        Assert.Equal((58_000, 100_000, 42_000),
            (detail.GetProperty("amount").GetInt64(), detail.GetProperty("received").GetInt64(), detail.GetProperty("change").GetInt64()));
        var receipt = Assert.Single(records, r => r.Action == "operations.stock.received" && r.Detail!.Contains(a.Beans.Id.ToString("D"), StringComparison.Ordinal));
        Assert.Equal(a.Beans.Id, JsonElement.Parse(receipt.Detail!).GetProperty("ingredientId").GetGuid());
        Assert.Equal(500_000, JsonElement.Parse(Assert.Single(records, r => r.Action == "operations.shift.opened").Detail!).GetProperty("openingCash").GetInt64());
        // Company master data has no branch: it is in the trail only for Global readers (below).
        Assert.DoesNotContain(records, r => r.Action == "operations.ingredient.created");
    }

    [Fact]
    public async Task A_page_names_what_its_identifiers_point_to()
    {
        await using var h = await OperationsHost.StartAsync();
        var (a, _) = await TwoBranchesAsync(h);

        var page = await ListAsync(h, new ListOperationalAudit(a.Branch.Id, PageSize: 200));
        // The identifiers in a detail: the ingredient received, the size sold and the order paid.
        Assert.Equal(a.Beans.Name, page.Names[a.Beans.Id]);
        var line = Assert.Single(page.Rows, r => r.Action == "operations.order_line.added");
        var detail = JsonElement.Parse(line.Detail!);
        Assert.Equal($"{a.Coffee.Name} · M", page.Names[detail.GetProperty("variantId").GetGuid()]);
        Assert.Equal("Q1-0001", page.Names[detail.GetProperty("orderId").GetGuid()]);
        // The records' own resources: the order by its number, the line by the item sold.
        Assert.Equal("Q1-0001", page.Names[Assert.Single(page.Rows, r => r.Action == "operations.order.created").ResourceId]);
        Assert.Equal(page.Names[detail.GetProperty("variantId").GetGuid()], page.Names[line.ResourceId]);
        // A payment or a shift has no name; the screen shows the record's detail instead.
        Assert.DoesNotContain(Assert.Single(page.Rows, r => r.Action == "operations.shift.opened").ResourceId, page.Names.Keys);
        // The trail stores identifiers only: a rename shows in the names, not in the records.
        Assert.DoesNotContain(a.Beans.Name, string.Concat(page.Rows.Select(r => r.Detail)), StringComparison.Ordinal);
    }

    [Fact]
    public async Task The_trail_holds_no_free_text_typed_at_the_counter()
    {
        // BR-POS-163, ADR 0015 point 4: order labels, line notes, receipt references and notes stay in their own tables.
        await using var h = await OperationsHost.StartAsync();
        var (a, _) = await TwoBranchesAsync(h);
        await h.SendAsync<StockMovementView>(new ReceiveStock(a.Branch.Id, a.Milk.Id, 1_000, EnteredUnit.Millilitre, 30, h.Clock.UtcNow, "HĐ-0099", "giao trễ"));

        var text = await h.ScalarAsync<string>("SELECT coalesce(string_agg(coalesce(detail::text, '') || coalesce(note, ''), ' '), '') FROM audit_records");
        foreach (var typed in new[] { "Bàn 4", "ít đá", "HĐ-0099", "giao trễ", "@", "password", "token", "secret" })
        {
            Assert.DoesNotContain(typed, text, StringComparison.OrdinalIgnoreCase);
        }
    }

    [Fact]
    public async Task A_branch_reader_sees_its_branches_only()
    {
        // AC-US-POS-005-05, AC-US-POS-068-08.
        await using var h = await OperationsHost.StartAsync();
        var (a, b) = await TwoBranchesAsync(h);
        var manager = await h.StaffAsync("manager.q1", AccessScope.Branch(a.Branch.Id), OperationsPermissions.AuditRead);
        var nobody = await h.StaffAsync("nobody", AccessScope.Branch(a.Branch.Id), OperationsPermissions.OrdersRead);

        var own = (await ListAsync(h, new ListOperationalAudit(PageSize: 200), manager)).Rows;
        Assert.NotEmpty(own);
        Assert.All(own, r => Assert.Equal(a.Branch.Id, r.BranchId));
        Assert.Equal(own, (await ListAsync(h, new ListOperationalAudit(a.Branch.Id, PageSize: 200), manager)).Rows);
        Assert.Equal(ErrorCode.PermissionDenied, await h.FailureAsync<OperationalAuditPage>(new ListOperationalAudit(b.Branch.Id), manager));
        Assert.Equal(ErrorCode.PermissionDenied, await h.FailureAsync<OperationalAuditPage>(new ListOperationalAudit(Guid.CreateVersion7()), manager));
        Assert.Equal(ErrorCode.PermissionDenied, await h.FailureAsync<OperationalAuditPage>(new ListOperationalAudit(), nobody));

        // A Global reader sees both branches and the company records without a branch.
        var all = (await ListAsync(h, new ListOperationalAudit(PageSize: 200))).Rows;
        Assert.Contains(all, r => r.BranchId == b.Branch.Id);
        Assert.Contains(all, r => r.BranchId is null && r.Action == "operations.ingredient.created");
        // Identity records are not operational.
        Assert.All(all, r => Assert.StartsWith("operations.", r.ResourceType, StringComparison.Ordinal));
    }

    [Fact]
    public async Task A_page_token_carries_no_access()
    {
        // AC-US-POS-005-03: the caller's branches are applied to every page, whoever obtained the token.
        await using var h = await OperationsHost.StartAsync();
        var (a, b) = await TwoBranchesAsync(h);
        var manager = await h.StaffAsync("manager.q1", AccessScope.Branch(a.Branch.Id), OperationsPermissions.AuditRead);
        var first = await ListAsync(h, new ListOperationalAudit(PageSize: 1));
        Assert.Equal(b.Branch.Id, first.Rows[0].BranchId);

        var next = await ListAsync(h, new ListOperationalAudit(PageSize: 200, PageToken: first.NextPageToken!), manager);
        Assert.NotEmpty(next.Rows);
        Assert.All(next.Rows, r => Assert.Equal(a.Branch.Id, r.BranchId));
    }

    [Fact]
    public async Task Pages_follow_each_other_and_filters_bind_the_token()
    {
        await using var h = await OperationsHost.StartAsync();
        var (a, _) = await TwoBranchesAsync(h);
        var everything = (await ListAsync(h, new ListOperationalAudit(a.Branch.Id, PageSize: 200))).Rows;

        var seen = new List<OperationalAuditView>();
        var token = "";
        do
        {
            var page = await ListAsync(h, new ListOperationalAudit(a.Branch.Id, PageSize: 3, PageToken: token));
            seen.AddRange(page.Rows);
            token = page.NextPageToken ?? "";
            if (token.Length > 0)
            {
                // A token is bound to its filters.
                Assert.Equal(ErrorCode.InvalidInput, await h.FailureAsync<OperationalAuditPage>(new ListOperationalAudit(PageSize: 3, PageToken: token)));
            }
        }
        while (token.Length > 0);
        Assert.Equal(everything, seen);
        Assert.Equal(seen.OrderByDescending(r => r.OccurredAt).ThenByDescending(r => r.Id), seen);

        var orders = (await ListAsync(h, new ListOperationalAudit(a.Branch.Id, "operations.order.created"))).Rows;
        Assert.Equal("operations.order.created", Assert.Single(orders).Action);
        var today = BusinessDate.Of(h.Clock.UtcNow);
        Assert.Equal(everything, (await ListAsync(h, new ListOperationalAudit(a.Branch.Id, From: today, To: today, PageSize: 200))).Rows);
        Assert.Empty((await ListAsync(h, new ListOperationalAudit(a.Branch.Id, From: today.AddDays(1)))).Rows);
        Assert.Equal(ErrorCode.InvalidInput, await h.FailureAsync<OperationalAuditPage>(new ListOperationalAudit(From: today, To: today.AddDays(-1))));
        Assert.Equal(ErrorCode.InvalidInput, await h.FailureAsync<OperationalAuditPage>(new ListOperationalAudit(Action: "identity.user.created")));
    }
}
