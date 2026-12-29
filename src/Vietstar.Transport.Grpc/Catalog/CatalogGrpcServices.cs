using Grpc.Core;
using Mediator;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Routing;
using Microsoft.Extensions.DependencyInjection;
using Vietstar.Catalog.Domain;
using Vietstar.Catalog.Features.ChangeProductStatus;
using Vietstar.Catalog.Features.CreateProduct;
using Vietstar.Catalog.Features.EraseLead;
using Vietstar.Catalog.Features.GetLeadConsent;
using Vietstar.Catalog.Features.GetProduct;
using Vietstar.Catalog.Features.GetPublishedProduct;
using Vietstar.Catalog.Features.GetSiteContact;
using Vietstar.Catalog.Features.ListLeads;
using Vietstar.Catalog.Features.ListProducts;
using Vietstar.Catalog.Features.ListPublishedProducts;
using Vietstar.Catalog.Features.ReorderProductImages;
using Vietstar.Catalog.Features.SubmitLead;
using Vietstar.Catalog.Features.UpdateLead;
using Vietstar.Catalog.Features.UpdateProduct;
using Vietstar.Catalog.Features.UpdateProductImage;
using Vietstar.Catalog.Features.UpdateSiteContact;
using Vietstar.Catalog.Media;
using V1 = Vietstar.Catalog.V1;

namespace Vietstar.Transport.Grpc.Catalog;

/// <summary>
/// The public storefront catalog: published products, contact details and the contact form. No session; the form is
/// limited per client address before it reaches the module.
/// </summary>
public sealed class PublicCatalogGrpcService(CallerAuthenticator auth, ISender sender, LeadSubmissionLimiter leads)
    : V1.PublicCatalogService.PublicCatalogServiceBase
{
    public override async Task<V1.ListPublishedProductsResponse> ListPublishedProducts(V1.ListPublishedProductsRequest request, ServerCallContext context)
    {
        auth.Anonymous(context);
        var page = await sender.Send(new ListPublishedProducts(
            CatalogMapping.PageSizeOr(request.PageSize, global::Vietstar.Catalog.Features.ListPublishedProducts.ListPublishedProducts.DefaultPageSize),
            Conversions.NonEmpty(request.PageToken),
            CatalogMapping.Category(request.Category),
            CatalogMapping.Condition(request.Condition),
            request.Search), context.CancellationToken);
        var response = new V1.ListPublishedProductsResponse { NextPageToken = page.NextCursor ?? string.Empty };
        response.Products.AddRange(page.Products.Select(CatalogMapping.Summary));
        return response;
    }

    public override async Task<V1.GetPublishedProductResponse> GetPublishedProduct(V1.GetPublishedProductRequest request, ServerCallContext context)
    {
        auth.Anonymous(context);
        var product = await sender.Send(new GetPublishedProduct(request.Slug), context.CancellationToken);
        return new V1.GetPublishedProductResponse { Product = CatalogMapping.Product(product) };
    }

    public override async Task<V1.GetSiteContactResponse> GetSiteContact(V1.GetSiteContactRequest request, ServerCallContext context)
    {
        auth.Anonymous(context);
        var contact = await sender.Send(new GetSiteContact(), context.CancellationToken);
        return new V1.GetSiteContactResponse { Contact = CatalogMapping.Contact(contact) };
    }

    public override async Task<V1.GetLeadConsentResponse> GetLeadConsent(V1.GetLeadConsentRequest request, ServerCallContext context)
    {
        auth.Anonymous(context);
        var consent = await sender.Send(new GetLeadConsent(), context.CancellationToken);
        return new V1.GetLeadConsentResponse { Consent = new V1.LeadConsent { Version = consent.Version, Text = consent.Text } };
    }

    public override async Task<V1.SubmitLeadResponse> SubmitLead(V1.SubmitLeadRequest request, ServerCallContext context)
    {
        auth.Anonymous(context);
        leads.Admit(context);
        await sender.Send(new SubmitLead(
            new LeadInput(request.Name, request.Phone, request.Note),
            CatalogMapping.Source(request.Source),
            request.ConsentVersion,
            request.Consent,
            request.Website), context.CancellationToken);
        return new V1.SubmitLeadResponse();
    }
}

