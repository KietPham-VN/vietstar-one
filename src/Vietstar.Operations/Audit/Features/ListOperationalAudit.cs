using System.Data.Common;
using System.Globalization;
using System.Text.Json;
using FluentValidation;
using Mediator;
using NpgsqlTypes;
using Vietstar.Application;
using Vietstar.Database;
using Vietstar.SharedKernel;

namespace Vietstar.Operations.Audit.Features;

/// <summary>
/// The operational audit trail (ADR 0015, point 7; US-POS-068): records of <c>operations.*</c> resources, newest first,
/// keyset-paged, filtered by branch, action and business dates. A holder of <c>operations.audit.read</c> at Global reads
/// every record, including those without a branch; a holder at branches reads the records of those branches only, and a
/// branch filter outside them is refused (AC-US-POS-005-05, 068-08). The page names what its identifiers point to, read
/// when the trail is listed: the trail itself stores identifiers only.
/// </summary>
public sealed record ListOperationalAudit(
    Guid? BranchId = null, string? Action = null, DateOnly? From = null, DateOnly? To = null, int PageSize = 0, string PageToken = "")
    : IAppQuery<OperationalAuditPage>, IAnyBranchRequest
{
    public const int DefaultPageSize = 50;
    public const int MaxPageSize = 200;

    static string IAppQuery<OperationalAuditPage>.Name => "operations.audit.list";

    internal PageSize Size => Application.PageSize.From(PageSize == 0 ? DefaultPageSize : PageSize, MaxPageSize);

    /// <summary>The filters a page token is bound to; the caller's branches are applied to every page regardless.</summary>
    internal string CursorScope => CanonicalJson.Array().Text("operations-audit-v1")
        .Text(BranchId?.ToString("D") ?? string.Empty).Text(Action ?? string.Empty)
        .Text(From?.ToString("O", CultureInfo.InvariantCulture) ?? string.Empty).Text(To?.ToString("O", CultureInfo.InvariantCulture) ?? string.Empty)
        .EndArray().ToString();
}

/// <summary>One audit record as the operational audit screen shows it; <see cref="Detail"/> is the typed detail as JSON.</summary>
public sealed record OperationalAuditView(
    Guid Id,
    DateTimeOffset OccurredAt,
    string Action,
    string ResourceType,
    Guid ResourceId,
    Guid? BranchId,
    Guid? ActorId,
    string? ActorName,
    string Outcome,
    string? ReasonCode,
    string? Note,
    string? Detail,
    Guid CorrelationId);

/// <summary>
/// A page of the trail. <see cref="Names"/> gives, by identifier, what the records' resources and the identifiers in their
/// detail are called now: a menu item, size, category, modifier or ingredient by its name, an order by its number, a
/// branch by its code and name. An identifier that names nothing readable (a payment, a shift) is absent.
/// </summary>
public sealed record OperationalAuditPage(IReadOnlyList<OperationalAuditView> Rows, string? NextPageToken, IReadOnlyDictionary<Guid, string> Names);

internal sealed class ListOperationalAuditValidator : AbstractValidator<ListOperationalAudit>
{
    public ListOperationalAuditValidator()
    {
        RuleFor(x => x.Action).Matches("^operations\\.[a-z_]+\\.[a-z_]+$").When(x => x.Action is not null);
        RuleFor(x => x.PageSize).InclusiveBetween(0, ListOperationalAudit.MaxPageSize);
        RuleFor(x => x).Must(x => x.From is not { } from || x.To is not { } to || from <= to).WithName("To");
    }
}

internal sealed class ListOperationalAuditAuthorizer(IAccessControl access) : IRequestAuthorizer<ListOperationalAudit>
{
    public async ValueTask AuthorizeAsync(ListOperationalAudit request, OperationContext context, CancellationToken cancellationToken)
    {
        var branches = await OperationsAccess.BranchesAsync(access, context, OperationsPermissions.AuditRead, cancellationToken).ConfigureAwait(false);
        if (request.BranchId is { } branch && !branches.Covers(branch))
        {
            throw new VietstarException(ErrorCode.PermissionDenied);
        }
    }
}

