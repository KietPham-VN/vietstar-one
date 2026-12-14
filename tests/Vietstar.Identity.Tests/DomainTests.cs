using System.Text.Json;
using System.Text.Json.Nodes;
using Vietstar.Application;
using Vietstar.Database.Pipeline;
using Vietstar.Identity.Domain;
using Vietstar.Identity.Views;
using Vietstar.SharedKernel;

namespace Vietstar.Identity.Tests;

/// <summary>
/// Ports of the legacy unit tests in 213da57:crates/modules/identity/src/domain/mod.rs, policy.rs and views.rs.
/// <c>LoginIdentifier</c> has no counterpart: sign-in happens at Keycloak.
/// </summary>
public sealed class DomainTests
{
    [Fact]
    public void Usernames_and_emails_normalize_and_reject_invalid_values()
    {
        Assert.Equal("nguyen.an", Username.Parse("  Nguyen.An ").Value);
        foreach (var invalid in new[] { "ab", "-abc", "an@b", "nguyễn", new string('a', 65) })
        {
            Assert.False(Username.TryParse(invalid, out _), invalid);
        }
        Assert.Equal("an.nguyen@example.com", EmailAddress.Parse(" An.Nguyen@Example.COM ").Value);
        foreach (var invalid in new[] { "a@b", "@example.com", "a@-x.com", "a b@x.com", "a@x..com", "nguyễn@x.vn" })
        {
            Assert.False(EmailAddress.TryParse(invalid, out _), invalid);
        }
        Assert.Equal(ErrorCode.InvalidInput, Assert.Throws<VietstarException>(() => Username.Parse("ab")).Code);
        Assert.Equal(ErrorCode.InvalidInput, Assert.Throws<VietstarException>(() => EmailAddress.Parse("a@b")).Code);
        Assert.True(DisplayName.TryParse("Nguyễn Văn An", out _));
        Assert.False(DisplayName.TryParse(" \t", out _));
    }

    [Fact]
    public void Scopes_never_widen_and_empty_allowed_scope_denies()
    {
        var branch = Guid.CreateVersion7();
        var other = Guid.CreateVersion7();
        var resource = new ResourceScopes(Branch: branch);
        Assert.True(resource.IsCoveredBy(AccessScope.Global));
        Assert.True(resource.IsCoveredBy(AccessScope.Branch(branch)));
        Assert.False(resource.IsCoveredBy(AccessScope.Branch(other)));
        Assert.False(resource.IsCoveredBy(AccessScope.Warehouse(branch)));
        Assert.False(ResourceScopes.GlobalOnly.IsCoveredBy(AccessScope.Branch(branch)));
        Assert.True(AccessScope.Global.Covers(AccessScope.Branch(branch)));
        Assert.False(AccessScope.Branch(branch).Covers(AccessScope.Global));
        Assert.False(AccessScope.Branch(branch).Covers(AccessScope.Branch(other)));
        var none = AllowedScopes.From([]);
        Assert.True(none.IsEmpty);
        Assert.False(none.Permits(resource));
        Assert.True(AllowedScopes.From([AccessScope.Branch(branch)]).Permits(resource));
        Assert.Equal(AccessScope.Resource("repair.work_order", branch), Scopes.Resource("repair.work_order", branch));
        Assert.Equal(ErrorCode.InvalidInput, Assert.Throws<VietstarException>(() => Scopes.Resource("Repair", branch)).Code);
    }

    private static EffectiveGrant Grant(PermissionEntry permission, AccessScope scope) =>
        new(permission, scope, new GrantSource.Direct(Guid.Empty), null);

    [Fact]
    public void Delegation_requires_the_same_permission_at_a_covering_scope()
    {
        var branch = Guid.CreateVersion7();
        EffectiveGrant[] actor = [Grant(Permissions.UsersRead, AccessScope.Global), Grant(Permissions.RolesAssign, AccessScope.Branch(branch))];
        Assert.True(Delegation.MayDelegate(actor, Permissions.UsersRead, AccessScope.Branch(branch), null));
        Assert.True(Delegation.MayDelegate(actor, Permissions.RolesAssign, AccessScope.Branch(branch), null));
        Assert.False(Delegation.MayDelegate(actor, Permissions.RolesAssign, AccessScope.Global, null));
        // A permission from one grant never borrows another grant's scope.
        Assert.False(Delegation.MayDelegate(actor, Permissions.UsersCreate, AccessScope.Global, null));
        Assert.True(Delegation.Dominates(actor, [Grant(Permissions.UsersRead, AccessScope.Global)]));
        Assert.False(Delegation.Dominates(actor, [Grant(Permissions.AuditRead, AccessScope.Global)]));
        Assert.True(Delegation.Dominates(actor, []));
    }

    // Receipts of CreateUser and CreateRole as the Rust release stored them. Receipts live for 24 hours, so a
    // replay after the upgrade must decode what the previous release stored.
    private const string RecordedUser = """
        {
            "id": "0193b6a0-0000-7000-8000-000000000010",
            "username": "henry.ly",
            "email": "henry.ly@example.vn",
            "display_name": "Henry",
            "status": "pending_activation",
            "version": 1,
            "created_at": "2026-12-12T08:30:00Z",
            "updated_at": "2026-12-12T08:30:00Z"
        }
        """;

    private const string RecordedRole = """
        {
            "id": "0193b6a0-0000-7000-8000-000000000011",
            "name": "Creators",
            "description": "",
            "system": false,
            "version": 1,
            "permission_codes": ["identity.users.create", "identity.users.read"]
        }
        """;

    [Fact]
    public void Receipts_recorded_by_earlier_releases_still_decode()
    {
        var user = JsonNode.Parse(RecordedUser)!;
        var decoded = new JsonReceiptCodec<UserView>().Decode(RecordedUser);
        Assert.True(JsonNode.DeepEquals(user, JsonNode.Parse(new JsonReceiptCodec<UserView>().Encode(decoded))));
        Assert.Equal(UserStatus.PendingActivation, decoded.Status);
        foreach (var status in Enum.GetValues<UserStatus>())
        {
            Assert.Equal($"\"{status.Code()}\"", JsonSerializer.Serialize(status, ReceiptJson.Options));
            Assert.Equal(status, UserStatuses.Parse(status.Code()));
        }
        var altered = user.DeepClone();
        altered["status"] = "unheard_of";
        Assert.Throws<JsonException>(() => altered.Deserialize<UserView>(ReceiptJson.Options));
        var role = JsonNode.Parse(RecordedRole)!;
        var decodedRole = new JsonReceiptCodec<RoleView>().Decode(RecordedRole);
        Assert.True(JsonNode.DeepEquals(role, JsonNode.Parse(new JsonReceiptCodec<RoleView>().Encode(decodedRole))));
    }
}
