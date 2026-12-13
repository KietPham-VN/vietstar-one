using Mediator;
using Microsoft.Extensions.Logging;
using Vietstar.Application;

namespace Vietstar.Database.Pipeline;

/// <summary>
/// Every query: a REPEATABLE READ, READ ONLY snapshot, its authorizer, then the handler. Queries never enter
/// the write pipeline.
/// </summary>
public sealed class QueryBehavior<TMessage, TResponse>(
    DatabaseSession session,
    IRequestContext requestContext,
    IEnumerable<IRequestAuthorizer<TMessage>> authorizers,
    ILogger<QueryBehavior<TMessage, TResponse>> logger)
    : IPipelineBehavior<TMessage, TResponse> where TMessage : IAppQuery<TResponse>
{
    public async ValueTask<TResponse> Handle(TMessage message, MessageHandlerDelegate<TMessage, TResponse> next, CancellationToken cancellationToken)
    {
        var authorizer = Authorizers.Single(authorizers);
        var context = requestContext.Current;
        await session.BeginAsync(SessionMode.Query, cancellationToken).ConfigureAwait(false);
        try
        {
            await authorizer.AuthorizeAsync(message, context, cancellationToken).ConfigureAwait(false);
            var response = await next(message, cancellationToken).ConfigureAwait(false);
            await session.CommitAsync().ConfigureAwait(false);
            return response;
        }
        catch (Exception error) when (error is not Vietstar.SharedKernel.VietstarException and not OperationCanceledException
            && DatabaseErrors.IsDatabaseFailure(error))
        {
            await session.TryRollbackAsync().ConfigureAwait(false);
            throw DatabaseErrors.Classify(error, logger);
        }
        catch
        {
            await session.TryRollbackAsync().ConfigureAwait(false);
            throw;
        }
        finally
        {
            await session.EndAsync().ConfigureAwait(false);
        }
    }
}
