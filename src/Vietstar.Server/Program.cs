using Vietstar.Server;

if (args is ["healthcheck"])
{
    // Container probe: the runtime image has no shell or HTTP client.
    return await Healthcheck.RunAsync().ConfigureAwait(false);
}

var app = ServerApplication.Build(args);
await app.RunAsync().ConfigureAwait(false);
return 0;
