use crate::ApplicationError;
use std::future::Future;
use tracing::Instrument;
use vietstar_shared_kernel::ExecutionContext;

pub trait Query: Send + Sync {
    type Output: Send;
    const NAME: &'static str;

    fn validate(&self) -> Result<(), ApplicationError>;
}

/// Resolve resource scope before handing the typed query to its read model.
pub trait QueryHandler<Q: Query>: Sync {
    type Scope: Send;

    fn scope(
        &self,
        query: &Q,
        context: &ExecutionContext,
    ) -> impl Future<Output = Result<Self::Scope, ApplicationError>> + Send;

    fn handle(
        &self,
        query: Q,
        scope: Self::Scope,
    ) -> impl Future<Output = Result<Q::Output, ApplicationError>> + Send;
}

pub async fn execute_query<H, Q>(
    handler: &H,
    query: Q,
    context: &ExecutionContext,
) -> Result<Q::Output, ApplicationError>
where
    H: QueryHandler<Q>,
    Q: Query,
{
    async {
        let result = async {
            query.validate()?;
            let scope = handler.scope(&query, context).await?;
            handler.handle(query, scope).await
        }
        .await;
        if let Err(error) = &result {
            tracing::debug!(error_code = error.code(), "query failed");
        }
        result
    }
    .instrument(vietstar_observability::query_span(Q::NAME, context))
    .await
}
