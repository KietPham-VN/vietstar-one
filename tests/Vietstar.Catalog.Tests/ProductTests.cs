using System.Text.Json;
using Vietstar.Catalog.Domain;
using Vietstar.Catalog.Features.ChangeProductStatus;
using Vietstar.Catalog.Features.CreateProduct;
using Vietstar.Catalog.Features.GetProduct;
using Vietstar.Catalog.Features.GetPublishedProduct;
using Vietstar.Catalog.Features.GetSiteContact;
using Vietstar.Catalog.Features.ListProducts;
using Vietstar.Catalog.Features.ListPublishedProducts;
using Vietstar.Catalog.Features.UpdateProduct;
using Vietstar.Catalog.Features.UpdateSiteContact;
using Vietstar.Catalog.Tests.Support;
using Vietstar.Catalog.Views;
using Vietstar.Database.Pipeline;
using Vietstar.SharedKernel;
using static Vietstar.Catalog.Tests.Support.Fixtures;

namespace Vietstar.Catalog.Tests;

/// <summary>Ports of the legacy <c>products.rs</c> PostgreSQL tests.</summary>
public sealed class ProductTests
{
    private static ListPublishedProducts Public(string search = "", Category? category = null) => new(12, Search: search, Category: category);

    [Fact]
    public async Task drafts_stay_private_until_published_with_a_photograph()
    {
        await using var h = await CatalogHost.StartAsync();
        var draft = await h.CreateAsync("linea-pb");
        Assert.Equal((ProductStatus.Draft, 1L), (draft.Status, draft.Version));

        // Drafts are invisible publicly, by list and by slug.
        Assert.Empty((await h.SendAsync<ProductPage>(Public(), Actor.Anonymous)).Products);
        Assert.Equal(ErrorCode.NotFound, await CodeAsync(() => h.SendAsync<ProductView>(new GetPublishedProduct("linea-pb"), Actor.Anonymous)));

        // Publishing needs a photograph.
        Assert.Equal(ErrorCode.FailedPrecondition,
            await CodeAsync(() => h.SendAsync<ProductView>(new ChangeProductStatus(draft.Id, 1, Transition.Publish), h.Admin)));

        var withPhoto = await h.UploadAsync(draft, "Mặt trước máy");
        Assert.Single(withPhoto.Images);
        Assert.Equal(2, withPhoto.Version);
        var published = await h.TransitionAsync(withPhoto, Transition.Publish);
        Assert.Equal(ProductStatus.Published, published.Status);
        Assert.NotNull(published.PublishedAt);

        var page = await h.SendAsync<ProductPage>(Public(), Actor.Anonymous);
        var summary = Assert.Single(page.Products);
        Assert.Equal(1, summary.ImageCount);
        Assert.Equal("Mặt trước máy", summary.Cover?.AltText);
        Assert.Equal(draft.Id, (await h.SendAsync<ProductView>(new GetPublishedProduct(" linea-pb "), Actor.Anonymous)).Id);

        // Filters and search.
        Assert.Empty((await h.SendAsync<ProductPage>(Public(category: Category.Grinder), Actor.Anonymous)).Products);
        Assert.Single((await h.SendAsync<ProductPage>(Public("marzocco"), Actor.Anonymous)).Products);
        Assert.Empty((await h.SendAsync<ProductPage>(Public("%"), Actor.Anonymous)).Products);

        // Unpublishing hides it again; archived products cannot be edited.
        var unpublished = await h.TransitionAsync(published, Transition.Unpublish);
        Assert.Equal(ErrorCode.NotFound, await CodeAsync(() => h.SendAsync<ProductView>(new GetPublishedProduct("linea-pb"), Actor.Anonymous)));
        var archived = await h.TransitionAsync(unpublished, Transition.Archive);
        Assert.Equal(ErrorCode.FailedPrecondition,
            await CodeAsync(() => h.SendAsync<ProductView>(new UpdateProduct(archived.Id, archived.Version, Input("linea-pb")), h.Admin)));
        var restored = await h.TransitionAsync(archived, Transition.Restore);
        Assert.Equal(ProductStatus.Draft, restored.Status);

        // Every change is audited and produced one outbox event per version.
        Assert.Equal(restored.Version, await h.CountAsync("SELECT count(*) FROM outbox_events WHERE aggregate_id = $1", draft.Id));
        Assert.Equal(restored.Version,
            await h.CountAsync("SELECT count(*) FROM audit_records WHERE resource_id = $1 AND resource_type = 'catalog.product'", draft.Id));
        // The events carry the legacy types and payload.
        var types = await h.ScalarAsync<string[]>(
            "SELECT array_agg(event_type ORDER BY aggregate_version) FROM outbox_events WHERE aggregate_id = $1", draft.Id);
        Assert.Equal(
            ["catalog.product.created", "catalog.product.images_changed", "catalog.product.published", "catalog.product.unpublished",
                "catalog.product.archived", "catalog.product.restored"],
            types);
        var actions = await h.ScalarAsync<string[]>(
            "SELECT array_agg(action ORDER BY occurred_at, id) FROM audit_records WHERE resource_id = $1", draft.Id);
        Assert.Equal(
            ["catalog.product.created", "catalog.product.image_added", "catalog.product.published", "catalog.product.unpublished",
                "catalog.product.archived", "catalog.product.restored"],
            actions);
        var payload = await h.ScalarAsync<string>(
            "SELECT payload::text FROM outbox_events WHERE aggregate_id = $1 AND aggregate_version = 6", draft.Id);
        using var document = JsonDocument.Parse(payload);
        Assert.Equal(draft.Id.ToString(), document.RootElement.GetProperty("product_id").GetString());
        Assert.Equal(6, document.RootElement.GetProperty("version").GetInt64());
    }

