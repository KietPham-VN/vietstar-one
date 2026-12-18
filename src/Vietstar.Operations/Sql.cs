using Npgsql;
using NpgsqlTypes;

namespace Vietstar.Operations;

/// <summary>Positional parameters for the module's SQL.</summary>
internal static class Sql
{
    public static NpgsqlCommand With<T>(this NpgsqlCommand command, T value) where T : notnull
    {
        command.Parameters.AddWithValue(value);
        return command;
    }

    /// <summary>A parameter that may be null, with its type so that null binds.</summary>
    public static NpgsqlCommand WithNullable(this NpgsqlCommand command, object? value, NpgsqlDbType type)
    {
        command.Parameters.Add(new NpgsqlParameter { Value = value ?? DBNull.Value, NpgsqlDbType = type });
        return command;
    }
}
