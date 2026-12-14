using System.Globalization;
using FluentValidation;
using NpgsqlTypes;
using Vietstar.Application;
using Vietstar.Database;
using Vietstar.Identity.Access;
using Vietstar.Identity.Domain;
using Vietstar.Identity.Views;
using Vietstar.SharedKernel;

namespace Vietstar.Identity.Features.ListAuditRecords;

/// <summary>
/// Identity audit records, newest first, keyset-paged (legacy cursor scope <c>["audit-v1", resource]</c>; the sort
/// key is the RFC 3339 timestamp exactly as the legacy release wrote it).
/// </summary>
public sealed record ListAuditRecords(int PageSize = 0, string PageToken = "", Guid? ResourceId = null) : IAppQuery<Page<AuditView>>
{
    static string IAppQuery<Page<AuditView>>.Name => "identity.audit.list";

    internal string CursorScope
    {
        get
        {
            var json = CanonicalJson.Array().Text("audit-v1");
            return (ResourceId is { } id ? json.Text(id.ToString()) : json.Null()).EndArray().ToString();
        }
    }

    internal PageSize Size => Application.PageSize.From(PageSize == 0 ? ListUsers.ListUsers.DefaultPageSize : PageSize, ListUsers.ListUsers.MaxPageSize);

    internal (DateTimeOffset At, Guid Id)? After
    {
        get
        {
            if (string.IsNullOrEmpty(PageToken))
            {
                return null;
            }
            var cursor = KeysetCursor.Decode<string, Guid>(PageToken, CursorScope);
            return DateTimeOffset.TryParse(cursor.SortKey, CultureInfo.InvariantCulture, DateTimeStyles.RoundtripKind, out var at)
                ? (at, cursor.TieBreaker)
                : throw new VietstarException(ErrorCode.InvalidInput);
        }
    }

    /// <summary>chrono's RFC 3339 form: <c>Z</c> and 0, 3, 6 or 9 fraction digits.</summary>
    internal static string SortKey(DateTimeOffset at)
    {
        var utc = at.ToUniversalTime();
        var ticks = utc.Ticks % TimeSpan.TicksPerSecond;
        var fraction = ticks == 0 ? string.Empty
            : ticks % 10_000 == 0 ? "." + (ticks / 10_000).ToString("D3", CultureInfo.InvariantCulture)
            : ticks % 10 == 0 ? "." + (ticks / 10).ToString("D6", CultureInfo.InvariantCulture)
            : "." + (ticks * 100).ToString("D9", CultureInfo.InvariantCulture);
        return utc.ToString("yyyy-MM-dd'T'HH:mm:ss", CultureInfo.InvariantCulture) + fraction + "Z";
    }
}

internal sealed class ListAuditRecordsValidator : AbstractValidator<ListAuditRecords>
{
    public ListAuditRecordsValidator() =>
        RuleFor(x => x).Must(static query =>
        {
            try
            {
                _ = query.Size;
                _ = query.After;
                return true;
            }
            catch (VietstarException error) when (error.Code == ErrorCode.InvalidInput)
            {
                return false;
            }
        });
}

internal sealed class ListAuditRecordsAuthorizer(IdentityAccess access) : IRequestAuthorizer<ListAuditRecords>
{
    public async ValueTask AuthorizeAsync(ListAuditRecords request, OperationContext context, CancellationToken cancellationToken) =>
        await access.RequireAsync(context, Permissions.AuditRead, GrantLock.None, cancellationToken).ConfigureAwait(false);
}

internal sealed class ListAuditRecordsHandler(DatabaseSession session) : Mediator.IQueryHandler<ListAuditRecords, Page<AuditView>>
{
    public async ValueTask<Page<AuditView>> Handle(ListAuditRecords query, CancellationToken cancellationToken)
    {
        var size = query.Size;
        var after = query.After;
        await using var command = session.Sql("""
            SELECT id, action, resource_type, resource_id, actor_id, request_id, correlation_id, occurred_at
            FROM audit_records
            WHERE resource_type LIKE 'identity.%'
              AND ($1::uuid IS NULL OR resource_id = $1)
              AND ($2::timestamptz IS NULL OR (occurred_at, id) < ($2, $3))
            ORDER BY occurred_at DESC, id DESC LIMIT $4
            """)
            .With(query.ResourceId, NpgsqlDbType.Uuid).With(after?.At, NpgsqlDbType.TimestampTz).With(after?.Id, NpgsqlDbType.Uuid)
            .With(size.FetchLimit);
        var rows = new List<AuditView>();
        await using (var reader = await command.ExecuteReaderAsync(cancellationToken).ConfigureAwait(false))
        {
            while (await reader.ReadAsync(cancellationToken).ConfigureAwait(false))
            {
                rows.Add(new AuditView(
                    reader.GetGuid(0), reader.GetString(1), reader.GetString(2), reader.GetGuid(3), IdentityAccess.NullableGuid(reader, 4),
                    reader.GetGuid(5), reader.GetGuid(6), reader.GetFieldValue<DateTimeOffset>(7)));
            }
        }
        string? next = null;
        if (rows.Count > size.Value)
        {
            rows.RemoveRange(size.Value, rows.Count - size.Value);
            next = KeysetCursor.Encode(new KeysetCursor<string, Guid>(ListAuditRecords.SortKey(rows[^1].OccurredAt), rows[^1].Id), query.CursorScope);
        }
        return new Page<AuditView>(rows, next);
    }
}
