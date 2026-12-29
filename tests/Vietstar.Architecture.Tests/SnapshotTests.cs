using Vietstar.TestSupport;

namespace Vietstar.Architecture.Tests;

/// <summary>The snapshot helper itself: what must fail a snapshot does, and what differs in every run does not.</summary>
public sealed class SnapshotTests
{
    private const string Stored =
        """{"id":"0193b6a0-0000-7000-8000-000000000001","slug":"linea-pb","updated_at":"2026-12-20T08:30:15.123Z","image_id":"0193b6a0-0000-7000-8000-000000000002"}""";

    [Fact]
    public void Only_a_business_value_changes_the_text()
    {
        var approved = Snapshot.Normalize(Stored);
        Assert.Equal("""{"id":"id-1","slug":"linea-pb","updated_at":"time","image_id":"id-2"}""", approved);
        Assert.Equal(approved, Snapshot.Normalize(Stored.Replace("2026-12-20T08:30:15.123Z", "2027-01-02T03:04:05+07:00", StringComparison.Ordinal)));
        Assert.NotEqual(approved, Snapshot.Normalize(Stored.Replace("linea-pb", "linea-mini", StringComparison.Ordinal)));
        // Two references to one object stay distinguishable from references to two.
        Assert.NotEqual(approved, Snapshot.Normalize(Stored.Replace("000000000002", "000000000001", StringComparison.Ordinal)));
    }

    [Fact]
    public void A_difference_names_the_first_line_and_leaves_the_new_text()
    {
        const string Missing = "no-approved-text";
        var error = Assert.Throws<InvalidOperationException>(() => Snapshot.Matches(Missing, "first\nsecond"));
        Assert.Contains("at line 1", error.Message, StringComparison.Ordinal);
        Assert.Contains("received: first", error.Message, StringComparison.Ordinal);
        var received = Path.Combine(AppContext.BaseDirectory, "Snapshots", Missing + ".received.txt");
        Assert.Equal("first\nsecond\n", File.ReadAllText(received));
        File.Delete(received);
    }
}
