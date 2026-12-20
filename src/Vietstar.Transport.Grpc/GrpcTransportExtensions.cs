using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Routing;
using Microsoft.Extensions.DependencyInjection;

namespace Vietstar.Transport.Grpc;

public static class GrpcTransportExtensions
{
    /// <summary>Registers gRPC with the error interceptor, health checks and the transport services.</summary>
    public static IServiceCollection AddVietstarGrpc(this IServiceCollection services, WebSecurity web, bool reflection)
    {
        services.AddSingleton(web);
        services.AddScoped<CallerAuthenticator>();
        services.AddMetrics();
        services.AddSingleton<RpcMetrics>();
        services.AddGrpc(options =>
        {
            options.Interceptors.Add<GrpcErrorInterceptor>();
            options.MaxReceiveMessageSize = 256 * 1024;
            options.MaxSendMessageSize = 4 * 1024 * 1024;
            options.EnableDetailedErrors = false;
            options.ResponseCompressionLevel = null;
        });
        services.AddGrpcHealthChecks();
        if (reflection)
        {
            services.AddGrpcReflection();
        }
        return services;
    }

    /// <summary>
    /// The transport middleware in its required order: telemetry names the request before anything can refuse
    /// it, the marker sees the request before gRPC-Web translation, admission bounds bodies and handlers before
    /// anything is buffered.
    /// </summary>
    public static IApplicationBuilder UseVietstarGrpcTransport(this IApplicationBuilder app)
    {
        app.UseMiddleware<RpcTelemetryMiddleware>();
        app.UseMiddleware<TransportMarkerMiddleware>();
        app.UseMiddleware<AdmissionMiddleware>();
        app.UseGrpcWeb(new GrpcWebOptions { DefaultEnabled = true });
        return app;
    }

    public static IEndpointRouteBuilder MapVietstarGrpc(this IEndpointRouteBuilder endpoints, bool reflection)
    {
        endpoints.MapGrpcService<SystemGrpcService>();
        endpoints.MapGrpcHealthChecksService();
        if (reflection)
        {
            endpoints.MapGrpcReflectionService();
        }
        return endpoints;
    }
}
