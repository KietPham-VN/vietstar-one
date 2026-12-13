//! Process settings read from the environment, with a `<NAME>_FILE` variant
//! for secrets. A deployment mounts the file read-only, so the value appears
//! neither in the container's environment nor in `docker inspect`; whoever
//! administers Docker can still read the mounted file.

use std::{ffi::OsString, io, path::Path};

/// Reads `name`, or the file named by `<name>_FILE`. Surrounding whitespace
/// (such as the final newline of a file) is removed; a blank variable counts
/// as unset. Setting both forms, an empty file, or an unreadable file is an
/// error that names the variable and never the value.
pub fn setting(name: &str) -> io::Result<Option<String>> {
    let file_variable = format!("{name}_FILE");
    resolve(
        name,
        std::env::var_os(name),
        &file_variable,
        std::env::var_os(&file_variable),
        |path| std::fs::read(path),
    )
}

/// `DATABASE_URL` or `DATABASE_URL_FILE`, which every process requires.
pub fn database_url() -> io::Result<String> {
    setting("DATABASE_URL")?.ok_or_else(|| invalid("DATABASE_URL is required".into()))
}

fn resolve(
    name: &str,
    value: Option<OsString>,
    file_variable: &str,
    file: Option<OsString>,
    read: impl FnOnce(&Path) -> io::Result<Vec<u8>>,
) -> io::Result<Option<String>> {
    let value = value.map(|value| text(name, value)).transpose()?.flatten();
    let file = file
        .map(|file| text(file_variable, file))
        .transpose()?
        .flatten();
    match (value, file) {
        (Some(_), Some(_)) => Err(invalid(format!("set {name} or {file_variable}, not both"))),
        (Some(value), None) => Ok(Some(value)),
        (None, Some(path)) => {
            let bytes = read(Path::new(&path)).map_err(|error| {
                io::Error::new(
                    error.kind(),
                    format!("{file_variable}: cannot read {path}: {error}"),
                )
            })?;
            let contents = String::from_utf8(bytes)
                .map_err(|_| invalid(format!("the file named by {file_variable} must be UTF-8")))?;
            match contents.trim() {
                "" => Err(invalid(format!(
                    "the file named by {file_variable} is empty"
                ))),
                trimmed => Ok(Some(trimmed.to_owned())),
            }
        }
        (None, None) => Ok(None),
    }
}

/// The trimmed text of a variable, `None` when blank.
fn text(name: &str, value: OsString) -> io::Result<Option<String>> {
    let value = value
        .into_string()
        .map_err(|_| invalid(format!("{name} must be valid Unicode")))?;
    Ok(match value.trim() {
        "" => None,
        trimmed => Some(trimmed.to_owned()),
    })
}

fn invalid(message: String) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidInput, message)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(
        value: Option<&str>,
        file: Option<&str>,
        contents: io::Result<&str>,
    ) -> io::Result<Option<String>> {
        let contents = contents.map(|text| text.as_bytes().to_vec());
        resolve(
            "SECRET",
            value.map(OsString::from),
            "SECRET_FILE",
            file.map(OsString::from),
            |path| {
                assert_eq!(path, Path::new("/run/secrets/secret"));
                contents
            },
        )
    }

    #[test]
    fn the_variable_is_used_when_no_file_is_named() {
        assert_eq!(
            run(Some(" value "), None, Ok("unused")).unwrap().as_deref(),
            Some("value")
        );
        assert_eq!(run(Some("  "), None, Ok("unused")).unwrap(), None);
        assert_eq!(run(None, None, Ok("unused")).unwrap(), None);
    }

    #[test]
    fn the_file_is_read_and_its_final_newline_dropped() {
        let value = run(
            None,
            Some("/run/secrets/secret"),
            Ok("postgresql://u:p@db/x\n"),
        )
        .unwrap();
        assert_eq!(value.as_deref(), Some("postgresql://u:p@db/x"));
    }

    #[test]
    fn both_forms_an_empty_file_or_a_missing_file_are_refused_without_the_value() {
        let both = run(Some("in-env"), Some("/run/secrets/secret"), Ok("in-file")).unwrap_err();
        assert_eq!(both.to_string(), "set SECRET or SECRET_FILE, not both");
        let empty = run(None, Some("/run/secrets/secret"), Ok(" \n")).unwrap_err();
        assert_eq!(empty.to_string(), "the file named by SECRET_FILE is empty");
        let missing = run(
            None,
            Some("/run/secrets/secret"),
            Err(io::ErrorKind::NotFound.into()),
        )
        .unwrap_err();
        assert_eq!(missing.kind(), io::ErrorKind::NotFound);
        assert!(
            missing
                .to_string()
                .starts_with("SECRET_FILE: cannot read /run/secrets/secret")
        );
    }
}
