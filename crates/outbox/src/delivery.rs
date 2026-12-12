//! The restricted transaction a consumer receives.
//!
//! The worker owns the delivery transaction: the inbox receipt, the consumer's
//! effects and the lease fence commit together or not at all. A consumer can
//! therefore only run statically known, single statements through the
//! extended protocol (`sqlx::query*` with bound parameters), and statements
//! that would end the transaction, open or release savepoints, or change
//! session state are refused before they reach PostgreSQL:
//!
//! - no raw connection is exposed, so `raw_sql`, multi-statement strings,
//!   swapping the connection and `Transaction::commit` are unavailable;
//! - the extended protocol rejects multiple statements in one string;
//! - a refused statement marks the delivery as misused and the worker
//!   dead-letters the event instead of retrying it.
//!
//! What this cannot prevent: effects through a pool or client the consumer
//! captured itself, effects inside SQL functions it calls (for example
//! `set_config(..., false)`, which the worker resets before committing, or
//! `dblink`), and `unsafe` code. Atomicity covers only work done through
//! this type.

use sqlx::{
    Postgres, Transaction,
    postgres::{PgArguments, PgQueryResult, PgRow},
    query::{Query, QueryAs, QueryScalar},
};

/// Leading keywords a consumer may not run inside the worker's transaction.
const REFUSED: &[&str] = &[
    "ABORT",
    "BEGIN",
    "CHECKPOINT",
    "CLOSE",
    "COMMIT",
    "COPY",
    "DEALLOCATE",
    "DECLARE",
    "DISCARD",
    "END",
    "EXECUTE",
    "FETCH",
    "LISTEN",
    "LOAD",
    "MOVE",
    "PREPARE",
    "RELEASE",
    "RESET",
    "ROLLBACK",
    "SAVEPOINT",
    "SET",
    "START",
    "UNLISTEN",
    "VACUUM",
];

pub struct DeliveryTx {
    transaction: Transaction<'static, Postgres>,
    misused: bool,
}

impl DeliveryTx {
    pub(crate) fn new(transaction: Transaction<'static, Postgres>) -> Self {
        Self {
            transaction,
            misused: false,
        }
    }

    /// Returns the transaction and whether the consumer tried to control it.
    pub(crate) fn into_parts(self) -> (Transaction<'static, Postgres>, bool) {
        (self.transaction, self.misused)
    }

    /// Runs one statement. `bind` adds the parameters, e.g. `|q| q.bind(id)`.
    pub async fn execute<'q>(
        &mut self,
        sql: &'static str,
        bind: impl FnOnce(Query<'q, Postgres, PgArguments>) -> Query<'q, Postgres, PgArguments>
        + Send
        + 'q,
    ) -> Result<PgQueryResult, sqlx::Error> {
        self.check(sql)?;
        bind(sqlx::query(sql)).execute(&mut *self.transaction).await
    }

    pub async fn fetch_optional<'q, T>(
        &mut self,
        sql: &'static str,
        bind: impl FnOnce(
            QueryAs<'q, Postgres, T, PgArguments>,
        ) -> QueryAs<'q, Postgres, T, PgArguments>
        + Send
        + 'q,
    ) -> Result<Option<T>, sqlx::Error>
    where
        T: for<'r> sqlx::FromRow<'r, PgRow> + Send + Unpin + 'q,
    {
        self.check(sql)?;
        bind(sqlx::query_as::<_, T>(sql))
            .fetch_optional(&mut *self.transaction)
            .await
    }

    pub async fn fetch_all<'q, T>(
        &mut self,
        sql: &'static str,
        bind: impl FnOnce(
            QueryAs<'q, Postgres, T, PgArguments>,
        ) -> QueryAs<'q, Postgres, T, PgArguments>
        + Send
        + 'q,
    ) -> Result<Vec<T>, sqlx::Error>
    where
        T: for<'r> sqlx::FromRow<'r, PgRow> + Send + Unpin + 'q,
    {
        self.check(sql)?;
        bind(sqlx::query_as::<_, T>(sql))
            .fetch_all(&mut *self.transaction)
            .await
    }

    pub async fn fetch_scalar<'q, T>(
        &mut self,
        sql: &'static str,
        bind: impl FnOnce(
            QueryScalar<'q, Postgres, T, PgArguments>,
        ) -> QueryScalar<'q, Postgres, T, PgArguments>
        + Send
        + 'q,
    ) -> Result<Option<T>, sqlx::Error>
    where
        T: sqlx::Type<Postgres> + for<'r> sqlx::Decode<'r, Postgres> + Send + Unpin + 'q,
        (T,): for<'r> sqlx::FromRow<'r, PgRow>,
    {
        self.check(sql)?;
        bind(sqlx::query_scalar::<_, T>(sql))
            .fetch_optional(&mut *self.transaction)
            .await
    }

    fn check(&mut self, sql: &str) -> Result<(), sqlx::Error> {
        if allowed(sql) {
            return Ok(());
        }
        self.misused = true;
        Err(sqlx::Error::InvalidArgument(
            "transaction and session control are not allowed in an outbox consumer".into(),
        ))
    }
}

