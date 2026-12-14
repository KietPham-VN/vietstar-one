namespace Vietstar.Admin;

/// <summary>The admin command line, parsed like the legacy binary. Passwords are never accepted as arguments.</summary>
internal sealed record AdminOptions(string Command, string? Username, string? Email, string? DisplayName, bool PasswordStdin, bool Confirm, bool ImportLegacyPasswords = false)
{
    public const string Usage = """
        usage:
          vietstar-admin migrate
          vietstar-admin migrate-status
          vietstar-admin sync-permissions
          vietstar-admin bootstrap-admin --username <name> --email <address> [--display-name <name>] [--password-stdin]
          vietstar-admin recover-admin --username <name> --confirm [--password-stdin]
          vietstar-admin reconcile-keycloak [--import-legacy-passwords]
        DATABASE_URL must point at the application database.
        """;

    public static AdminOptions Parse(IReadOnlyList<string> args)
    {
        if (args.Count == 0)
        {
            throw new ArgumentException(Usage);
        }
        string? username = null, email = null, displayName = null;
        bool passwordStdin = false, confirm = false, importLegacyPasswords = false;
        for (var i = 1; i < args.Count; i++)
        {
            var flag = args[i];
            string Value() => i + 1 < args.Count ? args[++i] : throw new ArgumentException($"{flag} needs a value");
            switch (flag)
            {
                case "--username": username = Value(); break;
                case "--email": email = Value(); break;
                case "--display-name": displayName = Value(); break;
                case "--password-stdin": passwordStdin = true; break;
                case "--confirm": confirm = true; break;
                case "--import-legacy-passwords": importLegacyPasswords = true; break;
                case "--password":
                    throw new ArgumentException("passwords are not accepted as arguments; use the prompt or --password-stdin");
                default:
                    throw new ArgumentException($"unknown argument {flag}\n{Usage}");
            }
        }
        if (importLegacyPasswords && args[0] != "reconcile-keycloak")
        {
            throw new ArgumentException("--import-legacy-passwords applies to reconcile-keycloak only");
        }
        return new AdminOptions(args[0], username, email, displayName, passwordStdin, confirm, importLegacyPasswords);
    }
}

/// <summary>Reads a password from standard input or a no-echo terminal prompt; never from arguments or the environment.</summary>
internal static class PasswordInput
{
    public static string Read(bool fromStdin, TextReader stdin)
    {
        ArgumentNullException.ThrowIfNull(stdin);
        if (fromStdin)
        {
            return (stdin.ReadLine() ?? string.Empty).TrimEnd('\r', '\n');
        }
        if (Console.IsInputRedirected)
        {
            throw new ArgumentException("no terminal for the password prompt; use --password-stdin");
        }
        var first = Prompt("New password (12-128 characters): ");
        var second = Prompt("Repeat the password: ");
        return string.Equals(first, second, StringComparison.Ordinal) ? first : throw new ArgumentException("the passwords do not match");
    }

    private static string Prompt(string label)
    {
        Console.Error.Write(label);
        var buffer = new global::System.Text.StringBuilder();
        while (true)
        {
            var key = Console.ReadKey(intercept: true);
            if (key.Key == ConsoleKey.Enter)
            {
                Console.Error.WriteLine();
                return buffer.ToString();
            }
            if (key.Key == ConsoleKey.Backspace)
            {
                if (buffer.Length > 0)
                {
                    buffer.Length--;
                }
            }
            else if (!char.IsControl(key.KeyChar))
            {
                buffer.Append(key.KeyChar);
            }
        }
    }
}