/// <summary>Staff product management and photographs. Every call needs a session; the module authorizes each.</summary>
public sealed class ProductGrpcService(CallerAuthenticator auth, ISender sender, ProductImages images)
    : V1.ProductService.ProductServiceBase
{
    public const int StaffPageSize = 25;

    public override async Task<V1.ListProductsResponse> ListProducts(V1.ListProductsRequest request, ServerCallContext context)
    {
        await auth.CallerAsync(context, Csrf.Required);
        var page = await sender.Send(new ListProducts(
            CatalogMapping.PageSizeOr(request.PageSize, StaffPageSize),
            Conversions.NonEmpty(request.PageToken),
            CatalogMapping.Status(request.Status),
            CatalogMapping.Category(request.Category),
            Condition: null,
            request.Search,
            request.Sort), context.CancellationToken);
        NoStore(context);
        var response = new V1.ListProductsResponse { NextPageToken = page.NextCursor ?? string.Empty };
        response.Products.AddRange(page.Products.Select(CatalogMapping.Summary));
        return response;
    }

    public override async Task<V1.GetProductResponse> GetProduct(V1.GetProductRequest request, ServerCallContext context)
    {
        await auth.CallerAsync(context, Csrf.Required);
        var product = await sender.Send(new GetProduct(CatalogMapping.Id(request.ProductId)), context.CancellationToken);
        NoStore(context);
        return new V1.GetProductResponse { Product = CatalogMapping.Product(product) };
    }

    public override async Task<V1.CreateProductResponse> CreateProduct(V1.CreateProductRequest request, ServerCallContext context)
    {
        await auth.CallerAsync(context, Csrf.Required);
        var product = await sender.Send(
            new CreateProduct(CatalogMapping.Input(request.Fields), Conversions.NonEmpty(request.IdempotencyKey)), context.CancellationToken);
        return new V1.CreateProductResponse { Product = CatalogMapping.Product(product) };
    }

    public override async Task<V1.UpdateProductResponse> UpdateProduct(V1.UpdateProductRequest request, ServerCallContext context)
    {
        await auth.CallerAsync(context, Csrf.Required);
        var product = await sender.Send(
            new UpdateProduct(CatalogMapping.Id(request.ProductId), request.ExpectedVersion, CatalogMapping.Input(request.Fields)),
            context.CancellationToken);
        return new V1.UpdateProductResponse { Product = CatalogMapping.Product(product) };
    }

    public override async Task<V1.PublishProductResponse> PublishProduct(V1.PublishProductRequest request, ServerCallContext context) =>
        new() { Product = await ChangeAsync(context, request.ProductId, request.ExpectedVersion, Transition.Publish) };

    public override async Task<V1.UnpublishProductResponse> UnpublishProduct(V1.UnpublishProductRequest request, ServerCallContext context) =>
        new() { Product = await ChangeAsync(context, request.ProductId, request.ExpectedVersion, Transition.Unpublish) };

    public override async Task<V1.ArchiveProductResponse> ArchiveProduct(V1.ArchiveProductRequest request, ServerCallContext context) =>
        new() { Product = await ChangeAsync(context, request.ProductId, request.ExpectedVersion, Transition.Archive) };

    public override async Task<V1.RestoreProductResponse> RestoreProduct(V1.RestoreProductRequest request, ServerCallContext context) =>
        new() { Product = await ChangeAsync(context, request.ProductId, request.ExpectedVersion, Transition.Restore) };

    public override async Task<V1.UploadProductImageResponse> UploadProductImage(V1.UploadProductImageRequest request, ServerCallContext context)
    {
        await auth.CallerAsync(context, Csrf.Required);
        var uploaded = await images.UploadAsync(
            CatalogMapping.Id(request.ProductId),
            request.ExpectedVersion,
            // The message's own buffer, read in place: a copy would be a second array of up to 10 MiB.
            request.Content.Memory,
            request.AltText,
            Conversions.NonEmpty(request.IdempotencyKey),
            context.CancellationToken);
        return new V1.UploadProductImageResponse { Product = CatalogMapping.Product(uploaded.Product), ImageId = uploaded.ImageId.ToString() };
    }

    public override async Task<V1.UpdateProductImageResponse> UpdateProductImage(V1.UpdateProductImageRequest request, ServerCallContext context)
    {
        await auth.CallerAsync(context, Csrf.Required);
        var product = await sender.Send(
            new UpdateProductImage(CatalogMapping.Id(request.ProductId), request.ExpectedVersion, CatalogMapping.Id(request.ImageId), request.AltText),
            context.CancellationToken);
        return new V1.UpdateProductImageResponse { Product = CatalogMapping.Product(product) };
    }

    public override async Task<V1.ReorderProductImagesResponse> ReorderProductImages(V1.ReorderProductImagesRequest request, ServerCallContext context)
    {
        await auth.CallerAsync(context, Csrf.Required);
        var order = request.ImageIds.Select(CatalogMapping.Id).ToList();
        var product = await sender.Send(
            new ReorderProductImages(CatalogMapping.Id(request.ProductId), request.ExpectedVersion, order), context.CancellationToken);
        return new V1.ReorderProductImagesResponse { Product = CatalogMapping.Product(product) };
    }

    public override async Task<V1.DeleteProductImageResponse> DeleteProductImage(V1.DeleteProductImageRequest request, ServerCallContext context)
    {
        await auth.CallerAsync(context, Csrf.Required);
        var product = await images.DeleteAsync(
            CatalogMapping.Id(request.ProductId), request.ExpectedVersion, CatalogMapping.Id(request.ImageId), context.CancellationToken);
        return new V1.DeleteProductImageResponse { Product = CatalogMapping.Product(product) };
    }

    private async Task<V1.Product> ChangeAsync(ServerCallContext context, string productId, long expectedVersion, Transition transition)
    {
        await auth.CallerAsync(context, Csrf.Required);
        var product = await sender.Send(new ChangeProductStatus(CatalogMapping.Id(productId), expectedVersion, transition), context.CancellationToken);
        return CatalogMapping.Product(product);
    }

    /// <summary>Staff reads include drafts; no cache may keep them.</summary>
    private static void NoStore(ServerCallContext context) => context.GetHttpContext().Response.Headers.CacheControl = "no-store";
}

