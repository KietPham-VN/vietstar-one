using Google.Protobuf;
using Grpc.Core;
using Grpc.Core.Interceptors;
using Microsoft.Extensions.Logging;
using Vietstar.SharedKernel;

namespace Vietstar.Transport.Grpc;

/// <summary>
/// Maps application errors to gRPC statuses with the stable category in the <c>vietstar-error-code</c> trailer
/// and a fixed message: clients never see internal details. Same table as the legacy transport.
/// </summary>
public static class GrpcErrors
{
    public const string ErrorCodeTrailer = "vietstar-error-code";

    public static StatusCode StatusOf(ErrorCode code) => code switch
    {
        ErrorCode.InvalidInput => StatusCode.InvalidArgument,
        ErrorCode.NotFound => StatusCode.NotFound,
        ErrorCode.Conflict => StatusCode.AlreadyExists,
        ErrorCode.FailedPrecondition => StatusCode.FailedPrecondition,
        ErrorCode.Unauthenticated => StatusCode.Unauthenticated,
        ErrorCode.PermissionDenied => StatusCode.PermissionDenied,
        ErrorCode.ResourceExhausted => StatusCode.ResourceExhausted,
        ErrorCode.ConcurrencyConflict => StatusCode.Aborted,
        ErrorCode.Infrastructure => StatusCode.Unavailable,
        ErrorCode.Internal => StatusCode.Internal,
        _ => StatusCode.Internal,
    };

    public static RpcException ToRpcException(ErrorCode code) =>
        new(new Status(StatusOf(code), code.Message()), new Metadata { { ErrorCodeTrailer, code.Wire() } });

    /// <summary>Shorthand for request fields protobuf cannot express as invalid.</summary>
    public static RpcException Invalid() => ToRpcException(ErrorCode.InvalidInput);
}

/// <summary>Translates exceptions escaping a service method. Unexpected exceptions are logged and become INTERNAL.</summary>
public sealed partial class GrpcErrorInterceptor(ILogger<GrpcErrorInterceptor> logger) : Interceptor
{
    public override async Task<TResponse> UnaryServerHandler<TRequest, TResponse>(
        TRequest request, ServerCallContext context, UnaryServerMethod<TRequest, TResponse> continuation)
    {
        ArgumentNullException.ThrowIfNull(continuation);
        ArgumentNullException.ThrowIfNull(context);
        var call = context.GetHttpContext().Features.Get<RpcCallFeature>();
        try
        {
            var response = await continuation(request, context).ConfigureAwait(false);
            if (call is not null)
            {
                // A handler that outlived its deadline (a commit cannot be cancelled) still returns: the caller
                // was already answered DEADLINE_EXCEEDED, and the telemetry says so.
                call.Status = Expired(context) ? StatusCode.DeadlineExceeded : StatusCode.OK;
                // The size the serializer is about to compute anyway: a walk over the message, no serialization.
                call.ResponseBytes = call.MeasureSizes && response is IMessage message ? message.CalculateSize() : null;
            }
            return response;
        }
        catch (VietstarException error)
        {
            throw Observed(call, GrpcErrors.ToRpcException(error.Code));
        }
        catch (RpcException error)
        {
            Observed(call, error);
            throw;
        }
        catch (OperationCanceledException) when (context.CancellationToken.IsCancellationRequested)
        {
            // The caller left or the deadline passed; the handler itself ran on the server lifetime token.
            // The reply is unchanged; the telemetry tells the two apart.
            if (call is not null)
            {
                call.Status = Expired(context) ? StatusCode.DeadlineExceeded : StatusCode.Cancelled;
            }
            throw new RpcException(new Status(StatusCode.Cancelled, "cancelled"));
        }
        catch (Exception error)
        {
            LogUnexpected(logger, context.Method, error);
            throw Observed(call, GrpcErrors.ToRpcException(ErrorCode.Internal));
        }
    }

    private static bool Expired(ServerCallContext context) => context.Deadline <= DateTime.UtcNow;

    private static RpcException Observed(RpcCallFeature? call, RpcException error)
    {
        if (call is not null)
        {
            call.Status = error.StatusCode;
        }
        return error;
    }

    [LoggerMessage(Level = LogLevel.Error, Message = "unexpected failure in {Method}")]
    private static partial void LogUnexpected(ILogger logger, string method, Exception error);
}
