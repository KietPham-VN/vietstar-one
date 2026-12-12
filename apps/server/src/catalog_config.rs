//! Catalog configuration: photographs live in an S3-compatible bucket
//! (Garage locally). Invalid or partial settings stop the server.

use crate::identity_config::{invalid, variable};
use object_store::aws::AmazonS3Builder;
use std::sync::Arc;
use vietstar_catalog::{Catalog, CatalogConfig, media::MediaStore};

type ServerError = Box<dyn std::error::Error + Send + Sync>;

fn required(name: &str) -> Result<String, ServerError> {
    variable(name)?.ok_or_else(|| {
        invalid(format!(
            "{name} is required for catalog photographs; run `task infra:up` locally"
        ))
    })
}

/// Plain HTTP is accepted only for a loopback endpoint such as local Garage.
fn endpoint(value: &str) -> Result<(String, bool), ServerError> {
    let Some((scheme, rest)) = value.split_once("://") else {
        return Err(invalid("VIETSTAR_S3_ENDPOINT must be an http(s) URL"));
    };
    let host = rest.split(['/', ':']).next().unwrap_or_default();
    let loopback = host == "localhost"
        || host
            .parse::<std::net::IpAddr>()
            .is_ok_and(|ip| ip.is_loopback());
    match scheme {
        "https" => Ok((value.to_owned(), false)),
        "http" if loopback => Ok((value.to_owned(), true)),
        _ => Err(invalid(
            "VIETSTAR_S3_ENDPOINT must use https unless it is a loopback address",
        )),
    }
}

pub fn catalog(pool: sqlx::PgPool) -> Result<Arc<Catalog>, ServerError> {
    let (endpoint, allow_http) = endpoint(&required("VIETSTAR_S3_ENDPOINT")?)?;
    let store = AmazonS3Builder::new()
        .with_endpoint(endpoint)
        .with_allow_http(allow_http)
        .with_virtual_hosted_style_request(false)
        .with_region(variable("VIETSTAR_S3_REGION")?.unwrap_or_else(|| "garage".to_owned()))
        .with_bucket_name(required("VIETSTAR_S3_BUCKET")?)
        .with_access_key_id(required("VIETSTAR_S3_ACCESS_KEY_ID")?)
        .with_secret_access_key(required("VIETSTAR_S3_SECRET_ACCESS_KEY")?)
        .build()
        .map_err(|error| invalid(format!("invalid S3 settings: {error}")))?;
    Ok(Arc::new(Catalog::new(
        pool,
        MediaStore::new(Arc::new(store)),
        CatalogConfig::default(),
    )))
}

#[cfg(test)]
mod tests {
    use super::endpoint;

    #[test]
    fn plain_http_is_limited_to_loopback() {
        assert!(endpoint("http://127.0.0.1:13900").unwrap().1);
        assert!(endpoint("http://localhost:3900").unwrap().1);
        assert!(!endpoint("https://s3.example.vn").unwrap().1);
        assert!(endpoint("http://garage:3900").is_err());
        assert!(endpoint("http://192.0.2.1").is_err());
        assert!(endpoint("ftp://127.0.0.1").is_err());
        assert!(endpoint("127.0.0.1:3900").is_err());
    }
}