    [Fact]
    public async Task versions_slugs_and_idempotency_are_enforced()
    {
        await using var h = await CatalogHost.StartAsync();
        var first = await h.SendAsync<ProductView>(new CreateProduct(Input("rancilio-c9"), "create-1"), h.Admin);
        var replay = await h.SendAsync<ProductView>(new CreateProduct(Input("rancilio-c9"), "create-1"), h.Admin);
        Assert.Equal(first.Id, replay.Id);
        // Same key, different request.
        Assert.Equal(ErrorCode.Conflict, await CodeAsync(() => h.SendAsync<ProductView>(new CreateProduct(Input("rancilio-c10"), "create-1"), h.Admin)));
        // Slugs are unique.
        Assert.Equal(ErrorCode.Conflict, await CodeAsync(() => h.SendAsync<ProductView>(new CreateProduct(Input("rancilio-c9")), h.Admin)));

        var updated = await h.SendAsync<ProductView>(new UpdateProduct(first.Id, 1, Input("rancilio-classe-9")), h.Admin);
        Assert.Equal(("rancilio-classe-9", 2L), (updated.Slug, updated.Version));
        Assert.Equal(ErrorCode.ConcurrencyConflict,
            await CodeAsync(() => h.SendAsync<ProductView>(new UpdateProduct(first.Id, 1, Input("rancilio-c9")), h.Admin)));
        Assert.Equal(ErrorCode.InvalidInput,
            await CodeAsync(() => h.SendAsync<ProductView>(new UpdateProduct(first.Id, 2, Input("Not A Slug")), h.Admin)));
        // Renaming onto another product's slug is the caller's conflict too.
        var other = await h.SendAsync<ProductView>(new CreateProduct(Input("la-marzocco-linea")), h.Admin);
        Assert.Equal(ErrorCode.Conflict,
            await CodeAsync(() => h.SendAsync<ProductView>(new UpdateProduct(other.Id, 1, Input("rancilio-classe-9")), h.Admin)));
        Assert.Equal(ErrorCode.NotFound,
            await CodeAsync(() => h.SendAsync<ProductView>(new UpdateProduct(UuidV7.New(), 1, Input("missing")), h.Admin)));
        // Staff read any status.
        Assert.Equal(updated.Slug, (await h.SendAsync<ProductView>(new GetProduct(first.Id), h.Admin)).Slug);
        Assert.Equal(ErrorCode.NotFound, await CodeAsync(() => h.SendAsync<ProductView>(new GetProduct(UuidV7.New()), h.Admin)));
    }

