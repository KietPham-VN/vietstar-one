using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.Extensions.Logging.Abstractions;
using Npgsql;
using Vietstar.Catalog.Domain;
using Vietstar.Catalog.Features.AddProductImage;
using Vietstar.Catalog.Features.CreateProduct;
using Vietstar.Catalog.Media;
using Vietstar.Catalog.Persistence;
using Vietstar.Catalog.Views;
using Vietstar.Database;
using Vietstar.Database.Pipeline;
using Vietstar.Catalog.Tests.Support;
using Vietstar.SharedKernel;

namespace Vietstar.Catalog.Tests;

/// <summary>Ports of the legacy unit tests in <c>domain.rs</c>, <c>lib.rs</c>, <c>views.rs</c> and <c>catalog_config.rs</c>.</summary>
public sealed class DomainTests
{
    private static ProductInput Input() => new()
    {
        Slug = "la-marzocco-linea-pb-2gr",
        Name = "  La Marzocco Linea PB  ",
        Brand = "La Marzocco",
        Model = "Linea PB 2GR",
        Category = "espresso_machine",
        Condition = "refurbished",
        Summary = "Máy pha hai group, đã tân trang.",
        Description = "Dòng 1\r\n\r\nDòng 2",
        Specifications = [new Specification("Điện áp", "220 V")],
        PriceVnd = 145_000_000,
    };

    [Fact]
    public void slugs_are_lowercase_hyphenated_words()
    {
        foreach (var good in new[] { "abc", "linea-pb-2gr", "a1-b2" })
        {
            Assert.NotNull(Slug.TryParse(good));
        }
        foreach (var bad in new[] { "ab", "Linea", "linea--pb", "-linea", "linea-", "máy-pha", "a b c", new string('a', 121) })
        {
            Assert.Null(Slug.TryParse(bad));
        }
    }

    [Fact]
    public void product_details_are_normalized_and_bounded()
    {
        var details = ProductDetails.Parse(Input());
        Assert.Equal("La Marzocco Linea PB", details.Name);
        Assert.Equal("Dòng 1\n\nDòng 2", details.Description);
        Assert.Equal(Category.EspressoMachine, details.Category);

        Assert.False(ProductDetails.IsValid(Input() with { Name = "   " }));
        Assert.False(ProductDetails.IsValid(Input() with { PriceVnd = -1 }));
        Assert.False(ProductDetails.IsValid(Input() with { Category = "vending_machine" }));
        Assert.False(ProductDetails.IsValid(Input() with { Summary = "bell\u0007" }));
        Assert.False(ProductDetails.IsValid(Input() with { Specifications = [new Specification("Điện áp", " ")] }));
        Assert.False(ProductDetails.IsValid(Input() with
        {
            Specifications = Enumerable.Repeat(new Specification("a", "b"), CatalogLimits.MaxSpecifications + 1).ToList(),
        }));
        Assert.True(ProductDetails.IsValid(Input()));
    }

    [Fact]
    public void site_contact_rejects_unsafe_links_and_malformed_values()
    {
        var valid = new SiteContact
        {
            CompanyName = "Vietstar",
            Phone = "+84 (28) 1234-5678",
            Email = "Sales@Example.VN",
            Address = "Quận 1\nTP.HCM",
            BusinessHours = "8:00–17:30",
            MapUrl = "https://maps.example.com/?q=vietstar",
            ZaloPhone = "0901 234 567",
        };
        Assert.Equal("sales@example.vn", SiteContact.Parse(valid).Email);
        Assert.True(SiteContact.IsValid(new SiteContact()));
        foreach (var broken in new[]
        {
            valid with { MapUrl = "javascript:alert(1)" },
            valid with { MapUrl = "http://maps.example.com" },
            valid with { ZaloPhone = "zalo.me/123" },
            valid with { ZaloPhone = "1234" },
            valid with { Phone = "call me" },
            valid with { Email = "no-at-sign" },
        })
        {
            Assert.False(SiteContact.IsValid(broken));
        }
    }

