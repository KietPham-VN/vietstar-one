using System.Globalization;
using Vietstar.Catalog.Domain;
using Vietstar.Catalog.Features.UpdateSiteContact;
using Vietstar.Catalog.Media;
using Vietstar.Catalog.Views;
using V1 = Vietstar.Catalog.V1;

namespace Vietstar.Transport.Grpc.Catalog;

/// <summary>Translation between the catalog protobuf contract and the module's views and inputs (legacy <c>catalog/mod.rs</c>).</summary>
internal static class CatalogMapping
{
    /// <summary>A page size where zero asks for the listing's default; negative is invalid.</summary>
    public static int PageSizeOr(int value, int defaultSize) => value == 0 ? defaultSize : Conversions.PageSize(value);

    /// <summary>Unspecified means "no filter"; a value outside the enum is invalid.</summary>
    public static Category? Category(V1.ProductCategory value) => value switch
    {
        V1.ProductCategory.Unspecified => null,
        V1.ProductCategory.EspressoMachine => Vietstar.Catalog.Domain.Category.EspressoMachine,
        V1.ProductCategory.Grinder => Vietstar.Catalog.Domain.Category.Grinder,
        V1.ProductCategory.Brewer => Vietstar.Catalog.Domain.Category.Brewer,
        V1.ProductCategory.WaterTreatment => Vietstar.Catalog.Domain.Category.WaterTreatment,
        V1.ProductCategory.Accessory => Vietstar.Catalog.Domain.Category.Accessory,
        V1.ProductCategory.SparePart => Vietstar.Catalog.Domain.Category.SparePart,
        _ => throw GrpcErrors.Invalid(),
    };

    public static Condition? Condition(V1.ProductCondition value) => value switch
    {
        V1.ProductCondition.Unspecified => null,
        V1.ProductCondition.New => Vietstar.Catalog.Domain.Condition.New,
        V1.ProductCondition.Refurbished => Vietstar.Catalog.Domain.Condition.Refurbished,
        V1.ProductCondition.Used => Vietstar.Catalog.Domain.Condition.Used,
        _ => throw GrpcErrors.Invalid(),
    };

    public static ProductStatus? Status(V1.ProductStatus value) => value switch
    {
        V1.ProductStatus.Unspecified => null,
        V1.ProductStatus.Draft => ProductStatus.Draft,
        V1.ProductStatus.Published => ProductStatus.Published,
        V1.ProductStatus.Archived => ProductStatus.Archived,
        _ => throw GrpcErrors.Invalid(),
    };

    public static V1.ProductCategory ToProto(Category value) => value switch
    {
        Vietstar.Catalog.Domain.Category.EspressoMachine => V1.ProductCategory.EspressoMachine,
        Vietstar.Catalog.Domain.Category.Grinder => V1.ProductCategory.Grinder,
        Vietstar.Catalog.Domain.Category.Brewer => V1.ProductCategory.Brewer,
        Vietstar.Catalog.Domain.Category.WaterTreatment => V1.ProductCategory.WaterTreatment,
        Vietstar.Catalog.Domain.Category.Accessory => V1.ProductCategory.Accessory,
        Vietstar.Catalog.Domain.Category.SparePart => V1.ProductCategory.SparePart,
        _ => V1.ProductCategory.Unspecified,
    };

    public static V1.ProductCondition ToProto(Condition value) => value switch
    {
        Vietstar.Catalog.Domain.Condition.New => V1.ProductCondition.New,
        Vietstar.Catalog.Domain.Condition.Refurbished => V1.ProductCondition.Refurbished,
        Vietstar.Catalog.Domain.Condition.Used => V1.ProductCondition.Used,
        _ => V1.ProductCondition.Unspecified,
    };

    public static V1.ProductStatus ToProto(ProductStatus value) => value switch
    {
        ProductStatus.Draft => V1.ProductStatus.Draft,
        ProductStatus.Published => V1.ProductStatus.Published,
        ProductStatus.Archived => V1.ProductStatus.Archived,
        _ => V1.ProductStatus.Unspecified,
    };