    /// <summary>
    /// Pins the command pipeline: a replay returns the stored result without writing again, even after the product
    /// moved on; a command that fails just before commit leaves no product, audit record, outbox event or receipt;
    /// keys need a principal.
    /// </summary>
    [Fact]
    public async Task the_command_pipeline_replays_receipts_and_keeps_writes_atomic()
    {
        await using var h = await CatalogHost.StartAsync();
        var first = await h.SendAsync<ProductView>(new CreateProduct(Input("gaggia-classic"), "pipeline-1"), h.Admin);
        await h.SendAsync<ProductView>(new UpdateProduct(first.Id, 1, Input("gaggia-pro")), h.Admin);
        var replay = await h.SendAsync<ProductView>(new CreateProduct(Input("gaggia-classic"), "pipeline-1"), h.Admin);
        // A replay returns the stored result.
        Assert.Equal(JsonSerializer.Serialize(first, ReceiptJson.Options), JsonSerializer.Serialize(replay, ReceiptJson.Options));
        const string Events = "SELECT count(*) FROM outbox_events WHERE aggregate_id = $1";
        const string Audits = "SELECT count(*) FROM audit_records WHERE resource_id = $1";
        Assert.Equal(2, await h.CountAsync(Events, first.Id));
        Assert.Equal(2, await h.CountAsync(Audits, first.Id));

        Assert.Equal(ErrorCode.Unauthenticated,
            await CodeAsync(() => h.SendAsync<ProductView>(new CreateProduct(Input("faema-e61"), "pipeline-2"), Actor.Anonymous)));

        var eventsBefore = await h.CountAsync("SELECT count(*) FROM outbox_events");
        var auditsBefore = await h.CountAsync("SELECT count(*) FROM audit_records");
        await h.ExecuteAsync("""
            CREATE FUNCTION test_fail_receipt() RETURNS trigger LANGUAGE plpgsql AS
            $$ BEGIN RAISE EXCEPTION 'injected receipt failure'; END $$
            """);
        await h.ExecuteAsync("CREATE TRIGGER test_fail_receipt BEFORE INSERT ON command_idempotency FOR EACH ROW EXECUTE FUNCTION test_fail_receipt()");
        Assert.Equal(ErrorCode.Infrastructure,
            await CodeAsync(() => h.SendAsync<ProductView>(new CreateProduct(Input("faema-e61"), "pipeline-3"), h.Admin)));
        await h.ExecuteAsync("DROP TRIGGER test_fail_receipt ON command_idempotency");
        Assert.Equal(0, await h.CountAsync("SELECT count(*) FROM catalog_products WHERE slug = 'faema-e61'"));
        Assert.Equal(eventsBefore, await h.CountAsync("SELECT count(*) FROM outbox_events"));
        Assert.Equal(auditsBefore, await h.CountAsync("SELECT count(*) FROM audit_records"));
        // Nothing was stored under the key, so the retry runs the command.
        var retried = await h.SendAsync<ProductView>(new CreateProduct(Input("faema-e61"), "pipeline-3"), h.Admin);
        Assert.Equal(("faema-e61", 1L), (retried.Slug, retried.Version));
        Assert.Equal(1, await h.CountAsync(Events, retried.Id));
    }

    [Fact]
    public async Task site_contact_is_versioned_and_public()
    {
        await using var h = await CatalogHost.StartAsync();
        var empty = await h.SendAsync<SiteContactView>(new GetSiteContact(), Actor.Anonymous);
        Assert.Equal((0L, ""), (empty.Version, empty.Phone));
        var contact = new SiteContact
        {
            CompanyName = "Vietstar",
            Phone = "+84 28 1234 5678",
            Email = "Sales@Example.vn",
            Address = "TP. Hồ Chí Minh",
            BusinessHours = "8:00 – 17:30",
            MapUrl = "",
            ZaloPhone = "0901 234 567",
        };
        var saved = await h.SendAsync<SiteContactView>(new UpdateSiteContact(0, contact), h.Admin);
        Assert.Equal((1L, "sales@example.vn"), (saved.Version, saved.Email));
        Assert.Equal("+84 28 1234 5678", (await h.SendAsync<SiteContactView>(new GetSiteContact(), Actor.Anonymous)).Phone);
        foreach (var stale in new long[] { 0, 5 })
        {
            Assert.Equal(ErrorCode.ConcurrencyConflict, await CodeAsync(() => h.SendAsync<SiteContactView>(new UpdateSiteContact(stale, contact), h.Admin)));
        }
        var nobody = await h.StaffAsync("no.site", CatalogPermissions.ProductsUpdate);
        Assert.Equal(ErrorCode.PermissionDenied, await CodeAsync(() => h.SendAsync<SiteContactView>(new UpdateSiteContact(1, contact), nobody)));
        var second = await h.SendAsync<SiteContactView>(new UpdateSiteContact(1, contact with { Phone = "028 1234 5678" }), h.Admin);
        Assert.Equal(2, second.Version);
        Assert.Equal(2, await h.CountAsync("SELECT count(*) FROM audit_records WHERE action = 'catalog.site.updated' AND resource_type = 'catalog.site'"));
    }

