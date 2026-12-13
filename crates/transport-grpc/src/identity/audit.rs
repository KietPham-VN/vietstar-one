//! The identity audit trail.

use super::*;

fn audit_record(view: AuditView) -> pb::AuditRecord {
    pb::AuditRecord {
        id: view.id.to_string(),
        action: view.action,
        resource_type: view.resource_type,
        resource_id: view.resource_id.to_string(),
        actor_id: view.actor_id.map(|id| id.to_string()).unwrap_or_default(),
        request_id: view.request_id.to_string(),
        correlation_id: view.correlation_id.to_string(),
        occurred_at: Some(timestamp(view.occurred_at)),
    }
}

#[tonic::async_trait]
impl AuditService for Authenticator {
    async fn list_audit_records(
        &self,
        request: Request<pb::ListAuditRecordsRequest>,
    ) -> Reply<pb::ListAuditRecordsResponse> {
        let caller = self.caller(&request, Csrf::Required).await?;
        let body = request.into_inner();
        let page = self
            .identity()
            .list_audit_records(
                &caller.context,
                page_size(body.page_size)?,
                &body.page_token,
                &body.resource_id,
            )
            .await
            .map_err(status)?;
        Ok(Response::new(pb::ListAuditRecordsResponse {
            records: page.items.into_iter().map(audit_record).collect(),
            next_page_token: page.next_page_token.unwrap_or_default(),
        }))
    }
}
