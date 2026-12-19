using System.Net;
using System.Net.Sockets;
using System.Text;

namespace Vietstar.Identity.Tests.Harness;

/// <summary>
/// A minimal in-process SMTP receiver for the test realm (Keycloak reaches it through host.docker.internal).
/// It accepts every message and keeps the raw text in memory; nothing leaves the machine.
/// </summary>
public sealed class SmtpSink : IAsyncDisposable
{
    // Far above any message Keycloak sends to the test realm; a longer message ends the session.
    private const int MaxMessageLines = 10_000;

    private readonly TcpListener _listener = new(IPAddress.Loopback, 0);
    private readonly CancellationTokenSource _stop = new();
    private readonly List<string> _messages = [];
    private readonly Task _loop;

    public SmtpSink()
    {
        _listener.Start();
        _loop = AcceptAsync();
    }

    public int Port => ((IPEndPoint)_listener.LocalEndpoint).Port;

    public IReadOnlyList<string> Messages { get { lock (_messages) { return [.. _messages]; } } }

    public async Task<string> WaitForAsync(Func<string, bool> predicate, TimeSpan timeout)
    {
        var deadline = DateTime.UtcNow + timeout;
        while (DateTime.UtcNow < deadline)
        {
            if (Messages.FirstOrDefault(predicate) is { } message)
            {
                return message;
            }
            await Task.Delay(100, _stop.Token);
        }
        throw new TimeoutException("no matching email arrived");
    }

    private async Task AcceptAsync()
    {
        while (!_stop.IsCancellationRequested)
        {
            TcpClient client;
            try
            {
                client = await _listener.AcceptTcpClientAsync(_stop.Token);
            }
            catch (OperationCanceledException)
            {
                return;
            }
            _ = ServeAsync(client);
        }
    }

    private async Task ServeAsync(TcpClient client)
    {
        using (client)
        {
            var stream = client.GetStream();
            using var reader = new StreamReader(stream, Encoding.UTF8);
            await using var writer = new StreamWriter(stream, new UTF8Encoding(false)) { NewLine = "\r\n", AutoFlush = true };
            Task Send(string reply) => writer.WriteLineAsync(reply.AsMemory(), _stop.Token);
            await Send("220 sink ESMTP");
            while (await reader.ReadLineAsync(_stop.Token) is { } line)
            {
                var verb = line.Split(' ', 2)[0].ToUpperInvariant();
                switch (verb)
                {
                    case "EHLO":
                        await Send("250-sink");
                        await Send("250 8BITMIME");
                        break;
                    case "DATA":
                        await Send("354 end with .");
                        var body = new StringBuilder();
                        var lines = 0;
                        while (await reader.ReadLineAsync(_stop.Token) is { } data && data != ".")
                        {
                            if (++lines > MaxMessageLines)
                            {
                                await Send("552 message too long");
                                return;
                            }
                            body.AppendLine(data.StartsWith("..", StringComparison.Ordinal) ? data[1..] : data);
                        }
                        lock (_messages)
                        {
                            _messages.Add(body.ToString());
                        }
                        await Send("250 queued");
                        break;
                    case "QUIT":
                        await Send("221 bye");
                        return;
                    default:
                        await Send("250 ok");
                        break;
                }
            }
        }
    }

    public async ValueTask DisposeAsync()
    {
        await _stop.CancelAsync();
        _listener.Stop();
        try
        {
            await _loop;
        }
        catch (OperationCanceledException)
        {
            // The loop ends by cancellation.
        }
        _stop.Dispose();
    }
}
