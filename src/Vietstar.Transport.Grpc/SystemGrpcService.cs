using Grpc.Core;
using Vietstar.System.V1;

namespace Vietstar.Transport.Grpc;

/// <summary>Liveness ping over gRPC: no authentication, no database.</summary>
public sealed class SystemGrpcService : SystemService.SystemServiceBase
{
    public static readonly string Version =
        typeof(SystemGrpcService).Assembly.GetName().Version?.ToString(3) ?? "0.0.0";

    public override Task<PingResponse> Ping(PingRequest request, ServerCallContext context) =>
        Task.FromResult(new PingResponse { Message = "pong", Version = Version });
}
