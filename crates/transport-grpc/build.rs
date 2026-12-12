use std::{env, path::PathBuf};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let proto_root = "../../contracts/proto";
    let system_proto = "../../contracts/proto/vietstar/system/v1/system.proto";
    println!("cargo:rerun-if-changed={proto_root}");
    let descriptor = PathBuf::from(env::var_os("OUT_DIR").expect("Cargo provides OUT_DIR"))
        .join("vietstar_descriptor.bin");
    tonic_prost_build::configure()
        .file_descriptor_set_path(descriptor)
        .compile_protos(&[system_proto], &[proto_root])?;
    Ok(())
}
