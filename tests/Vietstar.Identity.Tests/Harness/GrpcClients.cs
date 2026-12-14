using System.Net;
using Grpc.Core;
using Grpc.Net.Client;
using Grpc.Net.Client.Web;

namespace Vietstar.Identity.Tests.Harness;

/// <summary>gRPC-Web (browser) and native HTTP/2 channels to a listening host.</summary>
public sealed class GrpcClients : IDisposable
{
    public GrpcClients(IdentityHost host)
    {
        Web = GrpcChannel.ForAddress(host.PublicUrl, new GrpcChannelOptions
        {
            HttpHandler = new GrpcWebHandler(GrpcWebMode.GrpcWeb, new SocketsHttpHandler { UseCookies = false }),
            HttpVersion = HttpVersion.Version11,
        });
        Native = GrpcChannel.ForAddress($"http://127.0.0.1:{host.GrpcPort}");
        Origin = host.Origin;
    }

    public GrpcChannel Web { get; }
    public GrpcChannel Native { get; }
    public string Origin { get; }

    public static Metadata Headers(params (string Name, string Value)[] headers)
    {
        var metadata = new Metadata();
        foreach (var (name, value) in headers)
        {
            metadata.Add(name, value);
        }
        return metadata;
    }

    /// <summary>Headers of a trusted browser call with the session cookie and its CSRF token.</summary>
    public Metadata Browser(TestUser user) => Headers(
        ("origin", Origin),
        ("cookie", $"__Host-vietstar_session={user.Token.Value}"),
        ("x-vietstar-csrf", user.Token.CsrfToken()));

    public static Metadata Bearer(TestUser user) => Headers(("authorization", $"Bearer {user.Token.Value}"));

    public static async Task<StatusCode> CodeAsync<T>(AsyncUnaryCall<T> call)
    {
        var error = await Assert.ThrowsAsync<RpcException>(async () => await call);
        return error.StatusCode;
    }

    public void Dispose()
    {
        Web.Dispose();
        Native.Dispose();
    }
}
