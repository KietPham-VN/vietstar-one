using Vietstar.Hosting;

namespace Vietstar.Server;

/// <summary>Exits 0 when <c>/api/readyz</c> on this container's HTTP listener answers 200 within three seconds.</summary>
internal static class Healthcheck
{
    public static async Task<int> RunAsync()
    {
        try
        {
            var port = HostSettings.Address("VIETSTAR_HTTP_ADDR", 8000).Port;
            using var client = new HttpClient { Timeout = TimeSpan.FromSeconds(3) };
            using var response = await client.GetAsync(new Uri($"http://127.0.0.1:{port}/api/readyz")).ConfigureAwait(false);
            return response.IsSuccessStatusCode ? 0 : 1;
        }
        catch (Exception error) when (error is HttpRequestException or TaskCanceledException or InvalidOperationException)
        {
            return 1;
        }
    }
}
