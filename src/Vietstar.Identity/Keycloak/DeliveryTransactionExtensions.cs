using System.Data.Common;
using Npgsql;
using Vietstar.Outbox;

namespace Vietstar.Identity.Keycloak;

/// <summary>
/// The narrow statement API consumers use on a <see cref="DeliveryTransaction"/>: positional <c>$1..$n</c>
/// parameters, null as <see cref="DBNull"/>. It mirrors the upcoming <c>ExecuteAsync</c> / <c>ScalarAsync</c> /
/// <c>QueryAsync</c> members of <see cref="DeliveryTransaction"/>, so the provisioning consumers never touch a raw
/// command, connection or transaction; once those members exist this file is deleted.
/// </summary>
internal static class DeliveryTransactionExtensions
{
    public static async Task<int> ExecuteAsync(this DeliveryTransaction transaction, string sql, CancellationToken cancellationToken, params object?[] parameters)
    {
        await using var command = Prepare(transaction, sql, parameters);
        return await command.ExecuteNonQueryAsync(cancellationToken).ConfigureAwait(false);
    }

    public static async Task<T?> ScalarAsync<T>(this DeliveryTransaction transaction, string sql, CancellationToken cancellationToken, params object?[] parameters)
    {
        await using var command = Prepare(transaction, sql, parameters);
        var value = await command.ExecuteScalarAsync(cancellationToken).ConfigureAwait(false);
        return value is null or DBNull ? default : (T)value;
    }

    public static async Task<IReadOnlyList<T>> QueryAsync<T>(
        this DeliveryTransaction transaction, string sql, Func<DbDataReader, T> map, CancellationToken cancellationToken, params object?[] parameters)
    {
        ArgumentNullException.ThrowIfNull(map);
        await using var command = Prepare(transaction, sql, parameters);
        await using var reader = await command.ExecuteReaderAsync(cancellationToken).ConfigureAwait(false);
        var rows = new List<T>();
        while (await reader.ReadAsync(cancellationToken).ConfigureAwait(false))
        {
            rows.Add(map(reader));
        }
        return rows;
    }

    private static NpgsqlCommand Prepare(DeliveryTransaction transaction, string sql, object?[] parameters)
    {
        ArgumentNullException.ThrowIfNull(transaction);
        var command = transaction.Sql(sql);
        foreach (var parameter in parameters)
        {
            command.Parameters.Add(new NpgsqlParameter { Value = parameter ?? DBNull.Value });
        }
        return command;
    }
}