/// <summary>Staff-edited site settings.</summary>
public sealed class SiteSettingsGrpcService(CallerAuthenticator auth, ISender sender)
    : V1.SiteSettingsService.SiteSettingsServiceBase
{
    public override async Task<V1.UpdateSiteContactResponse> UpdateSiteContact(V1.UpdateSiteContactRequest request, ServerCallContext context)
    {
        await auth.CallerAsync(context, Csrf.Required);
        var contact = await sender.Send(new UpdateSiteContact(request.ExpectedVersion, new SiteContact
        {
            CompanyName = request.CompanyName,
            Phone = request.Phone,
            Email = request.Email,
            Address = request.Address,
            // Beside a change of the hours the contract ignores the text, whatever it holds.
            BusinessHours = request.BusinessHoursChangeCase == V1.UpdateSiteContactRequest.BusinessHoursChangeOneofCase.None ? request.BusinessHours : string.Empty,
            MapUrl = request.MapUrl,
            ZaloPhone = request.ZaloPhone,
        }, CatalogMapping.Hours(request)), context.CancellationToken);
        return new V1.UpdateSiteContactResponse { Contact = CatalogMapping.Contact(contact) };
    }
}

/// <summary>Staff work on website leads. Every call needs a session; the module authorizes each.</summary>
public sealed class LeadGrpcService(CallerAuthenticator auth, ISender sender) : V1.LeadService.LeadServiceBase
{
    public const int DefaultPageSize = 25;

