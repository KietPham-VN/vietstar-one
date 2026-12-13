using FluentValidation;
using Mediator;
using Vietstar.SharedKernel;

namespace Vietstar.Database.Pipeline;

/// <summary>
/// First behavior for every command and query: FluentValidation input rules, before any transaction or
/// authorization (the legacy pipeline also validated before authorizing). Clients only learn the category.
/// </summary>
public sealed class ValidationBehavior<TMessage, TResponse>(IEnumerable<IValidator<TMessage>> validators)
    : IPipelineBehavior<TMessage, TResponse> where TMessage : notnull, IMessage
{
    public async ValueTask<TResponse> Handle(TMessage message, MessageHandlerDelegate<TMessage, TResponse> next, CancellationToken cancellationToken)
    {
        foreach (var validator in validators)
        {
            var result = await validator.ValidateAsync(message, cancellationToken).ConfigureAwait(false);
            if (!result.IsValid)
            {
                throw new VietstarException(ErrorCode.InvalidInput, $"{typeof(TMessage).Name} failed validation");
            }
        }
        return await next(message, cancellationToken).ConfigureAwait(false);
    }
}
