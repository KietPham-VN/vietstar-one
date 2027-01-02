using System.Globalization;
using Vietstar.Application;
using Vietstar.Operations;
using Vietstar.Operations.Audit.Features;
using Vietstar.Operations.Branches;
using Vietstar.Operations.Inventory;
using Vietstar.Operations.Menu;
using Vietstar.Operations.Payments;
using Vietstar.Operations.Recipes;
using Vietstar.Operations.Reporting;
using Vietstar.Operations.Sales;
using Vietstar.Operations.Shifts;
using V1 = Vietstar.Operations.V1;

namespace Vietstar.Transport.Grpc.Operations;

/// <summary>
/// The operations module's views to and from <c>vietstar.operations.v1</c>. Quantities and costs stay scaled
/// integers end to end (ADR 0013); an unspecified enum, a malformed identifier or date is invalid input.
/// </summary>
internal static class OperationsMapping
{
    public static Guid Id(string value) => Conversions.Uuid(value);

    public static V1.OperationalAuditRecord AuditRecord(OperationalAuditView record) => new()
    {
        Id = record.Id.ToString(),
        OccurredAt = Conversions.ToTimestamp(record.OccurredAt),
        Action = record.Action,
        ResourceType = record.ResourceType,
        ResourceId = record.ResourceId.ToString(),
        BranchId = record.BranchId?.ToString() ?? string.Empty,
        ActorId = record.ActorId?.ToString() ?? string.Empty,
        ActorName = record.ActorName ?? string.Empty,
        Outcome = record.Outcome,
        ReasonCode = record.ReasonCode ?? string.Empty,
        Note = record.Note ?? string.Empty,
        DetailJson = record.Detail ?? string.Empty,
        CorrelationId = record.CorrelationId.ToString(),
    };

    public static DateOnly Date(string value) => Conversions.Date(value);

