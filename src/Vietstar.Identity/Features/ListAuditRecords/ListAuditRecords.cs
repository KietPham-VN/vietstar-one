using System.Globalization;
using FluentValidation;
using NpgsqlTypes;
using Vietstar.Application;
using Vietstar.Database;
using Vietstar.Database.Pipeline;
using Vietstar.Identity.Access;
using Vietstar.Identity.Domain;
using Vietstar.Identity.Views;
using Vietstar.SharedKernel;

namespace Vietstar.Identity.Features.ListAuditRecords;

/// <summary>
/// Identity audit records, newest first, keyset-paged (legacy cursor scope <c>["audit-v1", resource]</c>; the sort
/// key is the RFC 3339 timestamp exactly as the legacy release wrote it). <c>Search</c> keeps the records whose actor,
/// resource name, resource detail or action code contains the text, whose action is one of <c>SearchActions</c> (the
/// actions the screen calls by such a name) or whose resource has it as identifier; a page token of a search carries the
/// pattern as a third element. The other filters narrow the list further; with one of them, or oldest first, the token's
/// scope is <see cref="ListSort.ScopeOf"/> of them all.
/// </summary>
public sealed record ListAuditRecords(
    int PageSize = 0,
    string PageToken = "",
    Guid? ResourceId = null,
    string? Search = null,
    IReadOnlyList<string>? SearchActions = null,
    string? Action = null,
    string? Actor = null,
    AuditActorKind ActorKind = AuditActorKind.Any,
    string? ResourceType = null,
    DateOnly? From = null,
    DateOnly? To = null,
    bool OldestFirst = false)
    : IAppQuery<Page<AuditView>>
{
    static string IAppQuery<Page<AuditView>>.Name => "identity.audit.list";

    /// <summary>
    /// What the staff interface calls the built-in role, in lower case: its stored name is <c>Administrator</c> (role
    /// names are unique, case ignored), and a search for the name staff see must find its records too.
    /// </summary>
    internal const string AdministratorShownAs = "quản trị viên";

    internal string? Pattern => TextFilter.Pattern(Search);

    internal string? ActorPattern => TextFilter.Pattern(Actor);

    private bool Narrowed => TextFilter.NamedActions(Pattern, SearchActions).Length > 0 || Action is not null || ActorPattern is not null || ActorKind != AuditActorKind.Any
        || ResourceType is not null || From is not null || To is not null || OldestFirst;

    internal string CursorScope
    {
        get
        {
            if (Narrowed)
            {
                return ListSort.ScopeOf("audit-v2", CanonicalJson.Array().Text(ResourceId?.ToString() ?? string.Empty).Text(Pattern ?? string.Empty)
                    .Texts(TextFilter.NamedActions(Pattern, SearchActions)).Text(Action ?? string.Empty).Text(ActorPattern ?? string.Empty).Text(ActorKind.ToString())
                    .Text(ResourceType ?? string.Empty).Text(From?.ToString("O", CultureInfo.InvariantCulture) ?? string.Empty)
                    .Text(To?.ToString("O", CultureInfo.InvariantCulture) ?? string.Empty).Number(OldestFirst ? 1 : 0).EndArray());
            }
            var json = CanonicalJson.Array().Text("audit-v1");
            json = ResourceId is { } id ? json.Text(id.ToString()) : json.Null();
            return (Pattern is { } pattern ? json.Text(pattern) : json).EndArray().ToString();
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
    internal static string SortKey(DateTimeOffset at) => Rfc3339Converter.Format(at);
}

internal sealed class ListAuditRecordsValidator : AbstractValidator<ListAuditRecords>
{
    private const string ActionCode = "^identity\\.[a-z_]+\\.[a-z_]+$";

    public ListAuditRecordsValidator()
    {
        RuleFor(x => x.Action).Matches(ActionCode).When(x => x.Action is not null);
        RuleFor(x => x.ResourceType).Matches("^identity\\.[a-z_]+$").When(x => x.ResourceType is not null);
        RuleFor(x => x.ActorKind).IsInEnum();
        RuleFor(x => x.SearchActions).Must(static actions => actions is null || actions.Count <= TextFilter.MaxActions);
        RuleForEach(x => x.SearchActions).Matches(ActionCode);
        RuleFor(x => x).Must(static x => x.From is not { } from || x.To is not { } to || from <= to).WithName("To");
        RuleFor(x => x).Must(static query =>
        {
            try
            {
                _ = query.Size;
                _ = query.Pattern;
                _ = query.ActorPattern;
                _ = query.After;
                return true;
            }
            catch (VietstarException error) when (error.Code == ErrorCode.InvalidInput)
            {
                return false;
            }
        });
    }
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
        // The names are read as they are now: a role keeps its row when deleted and a grant when revoked, so only a
        // session that was cleaned up has none.
        var (compare, direction) = query.OldestFirst ? (">", "ASC") : ("<", "DESC");
        await using var command = session.Sql($"""
            SELECT r.id, r.action, r.resource_type, r.resource_id, r.actor_id, r.request_id, r.correlation_id, r.occurred_at,
                   r.actor_name, r.resource_name, r.resource_detail
            FROM (
                SELECT a.id, a.action, a.resource_type, a.resource_id, a.actor_id, a.request_id, a.correlation_id, a.occurred_at,
                       u.display_name AS actor_name,
                       CASE a.resource_type
                           WHEN 'identity.user' THEN (SELECT t.display_name FROM identity_users t WHERE t.id = a.resource_id)
                           WHEN 'identity.role' THEN (SELECT t.name FROM identity_roles t WHERE t.id = a.resource_id)
                           WHEN 'identity.session' THEN (
                               SELECT t.display_name FROM identity_sessions s JOIN identity_users t ON t.id = s.user_id WHERE s.id = a.resource_id)
                           WHEN 'identity.role_assignment' THEN (
                               SELECT t.display_name FROM identity_role_assignments g JOIN identity_users t ON t.id = g.user_id WHERE g.id = a.resource_id)
                           WHEN 'identity.permission_grant' THEN (
                               SELECT t.display_name FROM identity_permission_grants g JOIN identity_users t ON t.id = g.user_id WHERE g.id = a.resource_id)
                       END AS resource_name,
                       CASE a.resource_type
                           WHEN 'identity.role_assignment' THEN (
                               SELECT t.name FROM identity_role_assignments g JOIN identity_roles t ON t.id = g.role_id WHERE g.id = a.resource_id)
                           WHEN 'identity.permission_grant' THEN (SELECT g.permission_code FROM identity_permission_grants g WHERE g.id = a.resource_id)
                       END AS resource_detail
                FROM audit_records a
                LEFT JOIN identity_users u ON u.id = a.actor_id
                WHERE a.resource_type LIKE 'identity.%'
                  AND ($1::uuid IS NULL OR a.resource_id = $1)
                  AND ($2::timestamptz IS NULL OR (a.occurred_at, a.id) {compare} ($2, $3))
                  AND ($7::text IS NULL OR a.action = $7)
                  AND ($8::text IS NULL OR lower(u.display_name) LIKE $8)
                  AND CASE $9 WHEN 'User' THEN u.id IS NOT NULL WHEN 'System' THEN a.actor_id IS NULL
                      WHEN 'Unknown' THEN a.actor_id IS NOT NULL AND u.id IS NULL ELSE TRUE END
                  AND ($10::text IS NULL OR a.resource_type = $10)
                  AND ($11::timestamptz IS NULL OR a.occurred_at >= $11)
                  AND ($12::timestamptz IS NULL OR a.occurred_at < $12)
            ) r
            WHERE $5::text IS NULL OR lower(r.actor_name) LIKE $5 OR lower(r.resource_name) LIKE $5 OR lower(r.resource_detail) LIKE $5
               OR ($6 LIKE $5 AND 'Administrator' = CASE r.resource_type
                       WHEN 'identity.role' THEN r.resource_name WHEN 'identity.role_assignment' THEN r.resource_detail END)
               OR r.action LIKE $5 OR r.action = ANY($13) OR r.resource_id = $14
            ORDER BY r.occurred_at {direction}, r.id {direction} LIMIT $4
            """)
            .With(query.ResourceId, NpgsqlDbType.Uuid).With(after?.At, NpgsqlDbType.TimestampTz).With(after?.Id, NpgsqlDbType.Uuid)
            .With(size.FetchLimit).With(query.Pattern, NpgsqlDbType.Text).With(ListAuditRecords.AdministratorShownAs)
            .With(query.Action, NpgsqlDbType.Text).With(query.ActorPattern, NpgsqlDbType.Text).With(query.ActorKind.ToString())
            .With(query.ResourceType, NpgsqlDbType.Text)
            .With(query.From is { } from ? BusinessDate.Start(from) : null, NpgsqlDbType.TimestampTz)
            .With(query.To is { } to ? BusinessDate.Start(to.AddDays(1)) : null, NpgsqlDbType.TimestampTz)
            .With(TextFilter.NamedActions(query.Pattern, query.SearchActions)).With(TextFilter.Identifier(query.Search), NpgsqlDbType.Uuid);
        var rows = new List<AuditView>();
        await using (var reader = await command.ExecuteReaderAsync(cancellationToken).ConfigureAwait(false))
        {
            while (await reader.ReadAsync(cancellationToken).ConfigureAwait(false))
            {
                rows.Add(new AuditView(
                    reader.GetGuid(0), reader.GetString(1), reader.GetString(2), reader.GetGuid(3), IdentityAccess.NullableGuid(reader, 4),
                    reader.GetGuid(5), reader.GetGuid(6), reader.GetFieldValue<DateTimeOffset>(7), Text(reader, 8), Text(reader, 9), Text(reader, 10)));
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

    private static string? Text(Npgsql.NpgsqlDataReader reader, int ordinal) => reader.IsDBNull(ordinal) ? null : reader.GetString(ordinal);
}
