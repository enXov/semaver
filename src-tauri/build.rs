use std::env;
use std::fs;
use std::path::PathBuf;

fn main() {
    let manifest_dir = PathBuf::from(
        env::var("CARGO_MANIFEST_DIR").expect("CARGO_MANIFEST_DIR must be set"),
    );
    let out_dir = PathBuf::from(env::var("OUT_DIR").expect("OUT_DIR must be set"));

    let inject_src = manifest_dir.join("../frontend/dist/semaver-inject.js");
    let inject_dst = out_dir.join("semaver-inject.js");

    println!("cargo:rerun-if-changed=../frontend/dist/semaver-inject.js");

    if inject_src.exists() {
        fs::copy(&inject_src, &inject_dst)
            .expect("failed to copy ../frontend/dist/semaver-inject.js to OUT_DIR");
    } else {
        fs::write(
            &inject_dst,
            "/* semaver-inject.js stub (run `npm run build` to bundle frontend) */\n",
        )
        .expect("failed to write semaver-inject.js stub to OUT_DIR");
    }

    tauri_build::try_build(
        tauri_build::Attributes::new().app_manifest(
            tauri_build::AppManifest::new().commands(&[
                "get_platform_info",
                "pick_download_dir",
                "pick_manifest_files",
                "parse_manifest",
                "validate_depot_key",
                "start_download",
                "cancel_download",
                "retry_download",
                "dismiss_download",
                "get_downloads_snapshot",
                "open_download_dir",
            ]),
        ),
    )
    .expect("failed to run tauri-build");
}
