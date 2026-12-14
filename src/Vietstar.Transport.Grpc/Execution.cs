using Microsoft.Extensions.Hosting;

namespace Vietstar.Transport.Grpc;

/// <summary>
/// The cancellation token handlers run with: the server's lifetime, not the caller's. A browser navigating
/// away or a passed deadline must not stop a unit of work between COMMIT and the steps after it; the caller
/// still gets its cancellation immediately (legacy detach layer). Concurrency is bounded by
/// <see cref="AdmissionMiddleware"/>.
/// </summary>
public sealed class Execution(IHostApplicationLifetime lifetime)
{
    public CancellationToken Token => lifetime.ApplicationStopping;
}
