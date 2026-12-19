using Vietstar.Operations.Sales;
using Vietstar.Operations.Sales.Features;
using Vietstar.Operations.Shifts;
using Vietstar.Operations.Shifts.Features;

namespace Vietstar.Operations.Tests.Support;

/// <summary>Sells and prepares lines, and reads what their preparation consumed.</summary>
public static class Kitchen
{
    /// <summary>Opens a shift at the branch when none is open and returns a new takeaway order.</summary>
    public static async Task<OrderView> OrderAsync(OperationsHost h, Guid branch)
    {
        if (await h.CountAsync("SELECT count(*) FROM operations_shifts WHERE branch_id = $1 AND status = 'open'", branch) == 0)
        {
            await h.SendAsync<ShiftView>(new OpenShift(branch, 0));
        }
        return await h.SendAsync<OrderView>(new CreateOrder(branch, null));
    }

    /// <summary>Adds a line to the order and returns it.</summary>
    public static async Task<OrderLineView> LineAsync(OperationsHost h, Guid order, Guid variant, int quantity = 1, IReadOnlyList<Guid>? modifiers = null)
    {
        var view = await h.SendAsync<OrderView>(new AddOrderLine(order, variant, quantity, null, Modifiers: modifiers));
        return view.Lines[^1];
    }

    /// <summary>Starts preparing the line and returns it.</summary>
    public static async Task<OrderLineView> PrepareAsync(OperationsHost h, Guid line)
    {
        var view = await h.SendAsync<OrderView>(new StartLinePreparation(line));
        return view.Lines.Single(l => l.Id == line);
    }

    /// <summary>A new takeaway line of the variant, prepared.</summary>
    public static async Task<OrderLineView> SellAsync(OperationsHost h, Guid branch, Guid variant, int quantity = 1, IReadOnlyList<Guid>? modifiers = null)
    {
        var order = await OrderAsync(h, branch);
        var line = await LineAsync(h, order.Id, variant, quantity, modifiers);
        return await PrepareAsync(h, line.Id);
    }

    /// <summary>What the line's preparation took of the ingredient, in thousandths of its base unit (positive).</summary>
    public static Task<long> ConsumedAsync(OperationsHost h, Guid line, Guid ingredient) => h.ScalarAsync<long>(
        "SELECT COALESCE(-sum(quantity) * 1000, 0)::bigint FROM operations_stock_movements WHERE source_line_id = $1 AND ingredient_id = $2", line, ingredient);

    /// <summary>The recipes the line's movements of the ingredient name, in order.</summary>
    public static async Task<List<Guid>> RecipesAsync(OperationsHost h, Guid line, Guid ingredient)
    {
        var text = await h.ScalarAsync<string>(
            "SELECT COALESCE(string_agg(recipe_id::text, ',' ORDER BY recipe_id), '') FROM operations_stock_movements WHERE source_line_id = $1 AND ingredient_id = $2",
            line, ingredient);
        return [.. text.Split(',', StringSplitOptions.RemoveEmptyEntries).Select(Guid.Parse)];
    }
}
