using System.Globalization;
using System.Text;

namespace Vietstar.Application;

/// <summary>
/// Writes compact JSON byte-for-byte like the legacy <c>serde_json::to_vec</c>, so idempotency fingerprints
/// computed by the Rust and .NET implementations are identical: no whitespace, keys in insertion order,
/// non-ASCII text as raw UTF-8, and only <c>"</c>, <c>\</c> and control characters escaped
/// (<c>\b \f \n \r \t</c> short forms, other controls as <c>\u00XX</c> in lowercase hex).
/// </summary>
public sealed class CanonicalJson
{
    private readonly StringBuilder _text = new();
    private readonly Stack<int> _counts = new();
    // Last key written in each open object (null for arrays): serde_json::Value objects are BTreeMaps, so
    // legacy fingerprints always list object keys in ascending order.
    private readonly Stack<string?> _lastKeys = new();
    private bool _afterKey;

    public static CanonicalJson Array() => new CanonicalJson().BeginArray();

    public CanonicalJson BeginArray()
    {
        BeforeValue();
        _text.Append('[');
        _counts.Push(0);
        _lastKeys.Push(null);
        return this;
    }

    public CanonicalJson EndArray()
    {
        _counts.Pop();
        _lastKeys.Pop();
        _text.Append(']');
        return this;
    }

    public CanonicalJson BeginObject()
    {
        BeforeValue();
        _text.Append('{');
        _counts.Push(0);
        _lastKeys.Push(string.Empty);
        return this;
    }

    public CanonicalJson EndObject()
    {
        _counts.Pop();
        _lastKeys.Pop();
        _text.Append('}');
        return this;
    }

    /// <summary>Writes an object key; the next value call writes its value.</summary>
    public CanonicalJson Key(string name)
    {
        ArgumentNullException.ThrowIfNull(name);
        if (!_lastKeys.TryPeek(out var previous) || previous is null)
        {
            throw new InvalidOperationException("A key can only be written inside an object.");
        }
        if (previous.Length > 0 && string.CompareOrdinal(previous, name) >= 0)
        {
            throw new InvalidOperationException("Object keys must be written in ascending order, as serde_json sorts them.");
        }
        _lastKeys.Pop();
        _lastKeys.Push(name);
        BeforeValue();
        WriteString(name);
        _text.Append(':');
        _afterKey = true;
        return this;
    }

    public CanonicalJson Text(string value)
    {
        BeforeValue();
        WriteString(value);
        return this;
    }

    public CanonicalJson Number(long value)
    {
        BeforeValue();
        _text.Append(value.ToString(CultureInfo.InvariantCulture));
        return this;
    }

    public CanonicalJson NumberOrNull(long? value) => value is { } number ? Number(number) : Null();

    public CanonicalJson Null()
    {
        BeforeValue();
        _text.Append("null");
        return this;
    }

    public CanonicalJson Texts(IEnumerable<string> values)
    {
        ArgumentNullException.ThrowIfNull(values);
        BeginArray();
        foreach (var value in values)
        {
            Text(value);
        }
        return EndArray();
    }

    public byte[] ToUtf8Bytes()
    {
        if (_counts.Count != 0 || _afterKey)
        {
            throw new InvalidOperationException("Unbalanced canonical JSON.");
        }
        return Encoding.UTF8.GetBytes(_text.ToString());
    }

    public override string ToString() => _text.ToString();

    private void BeforeValue()
    {
        if (_afterKey)
        {
            _afterKey = false;
            return;
        }
        if (_counts.Count == 0)
        {
            return;
        }
        var written = _counts.Pop();
        if (written > 0)
        {
            _text.Append(',');
        }
        _counts.Push(written + 1);
    }

    private void WriteString(string value)
    {
        _text.Append('"');
        foreach (var c in value)
        {
            switch (c)
            {
                case '"': _text.Append("\\\""); break;
                case '\\': _text.Append("\\\\"); break;
                case '\b': _text.Append("\\b"); break;
                case '\f': _text.Append("\\f"); break;
                case '\n': _text.Append("\\n"); break;
                case '\r': _text.Append("\\r"); break;
                case '\t': _text.Append("\\t"); break;
                default:
                    if (c < 0x20)
                    {
                        _text.Append("\\u00").Append(((int)c).ToString("x2", CultureInfo.InvariantCulture));
                    }
                    else
                    {
                        _text.Append(c);
                    }
                    break;
            }
        }
        _text.Append('"');
    }
}
