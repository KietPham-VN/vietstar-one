using Vietstar.Admin;
using Vietstar.Worker;

namespace Vietstar.Hosts.Tests;

/// <summary>Operator command lines parse exactly like the legacy binaries; secrets are never arguments.</summary>
public sealed class CommandLineTests
{
    private static readonly Guid Id = Guid.Parse("0198f1d2-0000-7000-8000-000000000001");

    [Fact]
    public void Worker_modes_parse()
    {
        Assert.Equal(new WorkerCommand(WorkerMode.Run), WorkerCommand.Parse([]));
        Assert.Equal(new WorkerCommand(WorkerMode.Status), WorkerCommand.Parse(["--status"]));
        Assert.Equal(new WorkerCommand(WorkerMode.DeadLetters), WorkerCommand.Parse(["--dead-letters"]));
        Assert.Equal(new WorkerCommand(WorkerMode.Replay, Id, "fixed"), WorkerCommand.Parse(["--replay", Id.ToString(), "--reason", "fixed", "--confirm"]));
        Assert.Equal(new WorkerCommand(WorkerMode.Skip, Id, "gone"), WorkerCommand.Parse(["--skip", Id.ToString(), "--reason", "gone", "--confirm"]));
        Assert.Equal(new WorkerCommand(WorkerMode.AdoptRegistry), WorkerCommand.Parse(["--adopt-registry", "--confirm"]));
    }

    [Theory]
    [InlineData("--replay", "x")]
    [InlineData("--skip")]
    [InlineData("--adopt-registry")]
    public void Worker_changes_need_reason_and_confirmation(params string[] args)
    {
        var error = Assert.Throws<ArgumentException>(() => WorkerCommand.Parse(args));
        Assert.Contains("--confirm", error.Message, StringComparison.Ordinal);
    }

    [Fact]
    public void Worker_rejects_unknown_arguments_and_bad_ids()
    {
        Assert.StartsWith("usage:", Assert.Throws<ArgumentException>(() => WorkerCommand.Parse(["--bogus"])).Message, StringComparison.Ordinal);
        Assert.Equal("invalid event ID", Assert.Throws<ArgumentException>(() => WorkerCommand.Parse(["--replay", "nope", "--reason", "r", "--confirm"])).Message);
    }

    [Fact]
    public void Admin_options_parse()
    {
        var options = AdminOptions.Parse(["bootstrap-admin", "--username", "admin", "--email", "a@example.test", "--display-name", "Quản trị", "--password-stdin"]);
        Assert.Equal(new AdminOptions("bootstrap-admin", "admin", "a@example.test", "Quản trị", true, false), options);
        Assert.True(AdminOptions.Parse(["recover-admin", "--username", "admin", "--confirm"]).Confirm);
    }

    [Fact]
    public void Admin_never_accepts_a_password_argument()
    {
        var error = Assert.Throws<ArgumentException>(() => AdminOptions.Parse(["bootstrap-admin", "--password", "secret"]));
        Assert.DoesNotContain("secret", error.Message, StringComparison.Ordinal);
        Assert.Contains("--password-stdin", error.Message, StringComparison.Ordinal);
    }

    [Fact]
    public void Admin_rejects_missing_values_and_unknown_flags()
    {
        Assert.Equal("--username needs a value", Assert.Throws<ArgumentException>(() => AdminOptions.Parse(["bootstrap-admin", "--username"])).Message);
        Assert.StartsWith("unknown argument --x", Assert.Throws<ArgumentException>(() => AdminOptions.Parse(["migrate", "--x"])).Message, StringComparison.Ordinal);
        Assert.StartsWith("usage:", Assert.Throws<ArgumentException>(() => AdminOptions.Parse([])).Message, StringComparison.Ordinal);
    }

    [Fact]
    public void Password_from_stdin_strips_only_the_line_ending()
    {
        using var input = new StringReader("  pass word with spaces  \r\n");
        Assert.Equal("  pass word with spaces  ", PasswordInput.Read(fromStdin: true, input));
    }
}
