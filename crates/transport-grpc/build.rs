fn main() -> Result<(), Box<dyn std::error::Error>> {
    let proto_root = "../../contracts/proto";
    let system_proto = "../../contracts/proto/vietstar/system/v1/system.proto";
    println!("cargo:rerun-if-changed={proto_root}");
    tonic_prost_build::configure().compile_protos(&[system_proto], &[proto_root])?;
    Ok(())
}
