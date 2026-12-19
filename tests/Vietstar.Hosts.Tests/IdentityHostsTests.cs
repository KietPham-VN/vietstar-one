using Mediator;
using Microsoft.Extensions.DependencyInjection;
using Vietstar.Admin;
using Vietstar.Database;
using Vietstar.Identity;
using Vietstar.Identity.Keycloak;
using Vietstar.Identity.Maintenance;
using Vietstar.Identity.Sessions;
using Vietstar.Outbox;
using Vietstar.Worker;
using Vietstar.Worker.Composition;

namespace Vietstar.Hosts.Tests;

/// <summary>The worker and the admin CLI compose the identity module and the pipeline as the server does.</summary>
[Collection("environment")]
public sealed class IdentityHostsTests
{
    private static readonly DatabaseOptions Database = new() { Url = "postgres://nobody@127.0.0.1:1/none" };

    // S5332: plain http is the subject here: the Keycloak container alias the back channel may use, and the URLs the
    // validation must refuse. Nothing is contacted.
#pragma warning disable S5332
    private static readonly KeycloakProvisioningOptions Keycloak = new()
    {
        Authority = new Uri("https://vietstar.test/auth/realms/vietstar"),
        InternalUrl = new Uri("http://keycloak:8080/auth/"),
        ClientSecret = "synthetic-provisioner-secret",
    };

    [Fact]
    public void Worker_registers_the_canonical_pipeline_housekeeping_and_provisioning()
    {
        var services = new ServiceCollection().AddModules(Worker(Keycloak));
        AssertCanonicalPipeline(services);
        Assert.Contains(services, d => d.ServiceType == typeof(IHousekeepingTask) && d.ImplementationType == typeof(IdentityHousekeeping));
        // One provisioning consumer per identity event type.
        var consumers = new ServiceCollection().AddModules(Worker(Keycloak)).AddLogging().BuildServiceProvider().GetServices<IOutboxConsumer>().ToArray();
        Assert.NotEmpty(consumers);
        Assert.All(consumers, c => Assert.IsType<KeycloakProvisioningConsumer>(c));
    }

    [Fact]
    public void Worker_without_keycloak_registers_no_provisioning_consumer()
    {
        var services = new ServiceCollection().AddModules(Worker(null));
        Assert.DoesNotContain(services, d => d.ServiceType == typeof(IOutboxConsumer));
        Assert.Contains(services, d => d.ServiceType == typeof(IHousekeepingTask));
    }

    [Fact]
    public async Task Admin_composes_the_identity_pipeline_and_the_provisioner()
    {
        IServiceCollection? services = null;
        await using var provider = AdminIdentityCommands.Compose(Database, Keycloak, registered => services = registered);
        Assert.NotNull(provider.GetRequiredService<KeycloakProvisioner>());
        await using var scope = provider.CreateAsyncScope();
        Assert.NotNull(scope.ServiceProvider.GetRequiredService<ISender>());
        AssertCanonicalPipeline(services!);
    }

    [Fact]
    public void Back_channel_urls_may_be_plain_http_only_to_a_container_alias()
    {
        KeycloakUrls.RequireSecureBackchannel(new Uri("http://keycloak:8080/auth/"), "x");
        KeycloakUrls.RequireSecureBackchannel(new Uri("https://auth.example.vn/auth/"), "x");
        foreach (var refused in new[] { "http://auth.example.vn/auth/", "http://10.0.0.5:8080/auth/", "http://localhost:8080/auth/", "http://[::1]:8080/" })
        {
            Assert.Throws<InvalidOperationException>(() => KeycloakUrls.RequireSecureBackchannel(new Uri(refused), "x"));
        }
    }