    /// <summary>Product fields for validation by the module. Enum zero values become empty codes, which the module rejects.</summary>
    public static ProductInput Input(V1.ProductFields? fields)
    {
        fields ??= new V1.ProductFields();
        return new ProductInput
        {
            Slug = fields.Slug,
            Name = fields.Name,
            Brand = fields.Brand,
            Model = fields.Model,
            Category = Category(fields.Category)?.Code() ?? string.Empty,
            Condition = Condition(fields.Condition)?.Code() ?? string.Empty,
            Summary = fields.Summary,
            Description = fields.Description,
            Specifications = fields.Specifications.Select(static s => new Specification(s.Label, s.Value)).ToList(),
            PriceVnd = fields.HasPriceVnd ? fields.PriceVnd : null,
        };
    }

    /// <summary>A UUID as the legacy module parsed it; anything else is invalid input.</summary>
    public static Guid Id(string value) => CatalogIds.TryParse(value, out var id) ? id : throw GrpcErrors.Invalid();

    public static V1.ProductImage Image(ImageView view) => new()
    {
        Id = view.Id.ToString(),
        Position = view.Position,
        AltText = view.AltText,
        Width = view.Width,
        Height = view.Height,
        DisplayUrl = MediaVariant.Display.PathOf(view.Id),
        ThumbnailUrl = MediaVariant.Thumbnail.PathOf(view.Id),
        Webp =
        {
            view.HasWebp
                ? WebpRenditions.Of(view.Width, view.Height).Select(r => new V1.ImageRendition { Url = r.Variant.PathOf(view.Id), Width = r.Width })
                : [],
        },
    };

    public static V1.Product Product(ProductView view)
    {
        var product = new V1.Product
        {
            Id = view.Id.ToString(),
            Slug = view.Slug,
            Name = view.Name,
            Brand = view.Brand,
            Model = view.Model,
            Category = ToProto(view.Category),
            Condition = ToProto(view.Condition),
            Summary = view.Summary,
            Description = view.Description,
            Status = ToProto(view.Status),
            PublishedAt = Conversions.ToTimestamp(view.PublishedAt),
            Version = view.Version,
            CreatedAt = Conversions.ToTimestamp(view.CreatedAt),
            UpdatedAt = Conversions.ToTimestamp(view.UpdatedAt),
        };
        if (view.PriceVnd is { } price)
        {
            product.PriceVnd = price;
        }
        product.Specifications.AddRange(view.Specifications.Select(static s => new V1.Specification { Label = s.Label, Value = s.Value }));
        product.Images.AddRange(view.Images.Select(Image));
        return product;
    }

    public static V1.ProductSummary Summary(ProductSummary view)
    {
        var summary = new V1.ProductSummary
        {
            Id = view.Id.ToString(),
            Slug = view.Slug,
            Name = view.Name,
            Brand = view.Brand,
            Model = view.Model,
            Category = ToProto(view.Category),
            Condition = ToProto(view.Condition),
            Summary = view.Summary,
            Status = ToProto(view.Status),
            PublishedAt = Conversions.ToTimestamp(view.PublishedAt),
            Version = view.Version,
            UpdatedAt = Conversions.ToTimestamp(view.UpdatedAt),
            Cover = view.Cover is { } cover ? Image(cover) : null,
            ImageCount = (int)Math.Min(view.ImageCount, int.MaxValue),
        };
        if (view.PriceVnd is { } price)
        {
            summary.PriceVnd = price;
        }
        return summary;
    }

    public static V1.SiteContact Contact(SiteContactView view) => new()
    {
        CompanyName = view.CompanyName,
        Phone = view.Phone,
        Email = view.Email,
        Address = view.Address,
        BusinessHours = view.BusinessHours,
        MapUrl = view.MapUrl,
        ZaloPhone = view.ZaloPhone,
        Version = view.Version,
        UpdatedAt = Conversions.ToTimestamp(view.UpdatedAt),
        BusinessSchedule = view.BusinessSchedule is { } schedule ? Schedule(schedule) : null,
    };

    /// <summary>What an update does with the opening hours; null when the client says nothing about the schedule.</summary>
    public static BusinessHoursChange? Hours(V1.UpdateSiteContactRequest request) => request.BusinessHoursChangeCase switch
    {
        V1.UpdateSiteContactRequest.BusinessHoursChangeOneofCase.SetBusinessSchedule => new BusinessHoursChange(Schedule(request.SetBusinessSchedule)),
        V1.UpdateSiteContactRequest.BusinessHoursChangeOneofCase.ClearBusinessHours when request.ClearBusinessHours => new BusinessHoursChange(null),
        V1.UpdateSiteContactRequest.BusinessHoursChangeOneofCase.None => null,
        _ => throw GrpcErrors.Invalid(),
    };

