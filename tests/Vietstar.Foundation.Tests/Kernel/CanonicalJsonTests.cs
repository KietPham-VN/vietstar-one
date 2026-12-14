using System.Text;
using Vietstar.Application;

namespace Vietstar.Foundation.Tests.Kernel;

/// <summary>Golden outputs produced by serde_json 1.0.157 (the legacy fingerprint encoder).</summary>
public sealed class CanonicalJsonTests
{
    [Fact]
    public void Strings_are_escaped_like_serde_json()
    {
        var json = CanonicalJson.Array()
            .Text("plain").Text("quote\"back\\slash").Text("ctl\u0000\u0001\b\f\n\r\t\u001f\u007f")
            .Text("Cà phê Việt – “ngon” 😀").Text("/slash</script>")
            .EndArray().ToUtf8Bytes();
        Assert.Equal(
            "[\"plain\",\"quote\\\"back\\\\slash\",\"ctl\\u0000\\u0001\\b\\f\\n\\r\\t\\u001f\u007f\",\"Cà phê Việt – “ngon” 😀\",\"/slash</script>\"]",
            Encoding.UTF8.GetString(json));
    }

    [Fact]
    public void Numbers_nulls_nested_arrays_and_sorted_objects_match_serde_json()
    {
        var json = CanonicalJson.Array()
            .Text("550e8400-e29b-41d4-a716-446655440000").Number(1_000_000_000_000).NumberOrNull(null)
            .Texts(["x", "y"])
            .BeginObject().Key("name").Text("Áp suất").Key("value").Text("9 bar").EndObject()
            .EndArray().ToUtf8Bytes();
        Assert.Equal("[\"550e8400-e29b-41d4-a716-446655440000\",1000000000000,null,[\"x\",\"y\"],{\"name\":\"Áp suất\",\"value\":\"9 bar\"}]",
            Encoding.UTF8.GetString(json));
    }

    [Fact]
    public void Object_keys_must_ascend_like_serde_json_maps()
    {
        // serde_json::Value objects (json! literals) are BTreeMaps: keys come out sorted.
        Assert.Throws<InvalidOperationException>(() => CanonicalJson.Array().BeginObject().Key("value").Text("v").Key("label"));
    }

    [Fact]
    public void Unbalanced_documents_are_refused() =>
        Assert.Throws<InvalidOperationException>(() => CanonicalJson.Array().Text("open").ToUtf8Bytes());
}
