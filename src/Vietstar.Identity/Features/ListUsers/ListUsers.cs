using FluentValidation;
using NpgsqlTypes;
using Vietstar.Application;
using Vietstar.Database;
using Vietstar.Database.Pipeline;
using Vietstar.Identity.Access;
using Vietstar.Identity.Domain;
using Vietstar.Identity.Views;
using Vietstar.SharedKernel;

namespace Vietstar.Identity.Features.ListUsers;

/// <summary>
/// Users ordered by username, keyset-paged (legacy cursor scope <c>["users-v1", status, pattern]</c>), or by display
/// name, creation or last change (<see cref="Sort"/>, a <see cref="ListSort"/>) with the ID as tie-breaker. The search
/// matches username, email or display name, case-insensitively; <c>%</c>, <c>_</c> and <c>\</c> match literally.
/// </summary>
public sealed record ListUsers(int PageSize = 0, string PageToken = "", string Search = "", string Status = "", string Sort = "")
    : IAppQuery<Page<UserView>>
{
    public const int DefaultPageSize = 50;
    public const int MaxPageSize = 200;

    static string IAppQuery<Page<UserView>>.Name => "identity.users.list";

    internal string? StatusFilter()
    {
        if (Status is "")
        {
            return null;
        }
        return UserStatuses.Parse(Status) is not null ? Status : throw new VietstarException(ErrorCode.InvalidInput);
    }

    internal string? Pattern() => TextFilter.Pattern(Search);

    internal ListSort? Order => ListSort.Parse(Sort, "display_name", "created_at", "updated_at");

    internal string CursorScope => Order is { } order
        ? ListSort.ScopeOf("users-v2", CanonicalJson.Array().Text(order.ToString()).Text(StatusFilter() ?? string.Empty).Text(Pattern() ?? string.Empty).EndArray())
        : CursorScopeOf(StatusFilter(), Pattern());

    internal static string CursorScopeOf(string? status, string? pattern)
    {
        var json = CanonicalJson.Array().Text("users-v1");
        json = status is null ? json.Null() : json.Text(status);
        json = pattern is null ? json.Null() : json.Text(pattern);
        return json.EndArray().ToString();
    }

    internal PageSize Size => Application.PageSize.From(PageSize == 0 ? DefaultPageSize : PageSize, MaxPageSize);

    internal KeysetCursor<string, Guid>? After =>
        string.IsNullOrEmpty(PageToken) ? null : KeysetCursor.Decode<string, Guid>(PageToken, CursorScope);
}

internal sealed class ListUsersValidator : AbstractValidator<ListUsers>
{
    public ListUsersValidator() =>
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

internal sealed class ListUsersAuthorizer(IdentityAccess access) : IRequestAuthorizer<ListUsers>
{
    public async ValueTask AuthorizeAsync(ListUsers request, OperationContext context, CancellationToken cancellationToken) =>
        await access.RequireAsync(context, Permissions.UsersRead, GrantLock.None, cancellationToken).ConfigureAwait(false);
}

internal sealed class ListUsersHandler(DatabaseSession session) : Mediator.IQueryHandler<ListUsers, Page<UserView>>
{
    public async ValueTask<Page<UserView>> Handle(ListUsers query, CancellationToken cancellationToken)
    {
        var size = query.Size;
        var after = query.After;
        // Without an order: by username, as the legacy lists were. The key is constant text, never the caller's.
        var (key, type) = query.Order?.Key switch
        {
            null => ("username", "text"),
            "display_name" => ($"display_name COLLATE {ListSort.TextCollation}", "text"),
            "created_at" => ("created_at", "timestamptz"),
            _ => ("updated_at", "timestamptz"),
        };
        var order = query.Order ?? new ListSort("username", false);
        await using var command = session.Sql($"""
            SELECT {IdentityViews.UserColumns} FROM identity_users
            WHERE ($1::text IS NULL OR status = $1)
              AND ($2::text IS NULL OR username LIKE $2 OR email LIKE $2 OR lower(display_name) LIKE $2)
              AND ($3::text IS NULL OR ({key}, id) {order.After} ($3::text::{type}, $4))
            ORDER BY {key} {order.Direction}, id {order.Direction} LIMIT $5
            """)
            .With(query.StatusFilter(), NpgsqlDbType.Text).With(query.Pattern(), NpgsqlDbType.Text)
            .With(after?.SortKey, NpgsqlDbType.Text).With(after?.TieBreaker, NpgsqlDbType.Uuid).With(size.FetchLimit);
        var rows = new List<UserView>();
        await using (var reader = await command.ExecuteReaderAsync(cancellationToken).ConfigureAwait(false))
        {
            while (await reader.ReadAsync(cancellationToken).ConfigureAwait(false))
            {
                rows.Add(IdentityViews.ReadUser(reader));
            }
        }
        string? next = null;
        if (rows.Count > size.Value)
        {
            rows.RemoveRange(size.Value, rows.Count - size.Value);
            next = KeysetCursor.Encode(new KeysetCursor<string, Guid>(SortKey(rows[^1], order.Key), rows[^1].Id), query.CursorScope);
        }
        return new Page<UserView>(rows, next);
    }

    private static string SortKey(UserView user, string key) => key switch
    {
        "display_name" => user.DisplayName,
        "created_at" => Rfc3339Converter.Format(user.CreatedAt),
        "updated_at" => Rfc3339Converter.Format(user.UpdatedAt),
        _ => user.Username,
    };
}
