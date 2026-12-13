using System.Text;
using Npgsql;

namespace Vietstar.TestSupport;

/// <summary>
/// A normalized, order-independent description of a database schema read from the catalogs (columns, defaults,
/// generated expressions, constraints, indexes, functions, extensions). Two databases with equal dumps have the
/// same schema for the application.
/// </summary>
public static class SchemaDump
{
    private static readonly string[] Queries =
    [
        """
        SELECT 'column ' || c.relname || '.' || a.attname || ' ' || format_type(a.atttypid, a.atttypmod)
            || CASE WHEN a.attnotnull THEN ' not null' ELSE '' END
            || COALESCE(' collate ' || NULLIF(co.collname, 'default'), '')
            || COALESCE(CASE WHEN a.attgenerated = 's' THEN ' generated ' ELSE ' default ' END || pg_get_expr(d.adbin, d.adrelid), '')
        FROM pg_attribute a
        JOIN pg_class c ON c.oid = a.attrelid AND c.relkind = 'r'
        JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
        LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
        LEFT JOIN pg_collation co ON co.oid = a.attcollation AND a.attcollation <> 0
        WHERE a.attnum > 0 AND NOT a.attisdropped AND c.relname NOT IN ('__EFMigrationsHistory', '_sqlx_migrations')
        """,
        """
        SELECT 'constraint ' || c.relname || ' ' || con.conname || ' ' || pg_get_constraintdef(con.oid)
            || CASE WHEN con.condeferrable THEN ' deferrable' ELSE '' END
        FROM pg_constraint con
        JOIN pg_class c ON c.oid = con.conrelid
        JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
        WHERE c.relname NOT IN ('__EFMigrationsHistory', '_sqlx_migrations')
        """,
        """
        SELECT 'index ' || indexdef FROM pg_indexes
        WHERE schemaname = 'public' AND tablename NOT IN ('__EFMigrationsHistory', '_sqlx_migrations')
        """,
        """
        SELECT 'function ' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ') ' || md5(pg_get_functiondef(p.oid))
        FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace AND n.nspname = 'public'
        WHERE NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e')
        """,
        "SELECT 'extension ' || extname FROM pg_extension",
        """
        SELECT 'trigger ' || tgrelid::regclass || ' ' || tgname || ' ' || md5(pg_get_triggerdef(oid))
        FROM pg_trigger WHERE NOT tgisinternal
        """,
    ];

    public static async Task<string> ReadAsync(string connectionString, CancellationToken cancellationToken = default)
    {
        var lines = new List<string>();
        await using var connection = new NpgsqlConnection(connectionString);
        await connection.OpenAsync(cancellationToken).ConfigureAwait(false);
        foreach (var query in Queries)
        {
            await using var command = new NpgsqlCommand(query, connection);
            await using var reader = await command.ExecuteReaderAsync(cancellationToken).ConfigureAwait(false);
            while (await reader.ReadAsync(cancellationToken).ConfigureAwait(false))
            {
                lines.Add(reader.GetString(0));
            }
        }
        lines.Sort(StringComparer.Ordinal);
        return new StringBuilder().AppendJoin('\n', lines).ToString();
    }
}
