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

    // Deepgram key embedded at compile time for packaged builds. Local
    // development keeps using the process environment or zoe-engine/.env.
    // Release builds fail loudly if the secret was not passed by CI so an
    // installer can never ship without live transcription.
    println!("cargo:rerun-if-env-changed=DEEPGRAM_API_KEY");
    let deepgram_key = env::var("DEEPGRAM_API_KEY").unwrap_or_default();
    let deepgram_key = deepgram_key.trim();
    let mask: [u8; 32] = [
        0x5a, 0xc3, 0x19, 0x7e, 0xa4, 0x2f, 0xe1, 0x68,
        0x93, 0x0d, 0xb7, 0x4c, 0xf0, 0x35, 0x86, 0xd2,
        0x27, 0x9b, 0x60, 0xe8, 0x14, 0x7d, 0xcb, 0x42,
        0xa9, 0x50, 0x3d, 0xf5, 0x6e, 0x82, 0x1c, 0xb0,
    ];
    let masked: Vec<u8> = if profile == "release" {
        if deepgram_key.is_empty() {
            panic!("DEEPGRAM_API_KEY must be set to a non-empty value for release builds");
        }
        deepgram_key
            .as_bytes()
            .iter()
            .enumerate()
            .map(|(i, byte)| byte ^ mask[i % mask.len()] ^ (i as u8).wrapping_mul(37))
            .collect()
    } else {
        Vec::new()
    };
    fs::write(
        out_dir.join("deepgram_key.rs"),
        format!(
            "pub const DEEPGRAM_API_KEY_MASK: [u8; 32] = {mask:?};\npub const DEEPGRAM_API_KEY_MASKED: &[u8] = &{masked:?};\n"
        ),
    )
    .expect("write generated Deepgram key");

    tauri_build::build()
}
