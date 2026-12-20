using Grpc.Core;
using Mediator;
using Vietstar.Identity.Features.ListAuditRecords;
using Vietstar.Identity.V1;

namespace Vietstar.Transport.Grpc.Identity;

public sealed class AuditGrpcService(CallerAuthenticator auth, ISender sender) : AuditService.AuditServiceBase
{
    public override async Task<ListAuditRecordsResponse> ListAuditRecords(ListAuditRecordsRequest request, ServerCallContext context)
    {
        await auth.CallerAsync(context, Csrf.Required).ConfigureAwait(false);
        var page = await sender.Send(
            new ListAuditRecords(
                Conversions.PageSize(request.PageSize), request.PageToken, Conversions.OptionalUuid(request.ResourceId.Trim()),
                Conversions.NonEmpty(request.Search)),
            context.CancellationToken).ConfigureAwait(false);
        var response = new ListAuditRecordsResponse { NextPageToken = page.NextPageToken ?? string.Empty };
        response.Records.AddRange(page.Rows.Select(static r => new AuditRecord
        {
            Id = r.Id.ToString(),
            Action = r.Action,
            ResourceType = r.ResourceType,
            ResourceId = r.ResourceId.ToString(),
            ActorId = r.ActorId?.ToString() ?? string.Empty,
            RequestId = r.RequestId.ToString(),
            CorrelationId = r.CorrelationId.ToString(),
            OccurredAt = Conversions.ToTimestamp(r.OccurredAt),
            ActorName = r.ActorName ?? string.Empty,
            ResourceName = r.ResourceName ?? string.Empty,
            ResourceDetail = r.ResourceDetail ?? string.Empty,
        }));
        return response;
    }
}