internal sealed class ListOperationalAuditHandler(DatabaseSession session, IAccessControl access, IRequestContext request, IStaffDirectory staff)
    : IQueryHandler<ListOperationalAudit, OperationalAuditPage>
{
    public async ValueTask<OperationalAuditPage> Handle(ListOperationalAudit query, CancellationToken cancellationToken)
    {
        var allowed = await OperationsAccess.BranchesAsync(access, request.Current, OperationsPermissions.AuditRead, cancellationToken).ConfigureAwait(false);
        var size = query.Size;
        (DateTimeOffset At, Guid Id)? after = null;
        if (!string.IsNullOrEmpty(query.PageToken))
        {
            var cursor = KeysetCursor.Decode<long, Guid>(query.PageToken, query.CursorScope);
            after = (DateTimeOffset.UnixEpoch.AddTicks(cursor.SortKey * 10), cursor.TieBreaker);
        }
        DateTimeOffset? from = query.From is { } f ? BusinessDate.Start(f) : null;
        DateTimeOffset? to = query.To is { } t ? BusinessDate.Start(t.AddDays(1)) : null;
        await using var command = session.Sql(
            """
            SELECT id, occurred_at, action, resource_type, resource_id, branch_id, actor_id, outcome, reason_code, note, detail::text, correlation_id
            FROM audit_records
            WHERE resource_type LIKE 'operations.%'
              AND ($1 OR branch_id = ANY($2))
              AND ($3::uuid IS NULL OR branch_id = $3)
              AND ($4::text IS NULL OR action = $4)
              AND ($5::timestamptz IS NULL OR occurred_at >= $5)
              AND ($6::timestamptz IS NULL OR occurred_at < $6)
              AND ($7::timestamptz IS NULL OR (occurred_at, id) < ($7, $8))
            ORDER BY occurred_at DESC, id DESC
            LIMIT $9
            """)
            .With(allowed.All).With(allowed.Branches.ToArray())
            .WithNullable(query.BranchId, NpgsqlDbType.Uuid).WithNullable(query.Action, NpgsqlDbType.Text)
            .WithNullable(from, NpgsqlDbType.TimestampTz).WithNullable(to, NpgsqlDbType.TimestampTz)
            .WithNullable(after?.At, NpgsqlDbType.TimestampTz).WithNullable(after?.Id, NpgsqlDbType.Uuid)
            .With(size.FetchLimit);
        var rows = new List<OperationalAuditView>();
        await using (var reader = await command.ExecuteReaderAsync(cancellationToken).ConfigureAwait(false))
        {
            while (await reader.ReadAsync(cancellationToken).ConfigureAwait(false))
            {
                rows.Add(Row(reader));
            }
        }
        string? next = null;
        if (rows.Count > size.Value)
        {
            rows.RemoveAt(rows.Count - 1);
            var last = rows[^1];
            next = KeysetCursor.Encode(new KeysetCursor<long, Guid>((last.OccurredAt - DateTimeOffset.UnixEpoch).Ticks / 10, last.Id), query.CursorScope);
        }
        var names = await staff.DisplayNamesAsync([.. rows.Where(r => r.ActorId is not null).Select(r => r.ActorId!.Value)], cancellationToken)
            .ConfigureAwait(false);
        return new OperationalAuditPage(
            [.. rows.Select(r => r.ActorId is { } actor && names.TryGetValue(actor, out var name) ? r with { ActorName = name } : r)], next,
            await NamesAsync(rows, cancellationToken).ConfigureAwait(false));
    }

    /// <summary>The names of the records' resources and of the identifiers in their detail, as they are now.</summary>
    private async ValueTask<IReadOnlyDictionary<Guid, string>> NamesAsync(List<OperationalAuditView> rows, CancellationToken cancellationToken)
    {
        var ids = new HashSet<Guid>();
        foreach (var row in rows)
        {
            ids.Add(row.ResourceId);
            if (row.Detail is not null)
            {
                using var detail = JsonDocument.Parse(row.Detail);
                Collect(detail.RootElement, ids);
            }
        }
        var names = new Dictionary<Guid, string>();
        if (ids.Count == 0)
        {
            return names;
        }
        await using var command = session.Sql(
            """
            SELECT id, name FROM operations_menu_categories WHERE id = ANY($1)
            UNION ALL SELECT id, name FROM operations_menu_items WHERE id = ANY($1)
            UNION ALL SELECT v.id, CASE WHEN v.name = '' THEN i.name ELSE i.name || ' · ' || v.name END
                FROM operations_menu_variants v JOIN operations_menu_items i ON i.id = v.item_id WHERE v.id = ANY($1)
            UNION ALL SELECT id, name FROM operations_modifier_groups WHERE id = ANY($1)
            UNION ALL SELECT id, name FROM operations_modifiers WHERE id = ANY($1)
            UNION ALL SELECT id, name FROM operations_ingredients WHERE id = ANY($1)
            UNION ALL SELECT id, code || ' · ' || name FROM operations_branches WHERE id = ANY($1)
            UNION ALL SELECT id, code FROM operations_tables WHERE id = ANY($1)
            UNION ALL SELECT o.id, b.code || '-' || CASE WHEN o.number < 1000 THEN lpad(o.number::text, 4, '0') ELSE o.number::text END
                FROM operations_orders o JOIN operations_branches b ON b.id = o.branch_id WHERE o.id = ANY($1)
            UNION ALL SELECT id, CASE WHEN variant_name = '' THEN item_name ELSE item_name || ' · ' || variant_name END
                FROM operations_order_lines WHERE id = ANY($1)
            """)
            .With(ids.ToArray());
        await using var reader = await command.ExecuteReaderAsync(cancellationToken).ConfigureAwait(false);
        while (await reader.ReadAsync(cancellationToken).ConfigureAwait(false))
        {
            names[reader.GetGuid(0)] = reader.GetString(1);
        }
        return names;
    }

    /// <summary>The identifiers of a detail: its string values that are UUIDs, at the top level and inside a change.</summary>
    private static void Collect(JsonElement element, HashSet<Guid> ids)
    {
        if (element.ValueKind == JsonValueKind.Object)
        {
            foreach (var property in element.EnumerateObject())
            {
                Collect(property.Value, ids);
            }
        }
        else if (element.ValueKind == JsonValueKind.String && element.TryGetGuid(out var id))
        {
            ids.Add(id);
        }
    }

    private static OperationalAuditView Row(DbDataReader reader) => new(
        reader.GetGuid(0), reader.GetFieldValue<DateTimeOffset>(1), reader.GetString(2), reader.GetString(3), reader.GetGuid(4),
        reader.IsDBNull(5) ? null : reader.GetGuid(5), reader.IsDBNull(6) ? null : reader.GetGuid(6), null, reader.GetString(7),
        reader.IsDBNull(8) ? null : reader.GetString(8), reader.IsDBNull(9) ? null : reader.GetString(9),
        reader.IsDBNull(10) ? null : reader.GetString(10), reader.GetGuid(11));
}
