using System.Data.Common;
using Npgsql;
using NpgsqlTypes;
using Vietstar.Application;
using Vietstar.Catalog.Domain;
using Vietstar.Catalog.Views;
using Vietstar.Database;
using Vietstar.SharedKernel;

namespace Vietstar.Catalog.Persistence;

/// <summary>
/// Lead reads and the row steps the lead commands share. Every staff read and change treats a lead whose
/// <c>expires_at</c> has passed as gone, even before the worker deletes it.
/// </summary>
internal static class LeadStore
{
    public const int MaxPageSize = 100;

    private const string Columns =
        "id, name, phone, note, source, zalo_status, zalo_checked_at, contacted_at, created_at, expires_at, version";

    /// <summary>The consent wording in effect at <paramref name="now"/>: the latest one whose start has passed.</summary>
    public static async Task<LeadConsentView> CurrentConsentAsync(DatabaseSession session, DateTimeOffset now, CancellationToken cancellationToken)
    {
        await using var command = session.Sql(
            "SELECT version, text FROM catalog_lead_consents WHERE effective_from <= $1 ORDER BY effective_from DESC LIMIT 1");
        command.Parameters.AddWithValue(now);
        await using var reader = await command.ExecuteReaderAsync(cancellationToken).ConfigureAwait(false);
        // The first wording is seeded by the migration that creates the table; none means a broken database.
        return await reader.ReadAsync(cancellationToken).ConfigureAwait(false)
            ? new LeadConsentView(reader.GetString(0), reader.GetString(1))
            : throw new VietstarException(ErrorCode.Internal);
    }

    /// <summary>Locks a live lead (<c>FOR UPDATE</c>) and checks the caller's expected version.</summary>
    public static async Task LockAsync(DatabaseSession session, Guid lead, long expectedVersion, DateTimeOffset now, CancellationToken cancellationToken)
    {
        await using var command = session.Sql("SELECT version FROM catalog_leads WHERE id = $1 AND expires_at > $2 FOR UPDATE");
        command.Parameters.AddWithValue(lead);
        command.Parameters.AddWithValue(now);
        var version = await command.ExecuteScalarAsync(cancellationToken).ConfigureAwait(false) as long?
            ?? throw new VietstarException(ErrorCode.NotFound);
        if (version != expectedVersion)
        {
            throw new VietstarException(ErrorCode.ConcurrencyConflict);
        }
    }

    public static async Task<LeadView> ReloadAsync(DatabaseSession session, Guid lead, CancellationToken cancellationToken)
    {
        await using var command = session.Sql($"SELECT {Columns} FROM catalog_leads WHERE id = $1");
        command.Parameters.AddWithValue(lead);
        await using var reader = await command.ExecuteReaderAsync(cancellationToken).ConfigureAwait(false);
        return await reader.ReadAsync(cancellationToken).ConfigureAwait(false) ? View(reader) : throw new VietstarException(ErrorCode.Internal);
    }

    /// <summary>Live leads, newest first, optionally filtered; keyset pages on <c>(created_at, id)</c>.</summary>
    public static async Task<LeadPage> ListAsync(
        DatabaseSession session, ZaloStatus? zalo, bool? contacted, int pageSize, string? pageToken, DateTimeOffset now,
        CancellationToken cancellationToken)
    {
        var size = PageSize.From(pageSize, MaxPageSize);
        var scope = $"catalog-leads-v1|{zalo?.Code()}|{contacted switch { true => "yes", false => "no", null => "" }}";
        var after = string.IsNullOrEmpty(pageToken) ? null : KeysetCursor.Decode<DateTimeOffset, Guid>(pageToken, scope);
        await using var command = session.Sql(
            $"""
            SELECT {Columns} FROM catalog_leads
            WHERE expires_at > $1
              AND ($2::text IS NULL OR zalo_status = $2)
              AND ($3::boolean IS NULL OR (contacted_at IS NOT NULL) = $3)
              AND ($4::timestamptz IS NULL OR (created_at, id) < ($4, $5))
            ORDER BY created_at DESC, id DESC
            LIMIT $6
            """);
        command.Parameters.AddWithValue(now);
        command.Parameters.Add(Typed(NpgsqlDbType.Text, zalo?.Code()));
        command.Parameters.Add(Typed(NpgsqlDbType.Boolean, contacted));
        command.Parameters.Add(Typed(NpgsqlDbType.TimestampTz, after?.SortKey.ToUniversalTime()));
        command.Parameters.Add(Typed(NpgsqlDbType.Uuid, after?.TieBreaker));
        command.Parameters.AddWithValue((long)size.FetchLimit);
        var rows = new List<LeadView>(size.FetchLimit);
        await using (var reader = await command.ExecuteReaderAsync(cancellationToken).ConfigureAwait(false))
        {
            while (await reader.ReadAsync(cancellationToken).ConfigureAwait(false))
            {
                rows.Add(View(reader));
            }
        }
        string? next = null;
        if (rows.Count > size.Value)
        {
            rows.RemoveRange(size.Value, rows.Count - size.Value);
            var last = rows[^1];
            next = KeysetCursor.Encode(new KeysetCursor<DateTimeOffset, Guid>(last.CreatedAt, last.Id), scope);
        }
        return new LeadPage(rows, next);
    }

    private static LeadView View(DbDataReader reader) => new(
        reader.GetGuid(0),
        reader.GetString(1),
        reader.GetString(2),
        reader.GetString(3),
        LeadCodes.StoredSource(reader.GetString(4)),
        LeadCodes.StoredZalo(reader.GetString(5)),
        reader.IsDBNull(6) ? null : reader.GetFieldValue<DateTimeOffset>(6),
        reader.IsDBNull(7) ? null : reader.GetFieldValue<DateTimeOffset>(7),
        reader.GetFieldValue<DateTimeOffset>(8),
        reader.GetFieldValue<DateTimeOffset>(9),
        reader.GetInt64(10));

    private static NpgsqlParameter Typed(NpgsqlDbType type, object? value) =>
        new() { NpgsqlDbType = type, Value = value ?? DBNull.Value };
}
