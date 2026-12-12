use std::{env, path::PathBuf};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let proto_root = "../../contracts/proto";
    let protos = [
        "vietstar/system/v1/system.proto",
        "vietstar/identity/v1/identity.proto",
        "vietstar/identity/v1/auth.proto",
        "vietstar/identity/v1/sessions.proto",
        "vietstar/identity/v1/users.proto",
        "vietstar/identity/v1/roles.proto",
        "vietstar/identity/v1/permissions.proto",
        "vietstar/identity/v1/audit.proto",
        "vietstar/catalog/v1/catalog.proto",
        "vietstar/catalog/v1/public.proto",
        "vietstar/catalog/v1/products.proto",
        "vietstar/catalog/v1/site.proto",
    ]
    .map(|proto| std::path::PathBuf::from(proto_root).join(proto));
    println!("cargo:rerun-if-changed={proto_root}");
    let descriptor = PathBuf::from(env::var_os("OUT_DIR").expect("Cargo provides OUT_DIR"))
        .join("vietstar_descriptor.bin");
    tonic_prost_build::configure()
        .file_descriptor_set_path(descriptor)
        .compile_protos(&protos, &[std::path::PathBuf::from(proto_root)])?;
    Ok(())
}
