use std::path::PathBuf;
use std::sync::Arc;

use tauri::{AppHandle, Manager, State};

use crate::manager::DownloadManager;
use crate::types::{
    DownloadJobSnapshot, DownloadsSnapshot, KeyValidationResult, ParsedManifestSummary,
    PickedManifestItem, PlatformInfo, StartDownloadInput,
};
use crate::validation::{
    parse_manifest_bytes, read_and_parse_manifest_path, validate_depot_key_str,
};

pub struct AppState {
    pub manager: Arc<DownloadManager>,
}

fn current_platform_name() -> &'static str {
    if cfg!(target_os = "linux") {
        "linux"
    } else if cfg!(target_os = "windows") {
        "windows"
    } else if cfg!(target_os = "macos") {
        "macos"
    } else if cfg!(target_os = "android") {
        "android"
    } else {
        "other"
    }
}

fn resolve_default_download_dir(app: &AppHandle) -> Result<PathBuf, String> {
    if let Ok(download_dir) = app.path().download_dir() {
        return Ok(download_dir.join("Semaver"));
    }
    if let Ok(local_data) = app.path().app_local_data_dir() {
        return Ok(local_data.join("downloads"));
    }
    Err("Could not determine a default download directory for this platform.".to_owned())
}

#[tauri::command]
pub fn get_platform_info(app: AppHandle) -> Result<PlatformInfo, String> {
    let default_dir = resolve_default_download_dir(&app)?;
    let is_desktop = cfg!(desktop);

    Ok(PlatformInfo {
        platform: current_platform_name().to_owned(),
        default_download_dir: default_dir.to_string_lossy().into_owned(),
        can_pick_dir: is_desktop,
        can_pick_files: is_desktop,
        can_open_dir: is_desktop,
    })
}

#[tauri::command]
pub async fn pick_manifest_files(app: AppHandle) -> Result<Vec<PickedManifestItem>, String> {
    #[cfg(desktop)]
    {
        use tauri_plugin_dialog::DialogExt;

        let (tx, rx) = tokio::sync::oneshot::channel();
        app.dialog()
            .file()
            .set_title("Select Steam .manifest Files")
            .add_filter("Steam Manifest (*.manifest)", &["manifest"])
            .add_filter("All Files", &["*"])
            .pick_files(move |picked| {
                let paths: Vec<PathBuf> = picked
                    .unwrap_or_default()
                    .into_iter()
                    .filter_map(|fp| fp.into_path().ok())
                    .collect();
                let _ = tx.send(paths);
            });

        let paths = rx
            .await
            .map_err(|_| "File picker dialog was interrupted.".to_owned())?;

        if paths.is_empty() {
            return Ok(Vec::new());
        }

        tokio::task::spawn_blocking(move || {
            paths
                .iter()
                .map(|path| read_and_parse_manifest_path(path))
                .collect()
        })
        .await
        .map_err(|err| format!("Failed to read selected manifest files: {err}"))
    }

    #[cfg(not(desktop))]
    {
        let _ = app;
        Ok(Vec::new())
    }
}

#[tauri::command]
pub async fn pick_download_dir(
    app: AppHandle,
    initial_dir: Option<String>,
) -> Result<Option<String>, String> {
    #[cfg(desktop)]
    {
        use tauri_plugin_dialog::DialogExt;

        let mut builder = app.dialog().file();

        if let Some(raw) = initial_dir.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            let candidate = PathBuf::from(raw);
            if candidate.exists() {
                builder = builder.set_directory(&candidate);
            } else if let Some(parent) = candidate.parent() {
                if parent.exists() {
                    builder = builder.set_directory(parent);
                }
            }
        }

        let (tx, rx) = tokio::sync::oneshot::channel();
        builder.pick_folder(move |picked| {
            let resolved = picked.and_then(|file_path| {
                file_path
                    .into_path()
                    .ok()
                    .map(|p| p.to_string_lossy().into_owned())
            });
            let _ = tx.send(resolved);
        });

        rx.await
            .map_err(|_| "Folder picker dialog was interrupted.".to_owned())
    }

    #[cfg(not(desktop))]
    {
        let _ = (app, initial_dir);
        Ok(None)
    }
}

#[tauri::command]
pub fn parse_manifest(file_name: String, bytes: Vec<u8>) -> Result<ParsedManifestSummary, String> {
    parse_manifest_bytes(&file_name, &bytes)
}

#[tauri::command]
pub fn validate_depot_key(key: String) -> KeyValidationResult {
    validate_depot_key_str(&key)
}

#[tauri::command]
pub async fn start_download(
    state: State<'_, AppState>,
    input: StartDownloadInput,
) -> Result<DownloadJobSnapshot, String> {
    state.manager.enqueue_download(input).await
}

#[tauri::command]
pub async fn cancel_download(
    state: State<'_, AppState>,
    job_id: String,
) -> Result<(), String> {
    state.manager.cancel_download(&job_id).await
}

#[tauri::command]
pub async fn retry_download(
    state: State<'_, AppState>,
    job_id: String,
) -> Result<DownloadJobSnapshot, String> {
    state.manager.retry_download(&job_id).await
}

#[tauri::command]
pub async fn dismiss_download(
    state: State<'_, AppState>,
    job_id: String,
) -> Result<(), String> {
    state.manager.dismiss_download(&job_id).await
}

#[tauri::command]
pub async fn get_downloads_snapshot(state: State<'_, AppState>) -> Result<DownloadsSnapshot, String> {
    Ok(state.manager.snapshot().await)
}

#[tauri::command]
pub async fn open_download_dir(
    app: AppHandle,
    state: State<'_, AppState>,
    job_id: String,
) -> Result<(), String> {
    let output_dir = state.manager.get_output_dir(&job_id).await?;

    #[cfg(desktop)]
    {
        use tauri_plugin_opener::OpenerExt;

        std::fs::create_dir_all(&output_dir)
            .map_err(|err| format!("Failed to prepare download directory '{output_dir}': {err}"))?;
        app.opener()
            .open_path(&output_dir, None::<&str>)
            .map_err(|err| format!("Failed to open download directory '{output_dir}': {err}"))?;
        Ok(())
    }

    #[cfg(not(desktop))]
    {
        let _ = (app, output_dir);
        Err("Opening folder is only supported on desktop platforms.".to_owned())
    }
}
