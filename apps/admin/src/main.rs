//! Operator commands for identity administration. They need database
//! credentials and are not reachable over the network.
//!
//! Passwords are never accepted as arguments: they are read from a hidden
//! terminal prompt, or from standard input with `--password-stdin`.

use sqlx::postgres::PgPoolOptions;
use std::{
    error::Error,
    io::{self, BufRead, IsTerminal},
};
use vietstar_identity::{
    maintenance::{self, AdminAccount, BootstrapOutcome},
    password::{HashingConfig, PasswordHasher},
};
use vietstar_shared_kernel::{Actor, CorrelationId, ExecutionContext, RequestId};

type AdminError = Box<dyn Error + Send + Sync>;

const USAGE: &str = "usage:
  vietstar-admin migrate
  vietstar-admin migrate-status
  vietstar-admin sync-permissions
  vietstar-admin bootstrap-admin --username <name> --email <address> [--display-name <name>] [--password-stdin]
  vietstar-admin recover-admin --username <name> --confirm [--password-stdin]

DATABASE_URL must point at the application database.";

fn invalid(message: impl Into<String>) -> AdminError {
    io::Error::new(io::ErrorKind::InvalidInput, message.into()).into()
}

struct Options {
    command: String,
    username: Option<String>,
    email: Option<String>,
    display_name: Option<String>,
    password_stdin: bool,
    confirm: bool,
}

fn parse(arguments: Vec<String>) -> Result<Options, AdminError> {
    let mut arguments = arguments.into_iter();
    let command = arguments.next().ok_or_else(|| invalid(USAGE))?;
    let mut options = Options {
        command,
        username: None,
        email: None,
        display_name: None,
        password_stdin: false,
        confirm: false,
    };
    while let Some(flag) = arguments.next() {
        let mut value = || {
            arguments
                .next()
                .ok_or_else(|| invalid(format!("{flag} needs a value")))
        };
        match flag.as_str() {
            "--username" => options.username = Some(value()?),
            "--email" => options.email = Some(value()?),
            "--display-name" => options.display_name = Some(value()?),
            "--password-stdin" => options.password_stdin = true,
            "--confirm" => options.confirm = true,
            "--password" => {
                return Err(invalid(
                    "passwords are not accepted as arguments; use the prompt or --password-stdin",
                ));
            }
            _ => return Err(invalid(format!("unknown argument {flag}\n{USAGE}"))),
        }
    }
    Ok(options)
}

fn read_password(from_stdin: bool) -> Result<String, AdminError> {
    if from_stdin {
        let mut line = String::new();
        io::stdin().lock().read_line(&mut line)?;
        return Ok(line.trim_end_matches(['\r', '\n']).to_owned());
    }
    if !io::stdin().is_terminal() {
        return Err(invalid(
            "no terminal for the password prompt; use --password-stdin",
        ));
    }
    let first = rpassword::prompt_password("New password (12-128 characters): ")?;
    let second = rpassword::prompt_password("Repeat the password: ")?;
    if first != second {
        return Err(invalid("the passwords do not match"));
    }
    Ok(first)
}

#[tokio::main]
async fn main() -> Result<(), AdminError> {
    tracing_subscriber::fmt()
        .with_writer(io::stderr)
        .with_env_filter(log_filter())
        .init();
    let options = parse(std::env::args().skip(1).collect())?;
    let database_url =
        std::env::var("DATABASE_URL").map_err(|_| invalid("DATABASE_URL is required"))?;
    let pool = PgPoolOptions::new()
        .max_connections(2)
        .connect(&database_url)
        .await?;
    let context = ExecutionContext::new(
        RequestId::generate(),
        CorrelationId::generate(),
        None,
        Actor::Anonymous,
    );
    let result = run(&pool, &context, options).await;
    pool.close().await;
    result
}