    [Theory]
    [InlineData("0901 234 567", "0901234567")]
    [InlineData("090.123.4567", "0901234567")]
    [InlineData("+84 90 123 4567", "0901234567")]
    [InlineData("+84 (28) 1234-5678", "02812345678")]
    [InlineData("0084 90 123 4567", "0901234567")]
    [InlineData("+1 415 555 0100", "14155550100")]
    [InlineData("84901234567", "84901234567")]
    [InlineData("+84 (0) 90 123 4567", "0901234567")]
    [InlineData("0084 (0)90 123 4567", "0901234567")]
    public void visitor_numbers_are_stored_as_digits_in_national_form(string typed, string stored) =>
        Assert.Equal(stored, PhoneNumbers.Digits(typed));

    [Theory]
    [InlineData("0084 1234")]
    [InlineData("0084 123 45")]
    public void a_number_too_short_once_its_prefix_is_dropped_is_invalid(string typed) =>
        Assert.Equal(ErrorCode.InvalidInput, Assert.Throws<VietstarException>(() => PhoneNumbers.Digits(typed)).Code);

    [Fact]
    public void lead_fields_are_trimmed_bounded_and_need_a_number()
    {
        var lead = LeadDetails.Parse(new LeadInput("  Nguyễn  An ", "+84 90 123 4567", " Cần\r\nbáo giá "));
        Assert.Equal(("Nguyễn  An", "0901234567", "Cần\nbáo giá"), (lead.Name, lead.Phone, lead.Note));
        Assert.True(LeadDetails.IsValid(new LeadInput(new string('a', 100), "0901234567", new string('b', 1000))));
        foreach (var broken in new LeadInput?[]
        {
            null,
            new("", "0901234567", ""),
            new("An", "", ""),
            new("An", "1234567", ""),
            new("An", "0901234567890123", ""),
            new("An", "0901 234 567 ext 2", ""),
            new("An\nB", "0901234567", ""),
            new(new string('a', 101), "0901234567", ""),
            new("An", "0901234567", new string('b', 1001)),
            new("An", "0901234567", "bell\u0007"),
        })
        {
            Assert.False(LeadDetails.IsValid(broken));
        }
        // The website's own numbers keep their optional, as-typed form.
        Assert.Equal("+84 (28) 1234-5678", PhoneNumbers.Optional(" +84 (28) 1234-5678 "));
        Assert.Equal("", PhoneNumbers.Optional(""));
    }

    [Fact]
    public void only_duplicate_slugs_are_conflicts()
    {
        static PostgresException Unique(string? constraint) =>
            new("duplicate key", "ERROR", "ERROR", "23505", constraintName: constraint);

        Assert.True(ProductStore.IsSlugConflict(Unique("catalog_products_slug_key")));
        foreach (var constraint in new[]
        {
            "catalog_product_images_display_key_key", "catalog_product_images_position_key", "audit_log_pkey", "outbox_events_pkey", null,
        })
        {
            Assert.False(ProductStore.IsSlugConflict(Unique(constraint)));
            Assert.Equal(ErrorCode.Infrastructure, DatabaseErrors.Classify(Unique(constraint), NullLogger.Instance).Code);
        }
        Assert.Equal(ErrorCode.ConcurrencyConflict, DatabaseErrors.Classify(new PostgresException("x", "ERROR", "ERROR", "40001"), NullLogger.Instance).Code);
        Assert.Equal(ErrorCode.ConcurrencyConflict, DatabaseErrors.Classify(new PostgresException("x", "ERROR", "ERROR", "40P01"), NullLogger.Instance).Code);
        Assert.Equal(ErrorCode.Infrastructure, DatabaseErrors.Classify(new InvalidOperationException(), NullLogger.Instance).Code);
    }

