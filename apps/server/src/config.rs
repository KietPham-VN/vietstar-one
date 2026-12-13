//! Server settings shared by every module, read from the environment at
//! startup. Invalid values stop the server rather than falling back to
//! weaker settings.

use std::{io, net::SocketAddr};

pub(crate) type ServerError = Box<dyn std::error::Error + Send + Sync>;

pub(crate) fn invalid(message: impl Into<String>) -> ServerError {
    io::Error::new(io::ErrorKind::InvalidInput, message.into()).into()
}

pub(crate) fn variable(name: &str) -> Result<Option<String>, ServerError> {
    match std::env::var(name) {
        Ok(value) if value.trim().is_empty() => Ok(None),
        Ok(value) => Ok(Some(value.trim().to_owned())),
        Err(std::env::VarError::NotPresent) => Ok(None),
        Err(_) => Err(invalid(format!("{name} must be valid Unicode"))),
    }
}

pub(crate) fn number<T: std::str::FromStr>(name: &str, default: T) -> Result<T, ServerError> {
    variable(name)?.map_or(Ok(default), |value| {
        value
            .parse()
            .map_err(|_| invalid(format!("{name} must be a number")))
    })
}

pub(crate) fn split_list(value: &str) -> Vec<String> {
    value
        .split(',')
        .map(str::trim)
        .filter(|item| !item.is_empty())
        .map(str::to_owned)
        .collect()
}

/// The deployment environment, from `VIETSTAR_ENVIRONMENT`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Environment {
    /// The default. Allows loopback development origins and cookies.
    Development,
    /// Refuses every development-only setting; see the module documentation.
    Production,
}

impl Environment {
    fn parse(value: Option<&str>) -> Result<Self, ServerError> {
        match value {
            None | Some("development") => Ok(Self::Development),
            Some("production") => Ok(Self::Production),
            Some(_) => Err(invalid(
                "VIETSTAR_ENVIRONMENT must be development or production",
            )),
        }
    }

    pub fn is_production(self) -> bool {
        self == Self::Production
    }
}

/// Reads `VIETSTAR_ENVIRONMENT`. Callers gating other development-only
/// switches, such as gRPC reflection, use this same value.
pub fn environment() -> Result<Environment, ServerError> {
    Environment::parse(variable("VIETSTAR_ENVIRONMENT")?.as_deref())
}

/// A `0`/`1` switch that is off when unset.
pub(crate) fn switch(name: &str) -> Result<bool, ServerError> {
    match variable(name)?.as_deref() {
        None | Some("0") => Ok(false),
        Some("1") => Ok(true),
        Some(_) => Err(invalid(format!("{name} must be 0 or 1"))),
    }
}

/// A listener address, on loopback at `port` when unset.
pub(crate) fn address(name: &str, port: u16) -> Result<SocketAddr, ServerError> {
    match std::env::var(name) {
        Ok(value) => value
            .parse()
            .map_err(|error| invalid(format!("Invalid {name}: {error}"))),
        Err(std::env::VarError::NotPresent) => Ok(SocketAddr::from(([127, 0, 0, 1], port))),
        Err(error) => Err(error.into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_environment_defaults_to_development_and_rejects_unknown_values() {
        assert_eq!(Environment::parse(None).unwrap(), Environment::Development);
        assert_eq!(
            Environment::parse(Some("development")).unwrap(),
            Environment::Development
        );
        assert!(
            Environment::parse(Some("production"))
                .unwrap()
                .is_production()
        );
        for value in ["prod", "Production", "staging", "1"] {
            assert!(Environment::parse(Some(value)).is_err(), "{value}");
        }
    }

    #[test]
    fn lists_drop_blank_items() {
        assert_eq!(split_list(" a, ,b ,"), ["a", "b"]);
        assert!(split_list("").is_empty());
    }
}