    public override async Task<V1.ListLeadsResponse> ListLeads(V1.ListLeadsRequest request, ServerCallContext context)
    {
        await auth.CallerAsync(context, Csrf.Required);
        var page = await sender.Send(new ListLeads(
            CatalogMapping.PageSizeOr(request.PageSize, DefaultPageSize),
            Conversions.NonEmpty(request.PageToken),
            CatalogMapping.ZaloFilter(request.Zalo),
            CatalogMapping.Contacted(request.Contacted)), context.CancellationToken);
        NoStore(context);
        var response = new V1.ListLeadsResponse { NextPageToken = page.NextCursor ?? string.Empty };
        response.Leads.AddRange(page.Leads.Select(CatalogMapping.Lead));
        return response;
    }

    public override async Task<V1.UpdateLeadResponse> UpdateLead(V1.UpdateLeadRequest request, ServerCallContext context)
    {
        await auth.CallerAsync(context, Csrf.Required);
        var lead = await sender.Send(new UpdateLead(
            CatalogMapping.Id(request.Id), request.ExpectedVersion, CatalogMapping.Zalo(request.Zalo), request.Contacted), context.CancellationToken);
        NoStore(context);
        return new V1.UpdateLeadResponse { Lead = CatalogMapping.Lead(lead) };
    }

    public override async Task<V1.EraseLeadResponse> EraseLead(V1.EraseLeadRequest request, ServerCallContext context)
    {
        await auth.CallerAsync(context, Csrf.Required);
        await sender.Send(new EraseLead(CatalogMapping.Id(request.Id), request.ExpectedVersion, CatalogMapping.Reason(request.Reason)), context.CancellationToken);
        return new V1.EraseLeadResponse();
    }

    /// <summary>Leads hold visitors' personal data; no cache may keep them.</summary>
    private static void NoStore(ServerCallContext context) => context.GetHttpContext().Response.Headers.CacheControl = "no-store";
}

public static class CatalogGrpcExtensions
{
    /// <summary>
    /// The catalog's per-service options: only <see cref="ProductGrpcService"/> accepts messages up to 11 MiB (a 10 MiB
    /// photograph plus its envelope); <see cref="ProductMessageLimit"/> keeps every other method of the service at
    /// 256 KiB, and <see cref="AdmissionMiddleware"/> bounds each method's body.
    /// </summary>
    public static IServiceCollection AddCatalogGrpc(this IServiceCollection services, LeadRateLimit? leadLimit = null)
    {
        services.AddSingleton(leadLimit ?? LeadRateLimit.Default);
        services.AddSingleton<LeadSubmissionLimiter>();
        services.AddGrpc().AddServiceOptions<ProductGrpcService>(o => o.MaxReceiveMessageSize = AdmissionMiddleware.UploadMessageBytes);
        return services;
    }

    /// <summary>Per-method message limits of <see cref="ProductGrpcService"/>; must run before the gRPC endpoints.</summary>
    public static IApplicationBuilder UseCatalogGrpc(this IApplicationBuilder app) => app.UseMiddleware<ProductMessageLimit>();

    public static IEndpointRouteBuilder MapCatalogGrpc(this IEndpointRouteBuilder endpoints)
    {
        endpoints.MapGrpcService<PublicCatalogGrpcService>();
        endpoints.MapGrpcService<ProductGrpcService>();
        endpoints.MapGrpcService<SiteSettingsGrpcService>();
        endpoints.MapGrpcService<LeadGrpcService>();
        return endpoints;
    }
}