    /// <summary>An upload receipt as stored by the legacy release; idempotency receipts live for 24 hours.</summary>
    private const string RecordedUpload = """
        {
            "product": {
                "id": "0193b6a0-0000-7000-8000-000000000001",
                "slug": "rancilio-classe-9",
                "name": "Rancilio Classe 9",
                "brand": "Rancilio",
                "model": "Classe 9 USB",
                "category": "espresso_machine",
                "condition": "refurbished",
                "summary": "Two groups",
                "description": "",
                "specifications": [{"label": "Boilers", "value": "2"}],
                "price_vnd": 125000000,
                "status": "published",
                "published_at": "2026-12-12T08:30:00Z",
                "version": 4,
                "created_at": "2026-12-10T02:00:00Z",
                "updated_at": "2026-12-12T08:30:00Z",
                "images": [{
                    "id": "0193b6a0-0000-7000-8000-000000000002",
                    "position": 0,
                    "alt_text": "Front",
                    "width": 1600,
                    "height": 1200
                }]
            },
            "image_id": "0193b6a0-0000-7000-8000-000000000002"
        }
        """;

    [Fact]
    public void receipts_recorded_by_earlier_releases_still_decode()
    {
        var recorded = JsonNode.Parse(RecordedUpload)!;
        var upload = JsonSerializer.Deserialize<UploadedImage>(RecordedUpload, ReceiptJson.Options)!;
        Assert.True(JsonNode.DeepEquals(recorded, JsonSerializer.SerializeToNode(upload, ReceiptJson.Options)));
        var product = recorded["product"]!.Deserialize<ProductView>(ReceiptJson.Options)!;
        Assert.True(JsonNode.DeepEquals(recorded["product"], JsonSerializer.SerializeToNode(product, ReceiptJson.Options)));
        Assert.Equal((Category.EspressoMachine, Condition.Refurbished, ProductStatus.Published), (product.Category, product.Condition, product.Status));
        foreach (var field in new[] { "category", "condition", "status" })
        {
            var altered = recorded["product"]!.DeepClone();
            altered[field] = "unheard_of";
            Assert.Throws<JsonException>(() => altered.Deserialize<ProductView>(ReceiptJson.Options));
        }
    }

    [Fact]
    public void receipt_timestamps_use_the_legacy_rfc3339_form()
    {
        Assert.Equal("2026-12-12T08:30:00Z", Rfc3339Converter.Format(new DateTimeOffset(2026, 12, 12, 8, 30, 0, TimeSpan.Zero)));
        Assert.Equal("2026-12-12T08:30:00.123Z", Rfc3339Converter.Format(new DateTimeOffset(2026, 12, 12, 8, 30, 0, 123, TimeSpan.Zero)));
        Assert.Equal("2026-12-12T08:30:00.123456Z",
            Rfc3339Converter.Format(new DateTimeOffset(2026, 12, 12, 8, 30, 0, 123, 456, TimeSpan.Zero)));
        Assert.Equal("2026-12-12T01:30:00Z", Rfc3339Converter.Format(new DateTimeOffset(2026, 12, 12, 8, 30, 0, TimeSpan.FromHours(7))));
    }

    [Fact]
    public void plain_http_is_limited_to_loopback()
    {
        Assert.True(S3Settings.ParseEndpoint("http://127.0.0.1:13900").AllowHttp);
        Assert.True(S3Settings.ParseEndpoint("http://localhost:3900").AllowHttp);
        Assert.False(S3Settings.ParseEndpoint("https://s3.example.vn").AllowHttp);
        // S5332: endpoints the parser must refuse; nothing is contacted.
#pragma warning disable S5332
        foreach (var bad in new[] { "http://garage:3900", "http://192.0.2.1", "ftp://127.0.0.1", "127.0.0.1:3900" })
#pragma warning restore S5332
        {
            Assert.Throws<InvalidOperationException>(() => S3Settings.ParseEndpoint(bad));
        }
    }

