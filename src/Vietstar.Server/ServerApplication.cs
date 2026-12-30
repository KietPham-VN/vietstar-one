using Microsoft.AspNetCore.Server.Kestrel.Core;
using Npgsql;
using Vietstar.Database;
using Vietstar.Hosting;
using Vietstar.Server.Composition;
using Vietstar.Transport.Grpc;

namespace Vietstar.Server;

/// <summary>
/// The composition root. Settings are validated before anything listens; the database is optional (without
/// it only the system services run, as in the legacy server).
/// </summary>
public static class ServerApplication
{
    public static WebApplication Build(string[] args, Action<WebApplicationBuilder>? configure = null)
    {
        var settings = ServerSettings.FromEnvironment();
        var builder = WebApplication.CreateSlimBuilder(args);
        builder.Logging.AddVietstarConsole();
        builder.WebHost.ConfigureKestrel(kestrel =>
        {
            kestrel.AddServerHeader = false;
            kestrel.Limits.MaxRequestBodySize = AdmissionMiddleware.UploadMessageBytes + 1024;
            kestrel.Limits.MaxConcurrentConnections = 2048;
            // Native gRPC needs HTTP/2 prior knowledge; cleartext Kestrel cannot share it with HTTP/1.1 on one port.
            kestrel.Listen(settings.GrpcAddress, listen => listen.Protocols = HttpProtocols.Http2);
            // gRPC-Web, /api, /media, robots and sitemaps over HTTP/1.1 behind the reverse proxy.
            kestrel.Listen(settings.HttpAddress, listen => listen.Protocols = HttpProtocols.Http1);
        });

        var web = settings.WebSecurity;
        builder.Services.AddVietstarGrpc(web, settings.Reflection);
        builder.Services.AddSingleton(settings);
        builder.Services.AddVietstarTelemetry("vietstar-server");
        builder.Services.AddSingleton<ClientErrors>();
        builder.Services.AddSingleton<ClientMetrics>();
        builder.Services.AddRequestTimeouts(o => o.DefaultPolicy = new Microsoft.AspNetCore.Http.Timeouts.RequestTimeoutPolicy
        {
            Timeout = TimeSpan.FromSeconds(30),
            TimeoutStatusCode = StatusCodes.Status408RequestTimeout,
        });

        if (settings.Database is { } database)
        {
            builder.Services.AddVietstarDatabase(database);
            builder.Services.AddMediator(options =>
            {
                options.ServiceLifetime = ServiceLifetime.Scoped;
                // Literal array: the Mediator source generator reads it from the syntax. Its order is checked
                // against DatabaseServiceCollectionExtensions.PipelineBehaviors by the server tests.
                options.PipelineBehaviors =
                [
                    typeof(Vietstar.Database.Pipeline.ValidationBehavior<,>),
                    typeof(Vietstar.Database.Pipeline.CommandTransactionBehavior<,>),
                    typeof(Vietstar.Database.Pipeline.QueryBehavior<,>),
                ];
            });
            ModuleComposition.AddModules(builder, settings);
            builder.Services.AddHostedService<ModelWarmUp>();
        }
        configure?.Invoke(builder);

        var app = builder.Build();
        app.UseRequestTimeouts();
        app.UseVietstarGrpcTransport();
        app.MapVietstarGrpc(settings.Reflection);
        app.MapGet("/api/healthz", () => Results.Text("ok"));
        app.MapGet("/api/readyz", (Delegate)ReadinessAsync);
        app.MapPost(ClientErrors.Path, static (HttpContext context, ClientErrors errors) => errors.HandleAsync(context));
        // Once the telemetry listens: what is counted before that is lost.
        app.Lifetime.ApplicationStarted.Register(app.Services.GetRequiredService<ClientErrors>().Announce);
        if (settings.BrowserMetrics)
        {
            app.MapPost(ClientMetrics.Path, static (HttpContext context, ClientMetrics metrics) => metrics.HandleAsync(context));
            app.Lifetime.ApplicationStarted.Register(app.Services.GetRequiredService<ClientMetrics>().Announce);
        }
        if (settings.Database is not null)
        {
            ModuleComposition.MapModules(app, settings);
        }
        return app;
    }

    /// <summary>Liveness is <c>/api/healthz</c>; readiness also needs the database within two seconds.</summary>
    private static async Task<IResult> ReadinessAsync(HttpContext context)
    {
        context.Response.Headers.CacheControl = "no-store";
        var source = context.RequestServices.GetService<NpgsqlDataSource>();
        if (source is null)
        {
            return Results.Text("database not configured", statusCode: StatusCodes.Status503ServiceUnavailable);
        }
        try
        {
            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(context.RequestAborted);
            timeout.CancelAfter(TimeSpan.FromSeconds(2));
            await using var command = source.CreateCommand("SELECT 1");
            await command.ExecuteScalarAsync(timeout.Token).ConfigureAwait(false);
            return Results.Text("ready");
        }
        catch (Exception error) when (error is NpgsqlException or OperationCanceledException or TimeoutException or InvalidOperationException)
        {
            return Results.Text("database unavailable", statusCode: StatusCodes.Status503ServiceUnavailable);
        }
    }
}
