//! Activation and password-reset email.
//!
//! Links are built only from the configured application base URL. Raw tokens
//! exist in memory until the message is handed to the SMTP server; they are
//! never logged, audited or written to the outbox. Delivery is best effort and
//! happens after commit, off the request path, so response timing does not
//! reveal whether an account exists. A lost email is recovered by requesting
//! another link.

use crate::{domain::EmailAddress, secret::SecretToken};
use lettre::{
    AsyncSmtpTransport, AsyncTransport, Message, Tokio1Executor,
    message::{Mailbox, header::ContentType},
};
use std::{net::IpAddr, sync::Arc, time::Duration};
use tokio::sync::Semaphore;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LinkPurpose {
    Activation,
    PasswordReset,
}

/// One email carrying a single-use link.
pub struct LinkMail {
    pub to: EmailAddress,
    pub display_name: String,
    pub purpose: LinkPurpose,
    pub token: SecretToken,
}

pub trait MailSink: Send + Sync {
    /// Must not block and must not log the token.
    fn deliver(&self, mail: LinkMail);
}

#[derive(Debug, thiserror::Error)]
pub enum MailConfigError {
    #[error("the application base URL must be https, or http on a loopback host")]
    BaseUrl,
    #[error("plain SMTP is allowed only to a loopback host; use smtps:// or ?tls=required")]
    InsecureSmtp,
    #[error("invalid SMTP URL or sender address")]
    Invalid,
}

pub struct SmtpMailer {
    transport: AsyncSmtpTransport<Tokio1Executor>,
    from: Mailbox,
    base_url: String,
    permits: Arc<Semaphore>,
}

impl SmtpMailer {
    pub fn new(smtp_url: &str, from: &str, base_url: &str) -> Result<Arc<Self>, MailConfigError> {
        let base_url = base_url.trim_end_matches('/').to_owned();
        if !trusted_base_url(&base_url) {
            return Err(MailConfigError::BaseUrl);
        }
        let encrypted = smtp_url.starts_with("smtps://") || requires_starttls(smtp_url);
        if !encrypted && !loopback_url(smtp_url.trim_start_matches("smtp://")) {
            return Err(MailConfigError::InsecureSmtp);
        }
        let transport = AsyncSmtpTransport::<Tokio1Executor>::from_url(smtp_url)
            .map_err(|_| MailConfigError::Invalid)?
            .timeout(Some(Duration::from_secs(10)))
            .build();
        Ok(Arc::new(Self {
            transport,
            from: from.parse().map_err(|_| MailConfigError::Invalid)?,
            base_url,
            permits: Arc::new(Semaphore::new(4)),
        }))
    }

    fn message(&self, mail: &LinkMail) -> Option<Message> {
        let (path, subject, body) = match mail.purpose {
            LinkPurpose::Activation => (
                "activate",
                "Kích hoạt tài khoản Vietstar One / Activate your Vietstar One account",
                "Một quản trị viên đã tạo tài khoản Vietstar One cho bạn. Mở liên kết sau để đặt mật khẩu (hết hạn sau 72 giờ).\n\
                 An administrator created a Vietstar One account for you. Open this link to set your password (expires in 72 hours).",
            ),
            LinkPurpose::PasswordReset => (
                "reset-password",
                "Đặt lại mật khẩu Vietstar One / Reset your Vietstar One password",
                "Có yêu cầu đặt lại mật khẩu cho tài khoản của bạn. Mở liên kết sau trong vòng 30 phút. Nếu không phải bạn, hãy bỏ qua email này.\n\
                 Someone requested a password reset for your account. Open this link within 30 minutes. If it was not you, ignore this email.",
            ),
        };
        let link = format!("{}/{path}?token={}", self.base_url, mail.token.expose());
        let to = Mailbox::new(
            Some(mail.display_name.clone()),
            mail.to.as_str().parse().ok()?,
        );
        Message::builder()
            .from(self.from.clone())
            .to(to)
            .subject(subject)
            .header(ContentType::TEXT_PLAIN)
            .body(format!("{body}\n\n{link}\n"))
            .ok()
    }
}

