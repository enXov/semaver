pub mod commands;
pub mod downloader;
pub mod manager;
pub mod progress;
pub mod types;
pub mod validation;

use std::sync::Arc;

use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};

use crate::commands::AppState;
use crate::downloader::RealDepotBackend;
use crate::manager::{DownloadManager, TauriSnapshotEmitter};

const INJECT_SCRIPT: &str = include_str!(concat!(env!("OUT_DIR"), "/semaver-inject.js"));
const STEAM_STORE_URL: &str = "https://store.steampowered.com";
pub const DRAG_STATE_EVENT: &str = "semaver://drag-state";
pub const FILES_DROPPED_EVENT: &str = "semaver://files-dropped";

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();

    #[cfg(desktop)]
    let builder = builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init());

    builder
        .setup(|app| {
            let backend = Arc::new(
                RealDepotBackend::new()
                    .map_err(|err| Box::new(err) as Box<dyn std::error::Error>)?,
            );
            let emitter = Arc::new(TauriSnapshotEmitter::new(app.handle().clone()));
            let manager = DownloadManager::new(backend, emitter);
            app.manage(AppState { manager });

            let store_url: url::Url = STEAM_STORE_URL.parse()?;
            let window_builder =
                WebviewWindowBuilder::new(app, "main", WebviewUrl::External(store_url))
                    .title("Semaver")
                    .initialization_script(INJECT_SCRIPT);

            #[cfg(desktop)]
            let window_builder = window_builder
                .inner_size(1280.0, 840.0)
                .min_inner_size(360.0, 600.0);

            let window = window_builder.build()?;

            #[cfg(desktop)]
            {
                use std::sync::atomic::{AtomicBool, Ordering};
                use tauri::{DragDropEvent, Emitter, WindowEvent};

                let app_handle = app.handle().clone();
                let is_dragging = Arc::new(AtomicBool::new(false));
                window.on_window_event(move |event| {
                    if let WindowEvent::DragDrop(drag_event) = event {
                        match drag_event {
                            DragDropEvent::Enter { .. } | DragDropEvent::Over { .. } => {
                                if !is_dragging.swap(true, Ordering::Relaxed) {
                                    let _ = app_handle.emit(
                                        DRAG_STATE_EVENT,
                                        types::DragStatePayload { dragging: true },
                                    );
                                }
                            }
                            DragDropEvent::Leave => {
                                if is_dragging.swap(false, Ordering::Relaxed) {
                                    let _ = app_handle.emit(
                                        DRAG_STATE_EVENT,
                                        types::DragStatePayload { dragging: false },
                                    );
                                }
                            }
                            DragDropEvent::Drop { paths, .. } => {
                                if is_dragging.swap(false, Ordering::Relaxed) {
                                    let _ = app_handle.emit(
                                        DRAG_STATE_EVENT,
                                        types::DragStatePayload { dragging: false },
                                    );
                                }
                                if !paths.is_empty() {
                                    let dropped_paths = paths.clone();
                                    let emit_handle = app_handle.clone();
                                    tauri::async_runtime::spawn(async move {
                                        if let Ok(items) = tokio::task::spawn_blocking(move || {
                                            dropped_paths
                                                .iter()
                                                .map(|p| validation::read_and_parse_manifest_path(p))
                                                .collect::<Vec<_>>()
                                        })
                                        .await
                                        {
                                            let _ = emit_handle.emit(FILES_DROPPED_EVENT, items);
                                        }
                                    });
                                }
                            }
                            _ => {}
                        }
                    }
                });
            }

            #[cfg(not(desktop))]
            let _ = window;

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_platform_info,
            commands::pick_download_dir,
            commands::pick_manifest_files,
            commands::parse_manifest,
            commands::validate_depot_key,
            commands::start_download,
            commands::cancel_download,
            commands::retry_download,
            commands::dismiss_download,
            commands::get_downloads_snapshot,
            commands::open_download_dir,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Semaver Tauri application");
}