    [Fact]
    public void Production_provisioning_needs_https_issuer_and_a_secret_file()
    {
        Assert.Throws<InvalidOperationException>(() => (Keycloak with { Authority = new Uri("http://vietstar.test/auth/realms/vietstar") }).Validate(production: true));
        Assert.Throws<InvalidOperationException>(() => (Keycloak with { InternalUrl = new Uri("http://keycloak.internal:8080/auth/") }).Validate(production: true));
        Keycloak.Validate(production: true);
        ServerCompositionTests.WithEnvironment(new()
        {
            ["VIETSTAR_ENVIRONMENT"] = "production",
            ["VIETSTAR_OIDC_AUTHORITY"] = "https://vietstar.test/auth/realms/vietstar",
            ["VIETSTAR_KEYCLOAK_PROVISIONER_SECRET"] = "synthetic-in-the-environment",
        }, () => Assert.Contains("_FILE", Assert.Throws<InvalidOperationException>(() => KeycloakProvisioningOptions.FromEnvironment(production: true)).Message, StringComparison.Ordinal));
        ServerCompositionTests.WithEnvironment(new() { ["VIETSTAR_OIDC_AUTHORITY"] = null }, () =>
        {
            Assert.Null(KeycloakProvisioningOptions.FromEnvironment(production: false));
            Assert.Throws<InvalidOperationException>(() => KeycloakProvisioningOptions.FromEnvironment(production: true));
        });
    }

    [Fact]
    public void Internal_url_carries_discovery_tokens_and_the_admin_api_but_not_the_issuer()
    {
        var oidc = new OidcOptions
        {
            Authority = new Uri("https://vietstar.test/auth/realms/vietstar"),
            InternalUrl = new Uri("http://keycloak:8080/auth/"),
            ClientId = "vietstar-web",
            ClientSecret = "synthetic",
            PublicUrl = new Uri("https://vietstar.test"),
            ProvisionerClientSecret = "synthetic-provisioner",
        }.Validate(production: true);
        Assert.Equal("https://vietstar.test/auth/realms/vietstar", oidc.Issuer);
        Assert.Equal(new Uri("http://keycloak:8080/auth/realms/vietstar/.well-known/openid-configuration"), oidc.EffectiveMetadataUrl);
        Assert.Equal((new Uri("http://keycloak:8080/auth/"), "vietstar"), (oidc.Provisioning!.Admin.Server, oidc.Provisioning.Admin.Realm));
        Assert.Equal(oidc.Issuer, oidc.Provisioning.Issuer);
        Assert.Throws<InvalidOperationException>(() => (oidc with { MetadataUrl = new Uri("http://keycloak.example.vn/.well-known/openid-configuration") }).Validate(production: true));
    }

#pragma warning restore S5332
    private static WorkerSettings Worker(KeycloakProvisioningOptions? keycloak) =>
        new(Database, new OutboxWorkerOptions(), TimeSpan.FromMinutes(5), TimeSpan.FromHours(168), keycloak);

    private static void AssertCanonicalPipeline(IServiceCollection services)
    {
        var registered = services
            .Where(d => d.ServiceType.IsGenericType && d.ServiceType.GetGenericTypeDefinition() == typeof(IPipelineBehavior<,>))
            .GroupBy(d => d.ServiceType.GetGenericArguments()[0])
            .ToDictionary(g => g.Key, g => g.Select(d => d.ImplementationType!.GetGenericTypeDefinition()).ToArray());
        var canonical = DatabaseServiceCollectionExtensions.PipelineBehaviors;
        var messages = typeof(IdentityModule).Assembly.GetTypes()
            .Where(t => !t.IsAbstract && !t.IsInterface && t.GetInterfaces().Any(i => i.IsGenericType
                && (i.GetGenericTypeDefinition() == typeof(Vietstar.Application.IAppCommand<>) || i.GetGenericTypeDefinition() == typeof(Vietstar.Application.IAppQuery<>))))
            .ToArray();
        Assert.True(messages.Length >= 20, "identity messages are not discovered");
        foreach (var message in messages)
        {
            var command = message.GetInterfaces().Any(i => i.IsGenericType && i.GetGenericTypeDefinition() == typeof(Vietstar.Application.IAppCommand<>));
            var expected = command ? canonical.Where(t => t.Name != "QueryBehavior`2") : canonical.Where(t => t.Name != "CommandTransactionBehavior`2");
            Assert.True(registered.TryGetValue(message, out var actual), $"{message.FullName} has no pipeline");
            Assert.Equal(expected, actual);
        }
    }
}