impl MailSink for SmtpMailer {
    fn deliver(&self, mail: LinkMail) {
        let Some(message) = self.message(&mail) else {
            tracing::warn!("could not build identity email");
            return;
        };
        let transport = self.transport.clone();
        let permits = self.permits.clone();
        let purpose = mail.purpose;
        tokio::spawn(async move {
            let Ok(_permit) = permits.acquire_owned().await else {
                return;
            };
            match transport.send(message).await {
                Ok(_) => tracing::info!(?purpose, "identity email handed to SMTP"),
                Err(error) => tracing::warn!(
                    ?purpose,
                    transient = error.is_transient(),
                    "identity email delivery failed"
                ),
            }
        });
    }
}

/// Discards mail; for servers without SMTP configured. Links are not logged.
pub struct DisabledMail;

impl MailSink for DisabledMail {
    fn deliver(&self, mail: LinkMail) {
        tracing::warn!(purpose = ?mail.purpose, "email is not configured; identity link was not sent");
    }
}

fn trusted_base_url(url: &str) -> bool {
    if let Some(rest) = url.strip_prefix("https://") {
        return !rest.is_empty() && !rest.contains(['?', '#', '@']);
    }
    url.strip_prefix("http://")
        .is_some_and(|rest| !rest.contains(['?', '#', '@']) && loopback_url(rest))
}

/// `smtp://…?tls=required`, judged from the query string alone (never from
/// text that merely appears in credentials or the path), with exactly one
/// `tls` parameter so the transport cannot read a different one.
fn requires_starttls(url: &str) -> bool {
    let Some(query) = url
        .strip_prefix("smtp://")
        .and_then(|rest| rest.split_once('?'))
    else {
        return false;
    };
    let tls: Vec<&str> = query
        .1
        .split('&')
        .filter_map(|pair| pair.split_once('='))
        .filter(|(key, _)| *key == "tls")
        .map(|(_, value)| value)
        .collect();
    tls == ["required"]
}

fn loopback_url(authority_and_path: &str) -> bool {
    let authority = authority_and_path
        .split(['/', '?'])
        .next()
        .unwrap_or_default();
    let authority = authority
        .rsplit_once('@')
        .map_or(authority, |(_, host)| host);
    let host = if let Some(bracketed) = authority.strip_prefix('[') {
        bracketed.split(']').next().unwrap_or_default()
    } else {
        authority.split(':').next().unwrap_or_default()
    };
    host == "localhost" || host.parse::<IpAddr>().is_ok_and(|ip| ip.is_loopback())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn starttls_is_read_from_the_query_only() {
        assert!(requires_starttls(
            "smtp://relay.example.vn:587?tls=required"
        ));
        assert!(!requires_starttls(
            "smtp://user:tls=required@relay.example.vn:587"
        ));
        assert!(!requires_starttls(
            "smtp://relay.example.vn:587?tls=opportunistic"
        ));
        assert!(!requires_starttls(
            "smtp://relay.example.vn?tls=required&tls=none"
        ));
        assert!(!requires_starttls(
            "smtp://relay.example.vn/?x=tls=required"
        ));
    }

    #[test]
    fn links_and_smtp_require_tls_outside_loopback() {
        assert!(trusted_base_url("https://erp.example.vn"));
        assert!(trusted_base_url("http://localhost:8080"));
        assert!(trusted_base_url("http://127.0.0.1:5173"));
        assert!(!trusted_base_url("http://erp.example.vn"));
        assert!(!trusted_base_url("https://evil.example?x=https://erp"));
        assert!(!trusted_base_url("http://localhost@evil.example"));
        assert!(loopback_url("127.0.0.1:11025"));
        assert!(loopback_url("[::1]:25"));
        assert!(!loopback_url("mail.example.vn:25"));
        assert!(matches!(
            SmtpMailer::new(
                "smtp://mail.example.vn:25",
                "a@example.vn",
                "https://erp.example.vn"
            ),
            Err(MailConfigError::InsecureSmtp)
        ));
    }
}
