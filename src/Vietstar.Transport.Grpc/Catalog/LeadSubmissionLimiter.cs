using System.Globalization;
using System.Net;
using System.Net.Sockets;
using System.Threading.RateLimiting;
using Grpc.Core;
using Vietstar.SharedKernel;

namespace Vietstar.Transport.Grpc.Catalog;

/// <summary>
/// How often one client address may send the public lead form: <see cref="Permits"/> per <see cref="Window"/>
/// (5 per 10 minutes by default; <c>VIETSTAR_LEADS_IP_LIMIT</c>, <c>VIETSTAR_LEADS_IP_WINDOW_MINUTES</c>).
/// </summary>
public sealed record LeadRateLimit(int Permits, TimeSpan Window)
{
    public static readonly LeadRateLimit Default = new(5, TimeSpan.FromMinutes(10));

    public static LeadRateLimit From(Func<string, string?> read)
    {
        ArgumentNullException.ThrowIfNull(read);
        return new LeadRateLimit(
            Number(read, "VIETSTAR_LEADS_IP_LIMIT", Default.Permits, 1, 1000),
            TimeSpan.FromMinutes(Number(read, "VIETSTAR_LEADS_IP_WINDOW_MINUTES", (int)Default.Window.TotalMinutes, 1, 1440)));
    }

    private static int Number(Func<string, string?> read, string name, int fallback, int min, int max)
    {
        var value = read(name);
        if (value is null)
        {
            return fallback;
        }
        return int.TryParse(value, NumberStyles.None, CultureInfo.InvariantCulture, out var number) && number >= min && number <= max
            ? number
            : throw new InvalidOperationException($"{name} must be a whole number from {min} to {max}");
    }
}

/// <summary>
/// Per-address admission for the public lead form, before the request reaches the module. The client address is the
/// one <see cref="WebSecurity.ClientAddress"/> trusts; IPv6 clients are grouped by their /64 network, which one
/// subscriber usually holds whole. Counters live in this process: with two server instances (a blue-green switch) an
/// address may send up to twice the limit, and the module's hourly quota in PostgreSQL still bounds the total.
/// </summary>
public sealed class LeadSubmissionLimiter : IDisposable
{
    private readonly WebSecurity _web;
    private readonly PartitionedRateLimiter<string> _limiter;

    public LeadSubmissionLimiter(WebSecurity web, LeadRateLimit limit)
    {
        ArgumentNullException.ThrowIfNull(limit);
        _web = web;
        _limiter = PartitionedRateLimiter.Create<string, string>(key => RateLimitPartition.GetFixedWindowLimiter(key, _ => new FixedWindowRateLimiterOptions
        {
            PermitLimit = limit.Permits,
            Window = limit.Window,
            QueueLimit = 0,
            AutoReplenishment = true,
        }));
    }

    /// <summary>Takes one permit for the caller's address, or refuses the call with RESOURCE_EXHAUSTED.</summary>
    public void Admit(ServerCallContext context)
    {
        ArgumentNullException.ThrowIfNull(context);
        var http = context.GetHttpContext();
        var address = _web.ClientAddress(http.Connection.RemoteIpAddress, http.Request.Headers["x-forwarded-for"].OfType<string>());
        using var lease = _limiter.AttemptAcquire(Partition(address));
        if (!lease.IsAcquired)
        {
            throw GrpcErrors.ToRpcException(ErrorCode.ResourceExhausted);
        }
    }

    internal static string Partition(IPAddress? address)
    {
        if (address is null)
        {
            return "unknown";
        }
        if (address.AddressFamily != AddressFamily.InterNetworkV6 || address.IsIPv4MappedToIPv6)
        {
            return address.MapToIPv4().ToString();
        }
        var bytes = address.GetAddressBytes();
        Array.Clear(bytes, 8, 8);
        return new IPAddress(bytes).ToString() + "/64";
    }

    public void Dispose() => _limiter.Dispose();
}
