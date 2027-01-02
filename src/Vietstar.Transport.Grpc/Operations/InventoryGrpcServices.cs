using Grpc.Core;
using Mediator;
using Vietstar.Operations.Inventory;
using Vietstar.Operations.Inventory.Features;
using Vietstar.Operations.Recipes;
using Vietstar.Operations.Recipes.Features;
using static Vietstar.Transport.Grpc.Operations.OperationsMapping;
using V1 = Vietstar.Operations.V1;

namespace Vietstar.Transport.Grpc.Operations;

/// <summary>Ingredients, pack units and branch stock (US-POS-011, 012, 018).</summary>
public sealed class InventoryGrpcService(CallerAuthenticator auth, ISender sender) : V1.InventoryService.InventoryServiceBase
{
    public override async Task<V1.CreateIngredientResponse> CreateIngredient(V1.CreateIngredientRequest request, ServerCallContext context)
    {
        await auth.CallerAsync(context, Csrf.Required);
        var ingredient = await sender.Send(new CreateIngredient(request.Name, Unit(request.BaseUnit), Conversions.NonEmpty(request.IdempotencyKey),
            request.Kind == V1.IngredientKind.Unspecified ? IngredientKind.Raw : Kind(request.Kind)), context.CancellationToken);
        return new() { Ingredient = Ingredient(ingredient) };
    }

    public override async Task<V1.ListIngredientsResponse> ListIngredients(V1.ListIngredientsRequest request, ServerCallContext context)
    {
        await auth.CallerAsync(context, Csrf.Required);
        var page = await sender.Send(new ListIngredients(Conversions.PageSize(request.PageSize), request.PageToken, request.Sort), context.CancellationToken);
        OperationsGrpcExtensions.NoStore(context);
        var response = new V1.ListIngredientsResponse { NextPageToken = page.NextPageToken ?? string.Empty };
        response.Ingredients.AddRange(page.Rows.Select(Ingredient));
        return response;
    }

    public override async Task<V1.UpdateIngredientResponse> UpdateIngredient(V1.UpdateIngredientRequest request, ServerCallContext context)
    {
        await auth.CallerAsync(context, Csrf.Required);
        var ingredient = await sender.Send(new UpdateIngredient(Id(request.IngredientId), request.Name, Kind(request.Kind), Unit(request.BaseUnit),
            request.ExpectedVersion, Conversions.NonEmpty(request.IdempotencyKey)), context.CancellationToken);
        return new() { Ingredient = Ingredient(ingredient) };
    }

    public override async Task<V1.SetIngredientActiveResponse> SetIngredientActive(V1.SetIngredientActiveRequest request, ServerCallContext context)
    {
        await auth.CallerAsync(context, Csrf.Required);
        var ingredient = await sender.Send(new SetIngredientActive(Id(request.IngredientId), request.Active, request.ExpectedVersion,
            Conversions.NonEmpty(request.IdempotencyKey)), context.CancellationToken);
        return new() { Ingredient = Ingredient(ingredient) };
    }

    public override async Task<V1.SetIngredientPackUnitsResponse> SetIngredientPackUnits(V1.SetIngredientPackUnitsRequest request, ServerCallContext context)
    {
        await auth.CallerAsync(context, Csrf.Required);
        var ingredient = await sender.Send(new SetIngredientPackUnits(Id(request.IngredientId),
            [.. request.PackUnits.Select(u => new PackUnitChange(Conversions.OptionalUuid(u.Id), u.Name, Milli(u.Factor), u.Active))],
            request.ExpectedVersion, Conversions.NonEmpty(request.IdempotencyKey)), context.CancellationToken);
        return new() { Ingredient = Ingredient(ingredient) };
    }

    public override async Task<V1.GetIngredientUseResponse> GetIngredientUse(V1.GetIngredientUseRequest request, ServerCallContext context)
    {
        await auth.CallerAsync(context, Csrf.Required);
        var use = await sender.Send(new GetIngredientUse(Id(request.IngredientId)), context.CancellationToken);
        OperationsGrpcExtensions.NoStore(context);
        return new() { Used = use.Used, CurrentRecipes = { use.CurrentRecipes } };
    }

    public override async Task<V1.ReceiveStockResponse> ReceiveStock(V1.ReceiveStockRequest request, ServerCallContext context)
    {
        await auth.CallerAsync(context, Csrf.Required);
        var movement = await sender.Send(new ReceiveStock(
            Id(request.BranchId), Id(request.IngredientId), Milli(request.Quantity), Entered(request.Unit),
            request.UnitCost?.MicroVnd ?? throw GrpcErrors.Invalid(), Conversions.FromTimestamp(request.ReceivedAt) ?? throw GrpcErrors.Invalid(),
            Conversions.NonEmpty(request.Reference), Conversions.NonEmpty(request.Note), Conversions.NonEmpty(request.IdempotencyKey),
            Conversions.OptionalUuid(request.PackUnitId)), context.CancellationToken);
        return new() { Movement = Movement(movement) };
    }

    public override async Task<V1.RecordCoffeeBatchResponse> RecordCoffeeBatch(V1.RecordCoffeeBatchRequest request, ServerCallContext context)
    {
        await auth.CallerAsync(context, Csrf.Required);
        var batch = await sender.Send(new RecordCoffeeBatch(
            Id(request.BranchId), Id(request.GroundsId), Milli(request.Grounds), Id(request.BrewedCoffeeId),
            Milli(request.BrewedCoffee), request.IdempotencyKey), context.CancellationToken);
        return new() { BatchId = batch.ToString("D") };
    }

