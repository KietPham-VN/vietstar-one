using Vietstar.Server;

if (args is ["healthcheck"])
{
    // Container probe: the runtime image has no shell or HTTP client.
    return await Healthcheck.RunAsync().ConfigureAwait(false);
}

WebApplication app;
try
{
    app = ServerApplication.Build(args);
}
catch (InvalidOperationException invalid)
{
    // Start-up validation names the setting, never its value.
    await Console.Error.WriteLineAsync($"vietstar-server: {invalid.Message}").ConfigureAwait(false);
    return 2;
}
await app.RunAsync().ConfigureAwait(false);
return 0;
