namespace Vietstar.SharedKernel;

/// <summary>
/// The public error categories. Clients only ever learn the category and its wire code; see
/// <see cref="ErrorCodes.Wire"/> and the gRPC mapping in the transport layer.
/// </summary>
public enum ErrorCode
{
    InvalidInput,
    NotFound,
    Conflict,
    FailedPrecondition,
    Unauthenticated,
    PermissionDenied,
    ResourceExhausted,
    ConcurrencyConflict,
    Infrastructure,
    Internal,
}

public static class ErrorCodes
{
    /// <summary>The snake_case code sent in the <c>vietstar-error-code</c> trailer.</summary>
    public static string Wire(this ErrorCode code) => code switch
    {
        ErrorCode.InvalidInput => "invalid_input",
        ErrorCode.NotFound => "not_found",
        ErrorCode.Conflict => "conflict",
        ErrorCode.FailedPrecondition => "failed_precondition",
        ErrorCode.Unauthenticated => "unauthenticated",
        ErrorCode.PermissionDenied => "permission_denied",
        ErrorCode.ResourceExhausted => "resource_exhausted",
        ErrorCode.ConcurrencyConflict => "concurrency_conflict",
        ErrorCode.Infrastructure => "infrastructure_unavailable",
        ErrorCode.Internal => "internal_error",
        _ => "internal_error",
    };

    /// <summary>The fixed, non-revealing message for each category.</summary>
    public static string Message(this ErrorCode code) => code switch
    {
        ErrorCode.InvalidInput => "invalid input",
        ErrorCode.NotFound => "resource not found",
        ErrorCode.Conflict => "resource conflict",
        ErrorCode.FailedPrecondition => "failed precondition",
        ErrorCode.Unauthenticated => "authentication required",
        ErrorCode.PermissionDenied => "permission denied",
        ErrorCode.ResourceExhausted => "resource limit exceeded",
        ErrorCode.ConcurrencyConflict => "concurrent modification",
        ErrorCode.Infrastructure => "infrastructure unavailable",
        ErrorCode.Internal => "internal error",
        _ => "internal error",
    };
}

/// <summary>
/// A categorized business or application failure. Domain models, validators, policies and handlers throw it;
/// the command pipeline rolls back and the transport maps <see cref="Code"/> to a status.
/// </summary>
public class VietstarException : Exception
{
    public VietstarException(ErrorCode code)
        : base(code.Message()) => Code = code;

    public VietstarException(ErrorCode code, string detail)
        : base(detail) => Code = code;

    public VietstarException(ErrorCode code, string detail, Exception innerException)
        : base(detail, innerException) => Code = code;

    public ErrorCode Code { get; }
}