    public override async Task<V1.ListStockBalancesResponse> ListStockBalances(V1.ListStockBalancesRequest request, ServerCallContext context)
    {
        await auth.CallerAsync(context, Csrf.Required);
        var balances = await sender.Send(new ListStockBalances(Id(request.BranchId)), context.CancellationToken);
        OperationsGrpcExtensions.NoStore(context);
        var response = new V1.ListStockBalancesResponse();
        response.Balances.AddRange(balances.Select(Balance));
        return response;
    }

    public override async Task<V1.ListStockMovementsResponse> ListStockMovements(V1.ListStockMovementsRequest request, ServerCallContext context)
    {
        await auth.CallerAsync(context, Csrf.Required);
        var size = Conversions.PageSize(request.PageSize);
        var page = await sender.Send(new ListStockMovements(
            Id(request.BranchId), Id(request.IngredientId), MovementType(request.Type), Conversions.FromTimestamp(request.From),
            Conversions.FromTimestamp(request.To), size == 0 ? 50 : size, Conversions.OptionalUuid(request.PageToken), request.OldestFirst), context.CancellationToken);
        OperationsGrpcExtensions.NoStore(context);
        var response = new V1.ListStockMovementsResponse { NextPageToken = page.Next?.ToString() ?? string.Empty };
        response.Movements.AddRange(page.Movements.Select(Movement));
        return response;
    }
}

/// <summary>Company and branch recipes and their versions (US-POS-013 to 016).</summary>
public sealed class RecipeGrpcService(CallerAuthenticator auth, ISender sender) : V1.RecipeService.RecipeServiceBase
{
    public override async Task<V1.PublishRecipeResponse> PublishRecipe(V1.PublishRecipeRequest request, ServerCallContext context)
    {
        await auth.CallerAsync(context, Csrf.Required);
        var recipe = await sender.Send(new PublishRecipe(Id(request.VariantId),
            Lines(request.Lines),
            Conversions.NonEmpty(request.IdempotencyKey)), context.CancellationToken);
        return new() { Recipe = Recipe(recipe) };
    }

    public override async Task<V1.GetRecipeResponse> GetRecipe(V1.GetRecipeRequest request, ServerCallContext context)
    {
        await auth.CallerAsync(context, Csrf.Required);
        var recipe = await sender.Send(new GetRecipe(Id(request.VariantId)), context.CancellationToken);
        OperationsGrpcExtensions.NoStore(context);
        return new() { Recipe = Recipe(recipe) };
    }

    public override async Task<V1.PublishModifierRecipeResponse> PublishModifierRecipe(V1.PublishModifierRecipeRequest request, ServerCallContext context)
    {
        await auth.CallerAsync(context, Csrf.Required);
        var recipe = await sender.Send(new PublishModifierRecipe(Id(request.ModifierId), Lines(request.Lines), Conversions.NonEmpty(request.IdempotencyKey)),
            context.CancellationToken);
        return new() { Recipe = Recipe(recipe) };
    }

    public override async Task<V1.PublishBranchRecipeResponse> PublishBranchRecipe(V1.PublishBranchRecipeRequest request, ServerCallContext context)
    {
        await auth.CallerAsync(context, Csrf.Required);
        var recipe = await sender.Send(new PublishBranchRecipe(Id(request.BranchId), Subject(request.Subject), Lines(request.Lines),
            Conversions.NonEmpty(request.IdempotencyKey)), context.CancellationToken);
        return new() { Recipe = Recipe(recipe) };
    }

    public override async Task<V1.WithdrawBranchRecipeResponse> WithdrawBranchRecipe(V1.WithdrawBranchRecipeRequest request, ServerCallContext context)
    {
        await auth.CallerAsync(context, Csrf.Required);
        var recipe = await sender.Send(new WithdrawBranchRecipe(Id(request.BranchId), Subject(request.Subject), request.ExpectedVersion,
            Conversions.NonEmpty(request.IdempotencyKey)), context.CancellationToken);
        return new() { Recipe = Recipe(recipe) };
    }

    public override async Task<V1.GetRecipeHistoryResponse> GetRecipeHistory(V1.GetRecipeHistoryRequest request, ServerCallContext context)
    {
        await auth.CallerAsync(context, Csrf.Required);
        var history = await sender.Send(new GetRecipeHistory(Subject(request.Subject)), context.CancellationToken);
        OperationsGrpcExtensions.NoStore(context);
        var response = new V1.GetRecipeHistoryResponse { Effective = history.Effective is { } effective ? Recipe(effective) : null };
        response.Versions.AddRange(history.Versions.Select(Recipe));
        return response;
    }

    public override async Task<V1.GetBranchRecipeResponse> GetBranchRecipe(V1.GetBranchRecipeRequest request, ServerCallContext context)
    {
        await auth.CallerAsync(context, Csrf.Required);
        var history = await sender.Send(new GetBranchRecipe(Id(request.BranchId), Subject(request.Subject)), context.CancellationToken);
        OperationsGrpcExtensions.NoStore(context);
        var response = new V1.GetBranchRecipeResponse { Effective = history.Effective is { } effective ? Recipe(effective) : null };
        response.Versions.AddRange(history.Versions.Select(Recipe));
        return response;
    }

    private static List<RecipeLineInput> Lines(IEnumerable<V1.RecipeLineInput> lines) =>
        [.. lines.Select(l => new RecipeLineInput(Id(l.IngredientId), Milli(l.Quantity), Entered(l.Unit), Modes(l.ServiceModes)))];

    private static RecipeSubject Subject(V1.RecipeSubject? subject) => subject?.SubjectCase switch
    {
        V1.RecipeSubject.SubjectOneofCase.VariantId => RecipeSubject.Variant(Id(subject.VariantId)),
        V1.RecipeSubject.SubjectOneofCase.ModifierId => RecipeSubject.Modifier(Id(subject.ModifierId)),
        _ => throw GrpcErrors.Invalid(),
    };
}
