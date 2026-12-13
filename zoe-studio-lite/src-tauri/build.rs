use std::env;
use std::fs;
use std::path::PathBuf;

fn main() {
    // `option_env!` alone does not force a rebuild when the secret changes, so
    // a cached artifact could silently keep an old (or the public development)
    // key. Emit the generated constant from the build script instead and fail
    // release builds that were not given a real secret.
    println!("cargo:rerun-if-env-changed=LICENSE_SIGNING_SECRET");

    let secret = env::var("LICENSE_SIGNING_SECRET").unwrap_or_default();
    let profile = env::var("PROFILE").unwrap_or_default();

    let value = if secret.trim().is_empty() {
        if profile == "release" {
            panic!(
                "LICENSE_SIGNING_SECRET must be set to a non-empty value for release builds"
            );
        }
        // Debug builds and tests only; this value must never reach an installer.
        "lr_dev_only_do_not_ship"
    } else {
        secret.as_str()
    };

    let out_dir = PathBuf::from(env::var("OUT_DIR").expect("OUT_DIR is set by cargo"));
    fs::write(
        out_dir.join("signing_secret.rs"),
        format!("pub const LICENSE_SIGNING_SECRET: &str = {value:?};\n"),
    )
    .expect("write generated signing secret");

    tauri_build::build()
}