    private static BusinessSchedule Schedule(V1.BusinessSchedule schedule) => new(
        schedule.TimeZone,
        schedule.Days.Select(static day => new BusinessDay(
            // Monday is 1 in both; Sunday is 7 in the contract and 0 in .NET.
            day.Weekday is >= V1.Weekday.Monday and <= V1.Weekday.Sunday ? (DayOfWeek)((int)day.Weekday % 7) : throw GrpcErrors.Invalid(),
            day.Open,
            day.Intervals.Select(static i => OpeningInterval.Parse(i.OpensAt, i.ClosesAt)).ToList())).ToList());

    private static V1.BusinessSchedule Schedule(BusinessSchedule schedule)
    {
        var message = new V1.BusinessSchedule { TimeZone = schedule.TimeZone };
        foreach (var day in schedule.Days)
        {
            var entry = new V1.BusinessDay { Weekday = day.Weekday == DayOfWeek.Sunday ? V1.Weekday.Sunday : (V1.Weekday)day.Weekday, Open = day.Open };
            entry.Intervals.AddRange(day.Intervals.Select(static i => new V1.OpeningInterval
            {
                OpensAt = i.OpensAt.ToString("HH:mm", CultureInfo.InvariantCulture),
                ClosesAt = i.ClosesAt.ToString("HH:mm", CultureInfo.InvariantCulture),
            }));
            message.Days.Add(entry);
        }
        return message;
    }

    /// <summary>The form the visitor used; required.</summary>
    public static LeadSource Source(V1.LeadSource value) => value switch
    {
        V1.LeadSource.ContactPage => LeadSource.ContactPage,
        V1.LeadSource.HomePage => LeadSource.HomePage,
        _ => throw GrpcErrors.Invalid(),
    };

    /// <summary>A Zalo filter: unspecified lists every status.</summary>
    public static ZaloStatus? ZaloFilter(V1.ZaloStatus value) => value == V1.ZaloStatus.Unspecified ? null : Zalo(value);

    /// <summary>A Zalo status to record; required.</summary>
    public static ZaloStatus Zalo(V1.ZaloStatus value) => value switch
    {
        V1.ZaloStatus.Unchecked => ZaloStatus.Unchecked,
        V1.ZaloStatus.Found => ZaloStatus.Found,
        V1.ZaloStatus.NotFound => ZaloStatus.NotFound,
        _ => throw GrpcErrors.Invalid(),
    };

    public static bool? Contacted(V1.ContactedFilter value) => value switch
    {
        V1.ContactedFilter.Unspecified => null,
        V1.ContactedFilter.Contacted => true,
        V1.ContactedFilter.NotContacted => false,
        _ => throw GrpcErrors.Invalid(),
    };

    public static LeadErasureReason Reason(V1.LeadErasureReason value) => value switch
    {
        V1.LeadErasureReason.CustomerRequest => LeadErasureReason.CustomerRequest,
        V1.LeadErasureReason.ConsentWithdrawn => LeadErasureReason.ConsentWithdrawn,
        V1.LeadErasureReason.Spam => LeadErasureReason.Spam,
        V1.LeadErasureReason.Mistake => LeadErasureReason.Mistake,
        _ => throw GrpcErrors.Invalid(),
    };

    public static V1.Lead Lead(LeadView view) => new()
    {
        Id = view.Id.ToString(),
        Name = view.Name,
        Phone = view.Phone,
        Note = view.Note,
        Source = view.Source switch
        {
            LeadSource.ContactPage => V1.LeadSource.ContactPage,
            LeadSource.HomePage => V1.LeadSource.HomePage,
            _ => throw new ArgumentOutOfRangeException(nameof(view)),
        },
        Zalo = view.Zalo switch
        {
            ZaloStatus.Unchecked => V1.ZaloStatus.Unchecked,
            ZaloStatus.Found => V1.ZaloStatus.Found,
            ZaloStatus.NotFound => V1.ZaloStatus.NotFound,
            _ => throw new ArgumentOutOfRangeException(nameof(view)),
        },
        ZaloCheckedAt = Conversions.ToTimestamp(view.ZaloCheckedAt),
        ContactedAt = Conversions.ToTimestamp(view.ContactedAt),
        CreatedAt = Conversions.ToTimestamp(view.CreatedAt),
        ExpiresAt = Conversions.ToTimestamp(view.ExpiresAt),
        Version = view.Version,
    };
}