/// True when the statement's leading keyword is not transaction or session control.
fn allowed(sql: &str) -> bool {
    let Some(keyword) = leading_keyword(sql) else {
        return false;
    };
    !REFUSED
        .iter()
        .any(|refused| keyword.eq_ignore_ascii_case(refused))
}

fn leading_keyword(sql: &str) -> Option<&str> {
    let mut rest = sql;
    loop {
        rest = rest.trim_start_matches(|c: char| c.is_whitespace() || c == '(' || c == ';');
        if let Some(comment) = rest.strip_prefix("--") {
            rest = comment.split_once('\n').map_or("", |(_, after)| after);
        } else if rest.starts_with("/*") {
            rest = skip_block_comment(rest)?;
        } else {
            break;
        }
    }
    let end = rest
        .find(|c: char| !c.is_ascii_alphabetic())
        .unwrap_or(rest.len());
    (end > 0).then(|| &rest[..end])
}

/// PostgreSQL block comments nest.
fn skip_block_comment(sql: &str) -> Option<&str> {
    let mut depth = 0usize;
    let mut index = 0;
    let bytes = sql.as_bytes();
    while index + 1 < bytes.len() {
        match (bytes[index], bytes[index + 1]) {
            (b'/', b'*') => {
                depth += 1;
                index += 2;
            }
            (b'*', b'/') => {
                depth -= 1;
                index += 2;
                if depth == 0 {
                    return Some(&sql[index..]);
                }
            }
            _ => index += 1,
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::allowed;

    #[test]
    fn data_statements_are_allowed() {
        for sql in [
            "SELECT 1",
            "  insert into t values ($1)",
            "UPDATE t SET a = 1",
            "DELETE FROM t",
            "WITH x AS (SELECT 1) SELECT * FROM x",
            "(SELECT 1)",
            "-- note\nSELECT 1",
            "/* outer /* inner */ */ SELECT 1",
            "SELECT set_config('x.y', '1', true)",
            "LOCK TABLE t IN SHARE MODE",
            "CALL p()",
        ] {
            assert!(allowed(sql), "{sql}");
        }
    }

    #[test]
    fn transaction_and_session_control_are_refused() {
        for sql in [
            "COMMIT",
            "commit",
            " ; COMMIT",
            "END",
            "ROLLBACK",
            "ABORT",
            "BEGIN",
            "START TRANSACTION",
            "SAVEPOINT s",
            "RELEASE SAVEPOINT s",
            "PREPARE TRANSACTION 'x'",
            "SET search_path = evil",
            "set local statement_timeout = 0",
            "RESET ALL",
            "DISCARD ALL",
            "LISTEN channel",
            "COPY t FROM STDIN",
            "-- hidden\nCOMMIT",
            "/* hidden */ COMMIT",
            "/* unterminated COMMIT",
            "",
            "   ",
            "-- only a comment",
        ] {
            assert!(!allowed(sql), "{sql}");
        }
    }
}
