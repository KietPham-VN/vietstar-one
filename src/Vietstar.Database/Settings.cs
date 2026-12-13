using System.Text;

namespace Vietstar.Database;

/// <summary>
/// Reads a setting from <c>NAME</c> or from the file named by <c>NAME_FILE</c> (read-only <c>/run/secrets</c>
/// mounts). Setting both, an empty file, an unreadable file or invalid UTF-8 is a startup error naming the
/// variable, never its value. Blank values count as unset. Same rules as the legacy settings reader.
/// </summary>
public static class Settings
{
    public static string? Read(string name) =>
        Resolve(name, Environment.GetEnvironmentVariable(name), Environment.GetEnvironmentVariable(name + "_FILE"), File.ReadAllBytes);

    public static string Required(string name) =>
        Read(name) ?? throw new InvalidOperationException($"{name} is required");

    internal static string? Resolve(string name, string? value, string? file, Func<string, byte[]> read)
    {
        var fileVariable = name + "_FILE";
        value = Normalize(value);
        file = Normalize(file);
        if (value is not null && file is not null)
        {
            throw new InvalidOperationException($"set {name} or {fileVariable}, not both");
        }
        if (value is not null)
        {
            return value;
        }
        if (file is null)
        {
            return null;
        }
        byte[] bytes;
        try
        {
            bytes = read(file);
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
            throw new InvalidOperationException($"{fileVariable}: cannot read {file}: {error.GetType().Name}", error);
        }
        string contents;
        try
        {
            contents = new UTF8Encoding(encoderShouldEmitUTF8Identifier: false, throwOnInvalidBytes: true).GetString(bytes);
        }
        catch (DecoderFallbackException error)
        {
            throw new InvalidOperationException($"the file named by {fileVariable} must be UTF-8", error);
        }
        var trimmed = contents.Trim();
        return trimmed.Length == 0 ? throw new InvalidOperationException($"the file named by {fileVariable} is empty") : trimmed;
    }

    private static string? Normalize(string? value) => string.IsNullOrWhiteSpace(value) ? null : value.Trim();
}
