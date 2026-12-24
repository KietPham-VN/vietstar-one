using Npgsql;

namespace Vietstar.Database;

/// <summary>Connection settings shared by the server, worker and admin CLI.</summary>
public sealed record DatabaseOptions
{
    /// <summary>The <c>postgres://</c> URL (or an Npgsql keyword connection string).</summary>
    public required string Url { get; init; }

    public int MaxPoolSize { get; init; } = 16;

    /// <summary>Connections kept open, with their prepared statements, when nobody uses them.</summary>
    public int MinPoolSize { get; init; }

    public TimeSpan AcquireTimeout { get; init; } = TimeSpan.FromSeconds(5);

    public TimeSpan StatementTimeout { get; init; } = TimeSpan.FromSeconds(30);

    public TimeSpan LockTimeout { get; init; } = TimeSpan.FromSeconds(10);

    public TimeSpan IdleInTransactionTimeout { get; init; } = TimeSpan.FromSeconds(60);

    public string ApplicationName { get; init; } = "vietstar";

    /// <summary>Prepared statements kept per connection (0 turns automatic preparation off).</summary>
    public int MaxAutoPrepare { get; init; } = 128;

    /// <summary>Builds the Npgsql connection string with the legacy session limits applied to every connection.</summary>
    public string ConnectionString()
    {
        var builder = PostgresUrl.ToBuilder(Url);
        builder.MaxPoolSize = MaxPoolSize;
        builder.MinPoolSize = Math.Min(MinPoolSize, MaxPoolSize);
        builder.Timeout = (int)Math.Ceiling(AcquireTimeout.TotalSeconds);
        builder.ApplicationName ??= ApplicationName;
        // Statements run more than once are prepared once per connection, as sqlx did for the Rust server: the
        // session check and the PBAC queries of every request are parsed and planned once, not on every call.
        builder.MaxAutoPrepare = MaxAutoPrepare;
        builder.AutoPrepareMinUsages = 2;
        builder.Options = string.Join(' ',
            $"-c statement_timeout={(long)StatementTimeout.TotalMilliseconds}",
            $"-c lock_timeout={(long)LockTimeout.TotalMilliseconds}",
            $"-c idle_in_transaction_session_timeout={(long)IdleInTransactionTimeout.TotalMilliseconds}");
        return builder.ConnectionString;
    }
}

/// <summary>Converts the <c>postgres://user:password@host:port/database?sslmode=…</c> URLs the secrets hold.</summary>
public static class PostgresUrl
{
    public static NpgsqlConnectionStringBuilder ToBuilder(string url)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(url);
        if (!url.StartsWith("postgres://", StringComparison.Ordinal) && !url.StartsWith("postgresql://", StringComparison.Ordinal))
        {
            // IDE0028 offers [with(url)]: the constructor parses a connection string, which the collection expression hides.
#pragma warning disable IDE0028
            return new NpgsqlConnectionStringBuilder(url);
#pragma warning restore IDE0028
        }
        var uri = new Uri(url);
        var builder = new NpgsqlConnectionStringBuilder
        {
            Host = uri.Host,
            Port = uri.IsDefaultPort || uri.Port <= 0 ? 5432 : uri.Port,
            Database = Uri.UnescapeDataString(uri.AbsolutePath.TrimStart('/')),
        };
        if (!string.IsNullOrEmpty(uri.UserInfo))
        {
            var separator = uri.UserInfo.IndexOf(':', StringComparison.Ordinal);
            builder.Username = Uri.UnescapeDataString(separator < 0 ? uri.UserInfo : uri.UserInfo[..separator]);
            if (separator >= 0)
            {
                builder.Password = Uri.UnescapeDataString(uri.UserInfo[(separator + 1)..]);
            }
        }
        foreach (var pair in uri.Query.TrimStart('?').Split('&', StringSplitOptions.RemoveEmptyEntries))
        {
            var parts = pair.Split('=', 2);
            var key = Uri.UnescapeDataString(parts[0]);
            var value = parts.Length > 1 ? Uri.UnescapeDataString(parts[1]) : string.Empty;
            switch (key)
            {
                case "sslmode":
                    builder.SslMode = Enum.Parse<SslMode>(value.Replace("-", string.Empty, StringComparison.Ordinal), ignoreCase: true);
                    break;
                case "application_name":
                    builder.ApplicationName = value;
                    break;
                default:
                    throw new InvalidOperationException($"DATABASE_URL: unsupported parameter {key}");
            }
        }
        return builder;
    }
}