    [Fact]
    public void storage_settings_never_print_credentials()
    {
        var settings = new S3Settings(new Uri("http://127.0.0.1:3900"), "garage", "bucket", "GKpublic", "very-secret-value");
        Assert.DoesNotContain("very-secret-value", settings.ToString(), StringComparison.Ordinal);
        Assert.DoesNotContain("GKpublic", settings.ToString(), StringComparison.Ordinal);
    }

    [Fact]
    public void ids_parse_like_the_legacy_uuid_parser()
    {
        var id = Guid.Parse("0193b6a0-0000-7000-8000-000000000002");
        foreach (var form in new[]
        {
            "0193b6a0-0000-7000-8000-000000000002", "0193B6A0-0000-7000-8000-000000000002", "0193b6a0000070008000000000000002",
            "{0193b6a0-0000-7000-8000-000000000002}", "urn:uuid:0193b6a0-0000-7000-8000-000000000002",
        })
        {
            Assert.True(CatalogIds.TryParse(form, out var parsed), form);
            Assert.Equal(id, parsed);
        }
        foreach (var bad in new[] { "", "not-a-uuid", "0193b6a0-0000-7000-8000-00000000000", " 0193b6a0-0000-7000-8000-000000000002" })
        {
            Assert.False(CatalogIds.TryParse(bad, out _), bad);
        }
    }

    // Golden vectors: the canonical request bytes the legacy serde_json implementation fingerprinted, so an
    // idempotency key reused across the migration still recognises the same request. Strings keep non-ASCII text
    // as UTF-8 and escape only quotes, backslashes and control characters; object keys are sorted.
    [Fact]
    public void product_create_requests_are_fingerprinted_like_the_legacy_release()
    {
        var command = new CreateProduct(Fixtures.Input("linea-pb"), "create-1");
        const string Expected = """["linea-pb","La Marzocco Linea PB","La Marzocco","Linea PB 2GR","espresso_machine","refurbished","Máy pha hai group đã tân trang.","Kiểm tra áp suất và thay gioăng.",[{"label":"Điện áp","value":"220 V"}],145000000]""";
        Assert.Equal(Expected, Encoding.UTF8.GetString(command.CanonicalRequest()));
        Assert.Equal("3c134d707586b1821f29fd56b189e160e874868df2c985ea6522942e4e28a33a", Convert.ToHexStringLower(SHA256.HashData(command.CanonicalRequest())));

        var edge = new CreateProduct(Fixtures.Input("edge") with
        {
            Name = "  \"Quoted\" \\ name ",
            Description = "Dòng 1\r\n\tDòng 2",
            Specifications = [],
            PriceVnd = null,
        });
        const string ExpectedEdge = """["edge","\"Quoted\" \\ name","La Marzocco","Linea PB 2GR","espresso_machine","refurbished","Máy pha hai group đã tân trang.","Dòng 1\n\tDòng 2",[],null]""";
        Assert.Equal(ExpectedEdge, Encoding.UTF8.GetString(edge.CanonicalRequest()));
    }

    [Fact]
    public void image_uploads_are_fingerprinted_like_the_legacy_release()
    {
        var sha = SHA256.HashData("photograph"u8);
        var product = Guid.Parse("0193b6a0-0000-7000-8000-000000000001");
        var command = new AddProductImage(product, 3, Guid.CreateVersion7(), ImageKeys.For(product, Guid.CreateVersion7()), "Mặt trước", 1600, 1200, 10, sha, "upload-1");
        var expected = $$"""["0193b6a0-0000-7000-8000-000000000001",3,"Mặt trước","{{Convert.ToHexStringLower(sha)}}"]""";
        Assert.Equal(expected, Encoding.UTF8.GetString(command.CanonicalRequest()));
        // The image ID, keys and dimensions are not part of the request: a retry processes the photograph again.
        var retry = command with { ImageId = Guid.CreateVersion7(), Width = 1 };
        Assert.Equal(command.CanonicalRequest(), retry.CanonicalRequest());
    }
}