    public static string Date(DateOnly value) => value.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);

    public static AuditActorKind ActorKind(V1.OperationalActorKind kind) => kind switch
    {
        V1.OperationalActorKind.Unspecified => AuditActorKind.Any,
        V1.OperationalActorKind.User => AuditActorKind.User,
        V1.OperationalActorKind.System => AuditActorKind.System,
        V1.OperationalActorKind.Unknown => AuditActorKind.Unknown,
        _ => throw GrpcErrors.Invalid(),
    };

    public static long Milli(V1.Quantity? value) => value?.Milli ?? throw GrpcErrors.Invalid();

    public static V1.Quantity Quantity(long milli) => new() { Milli = milli };

    public static BaseUnit Unit(V1.BaseUnit value) => value switch
    {
        V1.BaseUnit.Gram => BaseUnit.Gram,
        V1.BaseUnit.Millilitre => BaseUnit.Millilitre,
        V1.BaseUnit.Piece => BaseUnit.Piece,
        _ => throw GrpcErrors.Invalid(),
    };

    public static V1.BaseUnit Unit(BaseUnit value) => value switch
    {
        BaseUnit.Gram => V1.BaseUnit.Gram,
        BaseUnit.Millilitre => V1.BaseUnit.Millilitre,
        _ => V1.BaseUnit.Piece,
    };

    public static EnteredUnit Entered(V1.EnteredUnit value) => value switch
    {
        V1.EnteredUnit.Gram => EnteredUnit.Gram,
        V1.EnteredUnit.Kilogram => EnteredUnit.Kilogram,
        V1.EnteredUnit.Millilitre => EnteredUnit.Millilitre,
        V1.EnteredUnit.Litre => EnteredUnit.Litre,
        V1.EnteredUnit.Piece => EnteredUnit.Piece,
        _ => throw GrpcErrors.Invalid(),
    };

    public static V1.EnteredUnit Entered(EnteredUnit? value) => value switch
    {
        EnteredUnit.Gram => V1.EnteredUnit.Gram,
        EnteredUnit.Kilogram => V1.EnteredUnit.Kilogram,
        EnteredUnit.Millilitre => V1.EnteredUnit.Millilitre,
        EnteredUnit.Litre => V1.EnteredUnit.Litre,
        EnteredUnit.Piece => V1.EnteredUnit.Piece,
        _ => V1.EnteredUnit.Unspecified,
    };

    public static IngredientKind Kind(V1.IngredientKind value) => value switch
    {
        V1.IngredientKind.Raw => IngredientKind.Raw,
        V1.IngredientKind.SemiFinished => IngredientKind.SemiFinished,
        _ => throw GrpcErrors.Invalid(),
    };

    public static V1.IngredientKind Kind(IngredientKind value) =>
        value == IngredientKind.SemiFinished ? V1.IngredientKind.SemiFinished : V1.IngredientKind.Raw;

    /// <summary>The service modes a recipe line names; none means every mode.</summary>
    public static ServiceModes Modes(IEnumerable<V1.ServiceMode> modes) =>
        modes.Aggregate(ServiceModes.None, (set, mode) => set | mode switch
        {
            V1.ServiceMode.DineIn => ServiceModes.DineIn,
            V1.ServiceMode.Takeaway => ServiceModes.Takeaway,
            V1.ServiceMode.Delivery => ServiceModes.Delivery,
            _ => throw GrpcErrors.Invalid(),
        }) is var set && set == ServiceModes.None ? ServiceModes.All : set;

    public static IEnumerable<V1.ServiceMode> Modes(ServiceModes modes) =>
        modes == ServiceModes.All
            ? []
            : new[] { (ServiceModes.DineIn, V1.ServiceMode.DineIn), (ServiceModes.Takeaway, V1.ServiceMode.Takeaway), (ServiceModes.Delivery, V1.ServiceMode.Delivery) }
                .Where(pair => modes.HasFlag(pair.Item1)).Select(pair => pair.Item2);

    public static string? MovementType(V1.StockMovementType value) => value switch
    {
        V1.StockMovementType.Unspecified => null,
        V1.StockMovementType.Receipt => StockMovementTypes.Receipt,
        V1.StockMovementType.SaleConsumption => StockMovementTypes.SaleConsumption,
        V1.StockMovementType.BatchConsumption => StockMovementTypes.BatchConsumption,
        V1.StockMovementType.BatchProduction => StockMovementTypes.BatchProduction,
        _ => throw GrpcErrors.Invalid(),
    };

    public static V1.LineStatus Status(string value) => value switch
    {
        "created" => V1.LineStatus.Created,
        "preparing" => V1.LineStatus.Preparing,
        "prepared" => V1.LineStatus.Prepared,
        "served" => V1.LineStatus.Served,
        _ => V1.LineStatus.Unspecified,
    };

    private static string Text(Guid? value) => value?.ToString() ?? string.Empty;

    public static V1.Branch Branch(BranchView b) => new()
    {
        Id = b.Id.ToString(),
        Code = b.Code,
        Name = b.Name,
        Address = b.Address,
        TimeZone = b.TimeZone,
        Active = b.Active,
        Version = b.Version,
    };

    public static V1.MenuCategory Category(MenuCategoryView c) =>
        new() { Id = c.Id.ToString(), Name = c.Name, Position = c.Position, Active = c.Active, Version = c.Version };

    public static V1.Table Table(TableView t) => new() { Id = t.Id.ToString(), BranchId = t.BranchId.ToString(), Code = t.Code, Active = t.Active, Version = t.Version };

    public static V1.ModifierGroup Group(ModifierGroupView g)
    {
        var group = new V1.ModifierGroup
        {
            Id = g.Id.ToString(),
            Name = g.Name,
            MinSelected = g.MinSelected,
            MaxSelected = g.MaxSelected,
            Active = g.Active,
            Version = g.Version,
        };
        group.Modifiers.AddRange(g.Modifiers.Select(m => new V1.Modifier { Id = m.Id.ToString(), Name = m.Name, PriceVnd = m.Price, Active = m.Active }));
        return group;
    }

    public static V1.BranchMenuSettings Settings(BranchMenuSettingsView s)
    {
        var settings = new V1.BranchMenuSettings { BranchId = s.BranchId.ToString() };
        settings.Items.AddRange(s.Items.Select(i => new V1.BranchListing { ItemId = i.ItemId.ToString(), SoldOut = i.SoldOut }));
        settings.Prices.AddRange(s.Prices.Select(p => new V1.BranchPrice { VariantId = p.VariantId.ToString(), PriceVnd = p.Price }));
        settings.SoldOutModifierIds.AddRange(s.SoldOutModifiers.Select(m => m.ToString()));
        return settings;
    }

    public static V1.MenuItem Item(MenuItemView i)
    {
        var item = new V1.MenuItem { Id = i.Id.ToString(), CategoryId = i.CategoryId.ToString(), Name = i.Name, Active = i.Active, Version = i.Version };
        item.Variants.AddRange(i.Variants.Select(v => new V1.Variant { Id = v.Id.ToString(), Name = v.Name, PriceVnd = v.Price, Active = v.Active }));
        item.ModifierGroupIds.AddRange(i.ModifierGroupIds.Select(g => g.ToString()));
        return item;
    }

    public static V1.BranchMenu BranchMenu(BranchMenuView m)
    {
        var menu = new V1.BranchMenu { BranchId = m.BranchId.ToString() };
        foreach (var c in m.Categories)
        {
            var category = new V1.BranchMenuCategory { CategoryId = c.CategoryId.ToString(), Name = c.Name };
            foreach (var i in c.Items)
            {
                var item = new V1.BranchMenuItem { ItemId = i.ItemId.ToString(), Name = i.Name, SoldOut = i.SoldOut };
                item.Variants.AddRange(i.Variants.Select(v => new V1.BranchMenuVariant { VariantId = v.VariantId.ToString(), Name = v.Name, PriceVnd = v.Price }));
                item.ModifierGroups.AddRange(i.ModifierGroups.Select(ModifierGroup));
                category.Items.Add(item);
            }
            menu.Categories.Add(category);
        }
        return menu;
    }

    public static V1.BranchMenuListing Listing(BranchMenuListingView l)
    {
        var listing = new V1.BranchMenuListing
        {
            ItemId = l.ItemId.ToString(),
            Name = l.Name,
            CategoryName = l.CategoryName,
            Active = l.Active,
            SoldOut = l.SoldOut,
        };
        foreach (var s in l.Sizes)
        {
            var size = new V1.BranchMenuListingSize { VariantId = s.VariantId.ToString(), Name = s.Name, Active = s.Active, DefaultPriceVnd = s.DefaultPrice };
            if (s.BranchPrice is { } price)
            {
                size.BranchPriceVnd = price;
            }
            listing.Sizes.Add(size);
        }
        return listing;
    }

    public static V1.BranchMenuModifierGroup ModifierGroup(BranchMenuModifierGroup g)
    {
        var group = new V1.BranchMenuModifierGroup { GroupId = g.GroupId.ToString(), Name = g.Name, MinSelected = g.MinSelected, MaxSelected = g.MaxSelected };
        group.Modifiers.AddRange(g.Modifiers.Select(m => new V1.BranchMenuModifier { ModifierId = m.ModifierId.ToString(), Name = m.Name, PriceVnd = m.Price, SoldOut = m.SoldOut }));
        return group;
    }

    public static V1.Ingredient Ingredient(IngredientView i)
    {
        var ingredient = new V1.Ingredient { Id = i.Id.ToString(), Name = i.Name, BaseUnit = Unit(i.BaseUnit), Active = i.Active, Version = i.Version, Kind = Kind(i.Kind) };
        ingredient.PackUnits.AddRange(i.PackUnits.Select(u => new V1.PackUnit { Id = u.Id.ToString(), Name = u.Name, Factor = Quantity(u.FactorMilli), Active = u.Active }));
        return ingredient;
    }

    public static V1.StockMovement Movement(StockMovementView m) => new()
    {
        Id = m.Id.ToString(),
        BranchId = m.BranchId.ToString(),
        IngredientId = m.IngredientId.ToString(),
        Type = m.Type switch
        {
            StockMovementTypes.Receipt => V1.StockMovementType.Receipt,
            StockMovementTypes.BatchConsumption => V1.StockMovementType.BatchConsumption,
            StockMovementTypes.BatchProduction => V1.StockMovementType.BatchProduction,
            _ => V1.StockMovementType.SaleConsumption,
        },
        Quantity = Quantity(m.QuantityMilli),
        BalanceAfter = Quantity(m.BalanceAfterMilli),
        EnteredQuantity = m.EnteredQuantityMilli is { } entered ? Quantity(entered) : null,
        EnteredUnit = Entered(m.EnteredUnit),
        UnitCost = m.UnitCostMicro is { } cost ? new V1.UnitCost { MicroVnd = cost } : null,
        SourceType = m.SourceType,
        SourceId = m.SourceId.ToString(),
        SourceLineId = Text(m.SourceLineId),
        RecipeId = Text(m.RecipeId),
        OccurredAt = Conversions.ToTimestamp(m.OccurredAt),
        RecordedAt = Conversions.ToTimestamp(m.RecordedAt),
        ActorId = m.ActorId.ToString(),
        Reference = m.Reference ?? string.Empty,
        Note = m.Note ?? string.Empty,
        PackUnitId = Text(m.PackUnitId),
        PackFactor = m.PackFactorMilli is { } factor ? Quantity(factor) : null,
    };

    public static V1.StockBalance Balance(StockBalanceView b) => new()
    {
        IngredientId = b.IngredientId.ToString(),
        IngredientName = b.IngredientName,
        BaseUnit = Unit(b.BaseUnit),
        Quantity = Quantity(b.QuantityMilli),
        Negative = b.Negative,
    };

    public static V1.Recipe Recipe(RecipeView r)
    {
        var recipe = new V1.Recipe
        {
            Id = r.Id.ToString(),
            VariantId = Text(r.VariantId),
            ModifierId = Text(r.ModifierId),
            BranchId = Text(r.BranchId),
            Version = r.Version,
            PublishedAt = Conversions.ToTimestamp(r.PublishedAt),
            WithdrawnAt = r.WithdrawnAt is { } withdrawn ? Conversions.ToTimestamp(withdrawn) : null,
        };
        foreach (var l in r.Lines)
        {
            var line = new V1.RecipeLine { IngredientId = l.IngredientId.ToString(), IngredientName = l.IngredientName, BaseUnit = Unit(l.BaseUnit), Quantity = Quantity(l.QuantityMilli) };
            line.ServiceModes.AddRange(Modes(l.Modes));
            recipe.Lines.Add(line);
        }
        return recipe;
    }

    public static V1.Shift Shift(ShiftView s)
    {
        var shift = new V1.Shift
        {
            Id = s.Id.ToString(),
            BranchId = s.BranchId.ToString(),
            BusinessDate = Date(s.BusinessDate),
            OpenedAt = Conversions.ToTimestamp(s.OpenedAt),
            OpenedBy = s.OpenedBy.ToString(),
            OpeningCashVnd = s.OpeningCash,
            CashSalesVnd = s.CashSales,
            ExpectedCashVnd = s.ExpectedCash,
            Version = s.Version,
        };
        shift.ParticipantIds.AddRange(s.Participants.Select(p => p.ToString()));
        return shift;
    }

    public static V1.Order Order(OrderView o)
    {
        var order = new V1.Order
        {
            Id = o.Id.ToString(),
            BranchId = o.BranchId.ToString(),
            Number = o.Number,
            BusinessDate = Date(o.BusinessDate),
            Ticket = o.Ticket,
            ServiceMode = V1.ServiceMode.Takeaway,
            Label = o.Label ?? string.Empty,
            PaymentStatus = o.PaymentStatus == "paid" ? V1.PaymentStatus.Paid : V1.PaymentStatus.Unpaid,
            FulfillmentStatus = Status(o.FulfillmentStatus),
            TotalVnd = o.Total,
            ShiftId = o.ShiftId.ToString(),
            CreatedBy = o.CreatedBy.ToString(),
            CreatedAt = Conversions.ToTimestamp(o.CreatedAt),
            Version = o.Version,
        };
        order.Lines.AddRange(o.Lines.Select(OrderLine));
        return order;
    }

    private static V1.OrderLine OrderLine(OrderLineView l)
    {
        var line = new V1.OrderLine
        {
            Id = l.Id.ToString(),
            LineNo = l.LineNo,
            VariantId = l.VariantId.ToString(),
            ItemName = l.ItemName,
            VariantName = l.VariantName,
            UnitPriceVnd = l.UnitPrice,
            Quantity = l.Quantity,
            AmountVnd = l.Amount,
            Note = l.Note ?? string.Empty,
            Status = Status(l.Status),
            RecipeId = Text(l.RecipeId),
            PreparationStartedAt = Conversions.ToTimestamp(l.PreparationStartedAt),
            PreparationStartedBy = Text(l.PreparationStartedBy),
            PreparedAt = Conversions.ToTimestamp(l.PreparedAt),
            PreparedBy = Text(l.PreparedBy),
            ServedAt = Conversions.ToTimestamp(l.ServedAt),
            ServedBy = Text(l.ServedBy),
            Version = l.Version,
        };
        line.Modifiers.AddRange(l.Modifiers.Select(m => new V1.OrderLineModifier { ModifierId = m.ModifierId.ToString(), Name = m.Name, PriceVnd = m.Price }));
        return line;
    }

    public static V1.Payment Payment(PaymentView p) => new()
    {
        Id = p.Id.ToString(),
        OrderId = p.OrderId.ToString(),
        BranchId = p.BranchId.ToString(),
        Method = p.Method,
        AmountVnd = p.Amount,
        ReceivedVnd = p.Received,
        ChangeVnd = p.Change,
        ShiftId = p.ShiftId.ToString(),
        CashierId = p.CashierId.ToString(),
        BusinessDate = Date(p.BusinessDate),
        SucceededAt = Conversions.ToTimestamp(p.SucceededAt),
    };

    public static V1.DailyFigures Figures(DailyFigures f)
    {
        var figures = new V1.DailyFigures
        {
            BranchId = f.BranchId.ToString(),
            BusinessDate = Date(f.BusinessDate),
            OrdersBooked = f.OrdersBooked,
            BookedValueVnd = f.BookedValue,
            GrossSalesVnd = f.GrossSales,
            CashCollectionsVnd = f.CashCollections,
            PrepaymentsNotServedVnd = f.PrepaymentsNotServed,
            UnpaidServedSalesVnd = f.UnpaidServedSales,
        };
        if (f.ExpectedDrawerCash is { } drawer)
        {
            figures.ExpectedDrawerCashVnd = drawer;
        }
        figures.Bookings.AddRange(f.Bookings.Select(b => new V1.BookedOrder
        {
            OrderId = b.OrderId.ToString(),
            Number = b.Number,
            Ticket = b.Ticket,
            TotalVnd = b.Total,
            CreatedAt = Conversions.ToTimestamp(b.CreatedAt),
        }));
        figures.ServedLines.AddRange(f.ServedLines.Select(Line));
        figures.Collections.AddRange(f.Collections.Select(c => new V1.CollectedPayment
        {
            PaymentId = c.PaymentId.ToString(),
            OrderId = c.OrderId.ToString(),
            OrderNumber = c.OrderNumber,
            Method = c.Method,
            AmountVnd = c.Amount,
            SucceededAt = Conversions.ToTimestamp(c.SucceededAt),
        }));
        figures.PrepaidOpenLines.AddRange(f.PrepaidOpenLines.Select(Line));
        figures.UnpaidServedLines.AddRange(f.UnpaidServedLines.Select(Line));
        figures.DrawerEntries.AddRange(f.DrawerEntries.Select(e => new V1.DrawerEntry
        {
            EntryId = e.EntryId.ToString(),
            Type = e.Type,
            AmountVnd = e.Amount,
            PaymentId = Text(e.PaymentId),
            RecordedAt = Conversions.ToTimestamp(e.RecordedAt),
        }));
        figures.StockBalances.AddRange(f.StockBalances.Select(Balance));
        return figures;
    }

    private static V1.FigureLine Line(FigureLine l) => new()
    {
        LineId = l.LineId.ToString(),
        OrderId = l.OrderId.ToString(),
        OrderNumber = l.OrderNumber,
        ItemName = l.ItemName,
        VariantName = l.VariantName,
        Quantity = l.Quantity,
        AmountVnd = l.Amount,
        Status = Status(l.Status),
    };
}
