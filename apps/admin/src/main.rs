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

/// `RUST_LOG` directives, `info` when unset or invalid.
fn log_filter() -> tracing_subscriber::EnvFilter {
    tracing_subscriber::EnvFilter::try_from_default_env()
        .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("info"))
}
