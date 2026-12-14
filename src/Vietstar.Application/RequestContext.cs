using Vietstar.SharedKernel;

namespace Vietstar.Application;

/// <summary>
/// The scoped execution context of the current request. The transport, worker or operator CLI sets it once
/// per scope before sending a command or query.
/// </summary>
public interface IRequestContext
{
    OperationContext Current { get; }
}

/// <summary>Default scoped implementation; <see cref="Set"/> may be called once per scope.</summary>
public sealed class RequestContext : IRequestContext
{
    private OperationContext? _current;

    public OperationContext Current =>
        _current ?? throw new InvalidOperationException("The execution context was not set for this scope.");

    public bool IsSet => _current is not null;

    public void Set(OperationContext context)
    {
        ArgumentNullException.ThrowIfNull(context);
        if (_current is not null && !ReferenceEquals(_current, context))
        {
            throw new InvalidOperationException("The execution context is already set for this scope.");
        }
        _current = context;
    }
}
