using FluentValidation;
using Mediator;
using Microsoft.EntityFrameworkCore;
using Vietstar.Application;
using Vietstar.Catalog.Domain;
using Vietstar.Catalog.Persistence;
using Vietstar.Catalog.Views;
using Vietstar.Database;
using Vietstar.Database.Pipeline;
using Vietstar.SharedKernel;

namespace Vietstar.Catalog.Features.ChangeProductStatus;

/// <summary>Publishes, unpublishes, archives or restores a product at <see cref="ExpectedVersion"/>.</summary>
public sealed record ChangeProductStatus(Guid ProductId, long ExpectedVersion, Transition Transition) : IAppCommand<ProductView>
{
    static string IAppCommand<ProductView>.Name => "catalog.product.change_status";
}

internal sealed class ChangeProductStatusValidator : AbstractValidator<ChangeProductStatus>
{
    public ChangeProductStatusValidator() => RuleFor(x => x.Transition).IsInEnum();
}

internal sealed class ChangeProductStatusAuthorizer(IAccessControl access) : IRequestAuthorizer<ChangeProductStatus>
{
    public ValueTask AuthorizeAsync(ChangeProductStatus request, OperationContext context, CancellationToken cancellationToken) =>
        CatalogAccess.RequireWithReadAsync(access, context, request.Transition.Permission(), GrantLock.Shared, cancellationToken);
}

internal sealed class ChangeProductStatusHandler(
    DatabaseSession session, IAccessControl access, AuditLog audit, IRequestContext request, IClock clock)
    : ICommandHandler<ChangeProductStatus, ProductView>
{
    public async ValueTask<ProductView> Handle(ChangeProductStatus command, CancellationToken cancellationToken)
    {
        var context = request.Current;
        var actor = CatalogAccess.Staff(context);
        var status = await ProductStore.LockAsync(session, command.ProductId, command.ExpectedVersion, cancellationToken).ConfigureAwait(false);
        var target = command.Transition.Target(status) ?? throw new VietstarException(ErrorCode.FailedPrecondition);
        // Archiving a published product removes it from the website, which needs the permission to unpublish as well.
        if (status == ProductStatus.Published && target == ProductStatus.Archived)
        {
            await CatalogAccess.RequireAsync(access, context, CatalogPermissions.ProductsPublish, GrantLock.Shared, cancellationToken)
                .ConfigureAwait(false);
        }
        if (target == ProductStatus.Published
            && await ProductStore.ImageCountAsync(session, command.ProductId, cancellationToken).ConfigureAwait(false) == 0)
        {
            throw new VietstarException(ErrorCode.FailedPrecondition);
        }
        var now = clock.UtcNow;
        var code = target.Code();
        var publishing = target == ProductStatus.Published;
        await session.Db<CatalogDbContext>().Set<ProductRow>()
            .Where(p => p.Id == command.ProductId)
            .ExecuteUpdateAsync(set => set
                .SetProperty(p => p.Status, code)
                .SetProperty(p => p.PublishedAt, p => publishing ? (DateTimeOffset?)now : p.PublishedAt), cancellationToken)
            .ConfigureAwait(false);
        var version = await ProductStore.TouchAsync(session, command.ProductId, actor, now, cancellationToken).ConfigureAwait(false);
        var eventType = command.Transition.Event();
        await audit.AppendAsync(eventType, CatalogEvents.ProductAggregate, command.ProductId, cancellationToken).ConfigureAwait(false);
        ProductStore.Record(session, context, clock, command.ProductId, version, eventType);
        return await ProductStore.ReloadAsync(session, command.ProductId, cancellationToken).ConfigureAwait(false);
    }
}
