using System.Text;
using Microsoft.Extensions.Logging.Abstractions;
using Npgsql;
using Vietstar.Database;
using Vietstar.Database.Pipeline;
using Vietstar.SharedKernel;

namespace Vietstar.Foundation.Tests.Kernel;

public sealed class DatabaseUnitTests
{
    private static string? Run(string? value, string? file, Func<string, byte[]> read) => Settings.Resolve("SECRET", value, file, read);

    private static byte[] Unused(string path) => throw new InvalidOperationException("not read");

    [Fact]
    public void The_variable_is_used_when_no_file_is_named()
    {
        Assert.Equal("value", Run(" value ", null, Unused));
        Assert.Null(Run("  ", null, Unused));
        Assert.Null(Run(null, null, Unused));
    }

    [Fact]
    public void The_file_is_read_and_its_final_newline_dropped() =>
        Assert.Equal("postgresql://u:p@db/x", Run(null, "/run/secrets/secret", path =>
        {
            Assert.Equal("/run/secrets/secret", path);
            return Encoding.UTF8.GetBytes("postgresql://u:p@db/x\n");
        }));

    [Fact]
    public void Both_forms_an_empty_file_or_a_missing_file_are_refused_without_the_value()
    {
        var both = Assert.Throws<InvalidOperationException>(() => Run("in-env", "/run/secrets/secret", _ => "in-file"u8.ToArray()));
        Assert.Equal("set SECRET or SECRET_FILE, not both", both.Message);
        var empty = Assert.Throws<InvalidOperationException>(() => Run(null, "/run/secrets/secret", _ => " \n"u8.ToArray()));
        Assert.Equal("the file named by SECRET_FILE is empty", empty.Message);
        var missing = Assert.Throws<InvalidOperationException>(() => Run(null, "/run/secrets/secret", _ => throw new FileNotFoundException("secret-value-must-not-leak")));
        Assert.StartsWith("SECRET_FILE: cannot read /run/secrets/secret", missing.Message, StringComparison.Ordinal);
        Assert.DoesNotContain("secret-value-must-not-leak", missing.Message, StringComparison.Ordinal);
        Assert.Throws<InvalidOperationException>(() => Run(null, "/run/secrets/secret", _ => [0xff, 0xfe]));
    }

    [Theory]
    [InlineData("40001", ErrorCode.ConcurrencyConflict)]
    [InlineData("40P01", ErrorCode.ConcurrencyConflict)]
    [InlineData("23505", ErrorCode.Infrastructure)]
    [InlineData("23503", ErrorCode.Infrastructure)]
    [InlineData("08006", ErrorCode.Infrastructure)]
    public void Only_deadlocks_and_serialization_failures_are_retryable(string sqlState, ErrorCode expected) =>
        Assert.Equal(expected, DatabaseErrors.Classify(new PostgresException("x", "ERROR", "ERROR", sqlState), NullLogger.Instance).Code);

    [Fact]
    public void Receipt_scope_validates_and_hashes_the_key()
    {
        var caller = Guid.CreateVersion7();
        var scope = ReceiptScope.Create(caller, "catalog.products.create", "key-1");
        Assert.Equal(System.Security.Cryptography.SHA256.HashData("key-1"u8), scope.KeyHash);
        Assert.Throws<VietstarException>(() => ReceiptScope.Create(caller, "bad command", "k"));
        Assert.Throws<VietstarException>(() => ReceiptScope.Create(caller, "c", new string('k', 257)));
        Assert.Throws<VietstarException>(() => ReceiptScope.Create(caller, "c", "tab\tkey"));
        Assert.Throws<VietstarException>(() => ReceiptScope.Create(Guid.Empty, "c", "k"));
        Assert.NotEqual(scope.LockKey(), ReceiptScope.Create(caller, "catalog.products.create", "key-2").LockKey());
    }

    [Fact]
    public void Database_url_becomes_a_connection_string_with_the_legacy_session_limits()
    {
        var options = new DatabaseOptions { Url = "postgres://user:p%40ss@db.internal:5433/vietstar?sslmode=disable&application_name=vietstar-server" }; // NOSONAR: synthetic password the parser must decode
        var builder = new NpgsqlConnectionStringBuilder(options.ConnectionString());
        Assert.Equal("db.internal", builder.Host);
        Assert.Equal(5433, builder.Port);
        Assert.Equal("p@ss", builder.Password);
        Assert.Equal((0, 16), (builder.MinPoolSize, builder.MaxPoolSize));
        Assert.Equal((128, 2), (builder.MaxAutoPrepare, builder.AutoPrepareMinUsages));
        Assert.Contains("statement_timeout=30000", builder.Options, StringComparison.Ordinal);
        Assert.Contains("lock_timeout=10000", builder.Options, StringComparison.Ordinal);
        Assert.Contains("idle_in_transaction_session_timeout=60000", builder.Options, StringComparison.Ordinal);
    }
}
