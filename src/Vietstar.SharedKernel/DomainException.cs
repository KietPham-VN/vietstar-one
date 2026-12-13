namespace Vietstar.SharedKernel;

/// <summary>Why a shared-kernel value was refused. Mirrors the legacy <c>DomainError</c>.</summary>
public enum DomainErrorKind
{
    InvalidIdentifier,
    InvalidAggregateVersion,
    AggregateVersionExhausted,
    InvalidCurrency,
    CurrencyMismatch,
    AmountOverflow,
    InvalidEventName,
    UncommittedAggregateVersion,
}

/// <summary>A shared-kernel invariant was violated. Maps to the same category as the legacy error.</summary>
public sealed class DomainException(DomainErrorKind kind)
    : VietstarException(CodeOf(kind), $"Domain invariant violated: {kind}.")
{
    public DomainErrorKind Kind { get; } = kind;

    private static ErrorCode CodeOf(DomainErrorKind kind) => kind switch
    {
        DomainErrorKind.InvalidIdentifier or DomainErrorKind.InvalidAggregateVersion or DomainErrorKind.InvalidCurrency
            => ErrorCode.InvalidInput,
        DomainErrorKind.CurrencyMismatch or DomainErrorKind.UncommittedAggregateVersion => ErrorCode.FailedPrecondition,
        DomainErrorKind.AggregateVersionExhausted or DomainErrorKind.AmountOverflow => ErrorCode.ResourceExhausted,
        _ => ErrorCode.Internal,
    };
}