    [Fact]
    public async Task staff_lists_filter_and_page_with_keyset_cursors()
    {
        await using var h = await CatalogHost.StartAsync();
        var created = new List<ProductView>();
        for (var i = 0; i < 27; i++)
        {
            created.Add(await h.CreateAsync($"may-pha-{i:D2}"));
        }
        var live = await h.TransitionAsync(await h.UploadAsync(created[3], ""), Transition.Publish);
        foreach (var size in new[] { 10, 25, 50 })
        {
            var seen = new List<Guid>();
            string? cursor = null;
            do
            {
                var page = await h.SendAsync<ProductPage>(new ListProducts(size, cursor), h.Admin);
                Assert.True(page.Products.Count <= size);
                seen.AddRange(page.Products.Select(p => p.Id));
                cursor = page.NextCursor;
            }
            while (cursor is not null);
            Assert.Equal(27, seen.Count);
            Assert.Equal(27, seen.Distinct().Count());
        }
        // Most recently changed first.
        var firstPage = await h.SendAsync<ProductPage>(new ListProducts(10), h.Admin);
        Assert.Equal(live.Id, firstPage.Products[0].Id);
        Assert.Single((await h.SendAsync<ProductPage>(new ListProducts(10, Status: ProductStatus.Published), h.Admin)).Products);
        Assert.Equal(26, (await h.SendAsync<ProductPage>(new ListProducts(50, Status: ProductStatus.Draft), h.Admin)).Products.Count);
        Assert.Empty((await h.SendAsync<ProductPage>(new ListProducts(50, Category: Category.Grinder), h.Admin)).Products);
        Assert.Single((await h.SendAsync<ProductPage>(new ListProducts(50, Search: "may-pha-03"), h.Admin)).Products);
        // A cursor belongs to its filter.
        var filtered = await h.SendAsync<ProductPage>(new ListProducts(10, Status: ProductStatus.Draft), h.Admin);
        Assert.Equal(ErrorCode.InvalidInput, await CodeAsync(() => h.SendAsync<ProductPage>(new ListProducts(10, filtered.NextCursor), h.Admin)));
        Assert.Equal(ErrorCode.InvalidInput, await CodeAsync(() => h.SendAsync<ProductPage>(new ListProducts(10, "garbage"), h.Admin)));
        // Page sizes are bounded and queries are bounded.
        Assert.Equal(ErrorCode.InvalidInput, await CodeAsync(() => h.SendAsync<ProductPage>(new ListProducts(0), h.Admin)));
        Assert.Equal(ErrorCode.InvalidInput, await CodeAsync(() => h.SendAsync<ProductPage>(new ListProducts(61), h.Admin)));
        Assert.Equal(ErrorCode.InvalidInput, await CodeAsync(() => h.SendAsync<ProductPage>(new ListProducts(10, Search: new string('a', 101)), h.Admin)));
        // The public list pages twelve at a time over published products only.
        var publicPage = await h.SendAsync<ProductPage>(new ListPublishedProducts(ListPublishedProducts.DefaultPageSize), Actor.Anonymous);
        Assert.Equal(live.Id, Assert.Single(publicPage.Products).Id);
        Assert.Null(publicPage.NextCursor);
    }
}
