using Mediator;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Vietstar.Application;
using Vietstar.SharedKernel;

namespace Vietstar.Database.Pipeline;

/// <summary>
/// The single authoritative transaction boundary of every command, in the legacy order:
/// BEGIN (READ COMMITTED) → authorize (also before a replay) → idempotency receipt (replay returns the stored
/// response) → handler → outbox events → receipt → COMMIT. Any failure rolls everything back. COMMIT is never
/// cancelled; a commit whose outcome is unknown is reported as unavailable and must not be blindly retried.
/// </summary>
public sealed partial class CommandTransactionBehavior<TMessage, TResponse>(
    DatabaseSession session,
    IRequestContext requestContext,
    IEnumerable<IRequestAuthorizer<TMessage>> authorizers,
    IServiceProvider services,
    ILogger<CommandTransactionBehavior<TMessage, TResponse>> logger)
    : IPipelineBehavior<TMessage, TResponse> where TMessage : IAppCommand<TResponse>
{
    public async ValueTask<TResponse> Handle(TMessage message, MessageHandlerDelegate<TMessage, TResponse> next, CancellationToken cancellationToken)
    {
        var authorizer = Authorizers.Single(authorizers);
        var context = requestContext.Current;
        var receipt = ReceiptFor(message, context);

        await session.BeginAsync(SessionMode.Command, cancellationToken).ConfigureAwait(false);
        try
        {
            TResponse response;
            try
            {
                await authorizer.AuthorizeAsync(message, context, cancellationToken).ConfigureAwait(false);
                if (receipt is not null
                    && await ReceiptStore.AcquireAsync(session, receipt, cancellationToken).ConfigureAwait(false) is { } stored)
                {
                    response = Codec().Decode(stored);
                }
                else
                {
                    response = await next(message, cancellationToken).ConfigureAwait(false);
                    await OutboxWriter.WriteAsync(session, session.Events.Items, cancellationToken).ConfigureAwait(false);
                    if (receipt is not null)
                    {
                        await ReceiptStore.CompleteAsync(session, receipt, Codec().Encode(response), cancellationToken).ConfigureAwait(false);
                    }
                }
            }
            catch (Exception error)
            {
                if (!await session.TryRollbackAsync().ConfigureAwait(false))
                {
                    LogRollbackUnconfirmed(logger, TMessage.Name);
                }
                if (logger.IsEnabled(LogLevel.Debug))
                {
                    LogRejected(logger, TMessage.Name, (error as VietstarException)?.Code.Wire() ?? error.GetType().Name);
                }
                throw Translate(error);
            }

            try
            {
                await session.CommitAsync().ConfigureAwait(false);
            }
            catch (Exception error) when (DatabaseErrors.IsDatabaseFailure(error) || error is IOException)
            {
                // The server may or may not have committed. Do not retry non-idempotent work automatically.
                LogCommitUnknown(logger, TMessage.Name);
                throw DatabaseErrors.Classify(error, logger);
            }
            return response;
        }
        finally
        {
            await session.EndAsync().ConfigureAwait(false);
        }
    }

    private static Receipt? ReceiptFor(TMessage message, OperationContext context)
    {
        if (message is not IIdempotentCommand { IdempotencyKey: { } key } idempotent)
        {
            return null;
        }
        var caller = context.Actor.PrincipalIdOrNull ?? throw new VietstarException(ErrorCode.Unauthenticated);
        return Receipt.Create(caller.Value, TMessage.Name, key, idempotent.CanonicalRequest(), idempotent.ReceiptRetention);
    }

    private IReceiptCodec<TResponse> Codec() => services.GetRequiredService<IReceiptCodec<TResponse>>();

    private Exception Translate(Exception error) => error switch
    {
        VietstarException or OperationCanceledException => error,
        _ when DatabaseErrors.IsDatabaseFailure(error) => DatabaseErrors.Classify(error, logger),
        _ => error,
    };

    [LoggerMessage(Level = LogLevel.Debug, Message = "command {Command} rejected: {Reason}")]
    private static partial void LogRejected(ILogger logger, string command, string reason);

    [LoggerMessage(Level = LogLevel.Warning, Message = "command {Command}: transaction rollback could not be confirmed")]
    private static partial void LogRollbackUnconfirmed(ILogger logger, string command);

    [LoggerMessage(Level = LogLevel.Error, Message = "command {Command}: commit outcome unknown")]
    private static partial void LogCommitUnknown(ILogger logger, string command);
}