async fn run(
    pool: &sqlx::PgPool,
    context: &ExecutionContext,
    options: Options,
) -> Result<(), AdminError> {
    match options.command.as_str() {
        // Forward-only: applies the migrations embedded in this binary. It
        // refuses a database that has applied a migration this binary does
        // not know (a newer release) or whose recorded checksum differs.
        "migrate" => {
            let before = migration_status(pool).await?;
            if !before.unknown.is_empty() || !before.modified.is_empty() {
                return Err(invalid(before.describe()));
            }
            vietstar_database::MIGRATOR.run(pool).await?;
            let after = migration_status(pool).await?;
            println!(
                "migrations: {} applied now, {} in total, none pending",
                before.pending.len(),
                after.applied
            );
        }
        // Read-only. Exit status 0 means this binary's schema expectations
        // match the database: no unknown or modified migration. Pending
        // migrations are reported but allowed (run `migrate`).
        "migrate-status" => {
            let status = migration_status(pool).await?;
            println!("{}", status.describe());
            if !status.unknown.is_empty() || !status.modified.is_empty() {
                return Err(invalid(
                    "the database does not match this release's migrations",
                ));
            }
        }
        "sync-permissions" => {
            let report = maintenance::sync_permissions(pool, context).await?;
            println!(
                "permission catalog synchronized: {} upserted, {} deprecated",
                report.upserted, report.deprecated
            );
        }
        "bootstrap-admin" => {
            let username = options
                .username
                .ok_or_else(|| invalid("--username is required"))?;
            let email = options
                .email
                .ok_or_else(|| invalid("--email is required"))?;
            let display_name = options.display_name.unwrap_or_else(|| username.clone());
            if maintenance::active_administrators(pool).await? > 0 {
                println!("an active administrator already exists; nothing changed");
                return Ok(());
            }
            let password = read_password(options.password_stdin)?;
            let hasher = PasswordHasher::new(HashingConfig::default())?;
            let outcome = maintenance::bootstrap_admin(
                pool,
                &hasher,
                context,
                AdminAccount {
                    username: &username,
                    email: &email,
                    display_name: &display_name,
                },
                &password,
            )
            .await?;
            match outcome {
                BootstrapOutcome::Created(id) => {
                    println!("administrator {username} created ({id})")
                }
                BootstrapOutcome::AlreadyBootstrapped => {
                    println!("an active administrator already exists; nothing changed");
                }
            }
        }
        "recover-admin" => {
            if !options.confirm {
                return Err(invalid(
                    "recover-admin resets the account's password, signs it out everywhere and makes it a global administrator; repeat with --confirm",
                ));
            }
            let username = options
                .username
                .ok_or_else(|| invalid("--username is required"))?;
            let password = read_password(options.password_stdin)?;
            let hasher = PasswordHasher::new(HashingConfig::default())?;
            let id =
                maintenance::recover_admin(pool, &hasher, context, &username, &password).await?;
            println!("administrator {username} recovered ({id})");
        }
        _ => return Err(invalid(USAGE)),
    }
    Ok(())
}

struct MigrationStatus {
    applied: usize,
    pending: Vec<i64>,
    unknown: Vec<i64>,
    modified: Vec<i64>,
}

impl MigrationStatus {
    fn describe(&self) -> String {
        format!(
            "migrations: {} applied, pending {:?}, unknown to this release {:?}, modified {:?}",
            self.applied, self.pending, self.unknown, self.modified
        )
    }
}

/// Compares `_sqlx_migrations` with the migrations embedded in this binary.
async fn migration_status(pool: &sqlx::PgPool) -> Result<MigrationStatus, AdminError> {
    let exists: bool =
        sqlx::query_scalar("SELECT to_regclass('public._sqlx_migrations') IS NOT NULL")
            .fetch_one(pool)
            .await?;
    let recorded: Vec<(i64, Vec<u8>, bool)> = if exists {
        sqlx::query_as("SELECT version, checksum, success FROM _sqlx_migrations ORDER BY version")
            .fetch_all(pool)
            .await?
    } else {
        Vec::new()
    };
    if let Some((version, ..)) = recorded.iter().find(|(.., success)| !success) {
        return Err(invalid(format!(
            "migration {version} is recorded as failed; repair it before deploying"
        )));
    }
    let known = vietstar_database::MIGRATOR
        .iter()
        .filter(|migration| migration.migration_type.is_up_migration());
    let mut status = MigrationStatus {
        applied: recorded.len(),
        pending: Vec::new(),
        unknown: Vec::new(),
        modified: Vec::new(),
    };
    for migration in known.clone() {
        match recorded
            .iter()
            .find(|(version, ..)| *version == migration.version)
        {
            None => status.pending.push(migration.version),
            Some((_, checksum, _)) if checksum.as_slice() != &*migration.checksum => {
                status.modified.push(migration.version)
            }
            Some(_) => {}
        }
    }
    for (version, ..) in &recorded {
        if !known.clone().any(|migration| migration.version == *version) {
            status.unknown.push(*version);
        }
    }
    Ok(status)
}

/// `RUST_LOG` directives, `info` when unset or invalid.
fn log_filter() -> tracing_subscriber::EnvFilter {
    tracing_subscriber::EnvFilter::try_from_default_env()
        .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("info"))
}
