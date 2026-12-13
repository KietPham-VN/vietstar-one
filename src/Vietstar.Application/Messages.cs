using Mediator;

namespace Vietstar.Application;

/// <summary>
/// A state-changing use case. Every command runs through the mandatory command pipeline:
/// validation, then one PostgreSQL transaction holding authorization (again on every replay), the
/// idempotency receipt, the handler, audit, outbox and the receipt, committed only when all succeed.
/// </summary>
/// <typeparam name="TResponse">The command's result.</typeparam>
public interface IAppCommand<out TResponse> : ICommand<TResponse>
{
    /// <summary>Stable label used in receipts, logs and audit, e.g. <c>catalog.product.create</c>.</summary>
    static abstract string Name { get; }
}

/// <summary>
/// A read-only use case. Queries run in a read-only snapshot transaction after authorization and never
/// enter the write pipeline.
/// </summary>
public interface IAppQuery<out TResponse> : IQuery<TResponse>
{
    static abstract string Name { get; }
}

/// <summary>
/// A command that clients may retry with an idempotency key. A retry with the same key and the same
/// canonical request returns the stored response; a different request under the same key is a conflict.
/// </summary>
public interface IIdempotentCommand
{
    /// <summary>The client key, or null when the client sent none (the command then runs without a receipt).</summary>
    string? IdempotencyKey { get; }

    /// <summary>Canonical bytes covering every input that affects the result (see <see cref="CanonicalJson"/>).</summary>
    byte[] CanonicalRequest();

    /// <summary>How long a successful receipt is kept.</summary>
    TimeSpan ReceiptRetention => TimeSpan.FromHours(24);
}

/// <summary>
/// Converts a command's response to and from the JSON stored in <c>command_idempotency.response</c>.
/// Registered once per idempotent command response type.
/// </summary>
public interface IReceiptCodec<TResponse>
{
    string Encode(TResponse response);

    TResponse Decode(string json);
}
