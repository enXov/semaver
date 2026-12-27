mod common;

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use common::{synthetic_manifest_bytes, SYNTHETIC_DEPOT_KEY};

use semaver_lib::downloader::MockDepotBackend;
use semaver_lib::manager::{DownloadManager, NoopEmitter, SnapshotEmitter};
use semaver_lib::progress::{ProgressAggregator, PROGRESS_EMIT_INTERVAL};
use semaver_lib::types::{
    DepotDownloadInput, DepotProgressSnapshot, DepotStatus, DownloadJobSnapshot, DownloadsSnapshot,
    JobStatus, StartDownloadInput,
};
use semaver_lib::validation::{
    parse_manifest_bytes, validate_depot_key_str, validate_start_download_input,
    DEFAULT_MAX_DOWNLOADS, MAX_MAX_DOWNLOADS, MIN_MAX_DOWNLOADS,
};
use steam_depot_downloader_mod::{
    DepotReport, DownloadReport, Error as DownloaderError, ProgressEvent,
};
use tokio::sync::Notify;

fn repo_root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("..")
}

fn read_repo_string(name: &str) -> String {
    let path = repo_root().join(name);
    fs::read_to_string(&path)
        .unwrap_or_else(|err| panic!("failed to read file {}: {err}", path.display()))
}

fn spacewar_input(output_dir: &str) -> StartDownloadInput {
    StartDownloadInput {
        app_id: 480,
        game_title: "Spacewar".to_owned(),
        header_image_url: Some(
            "https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/480/header.jpg"
                .to_owned(),
        ),
        output_dir: output_dir.to_owned(),
        max_downloads: Some(4),
        depots: vec![DepotDownloadInput {
            file_name: "depot_481.manifest".to_owned(),
            manifest_bytes: synthetic_manifest_bytes(481, 3_183_503_801_510_301_321),
            depot_key: SYNTHETIC_DEPOT_KEY.to_owned(),
        }],
    }
}

async fn wait_for_snapshot<F>(manager: &Arc<DownloadManager>, predicate: F) -> DownloadsSnapshot
where
    F: Fn(&DownloadsSnapshot) -> bool,
{
    for _ in 0..200 {
        let snapshot = manager.snapshot().await;
        if predicate(&snapshot) {
            return snapshot;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    manager.snapshot().await
}

struct RecordingEmitter {
    snapshots: Mutex<Vec<DownloadsSnapshot>>,
}

impl RecordingEmitter {
    fn new() -> Self {
        Self {
            snapshots: Mutex::new(Vec::new()),
        }
    }

    fn count(&self) -> usize {
        self.snapshots.lock().expect("snapshots lock").len()
    }
}

impl SnapshotEmitter for RecordingEmitter {
    fn emit_updated(&self, snapshot: DownloadsSnapshot) {
        self.snapshots.lock().expect("snapshots lock").push(snapshot);
    }
}

#[test]
fn parses_synthetic_manifest_and_rejects_invalid_bytes() {
    let bytes = synthetic_manifest_bytes(481, 3_183_503_801_510_301_321);
    let summary = parse_manifest_bytes("depot_481.manifest", &bytes)
        .expect("synthetic manifest should parse cleanly");

    assert_eq!(summary.depot_id, 481);
    assert_eq!(summary.manifest_gid, "3183503801510301321");
    assert!(!summary.filenames_encrypted);
    assert!(summary.files_count > 0);
    assert!(summary.total_size_uncompressed > 0);

    assert!(parse_manifest_bytes("empty.manifest", b"").is_err());
    assert!(parse_manifest_bytes("corrupt.manifest", b"invalid-manifest-payload").is_err());
}

#[test]
fn validates_hex_key_with_newline_and_uppercase_vs_invalid_keys() {
    let expected_lower = SYNTHETIC_DEPOT_KEY;
    assert_eq!(expected_lower.len(), 64);

    let padded_upper = format!("  {}\r\n\t", expected_lower.to_ascii_uppercase());
    let valid_res = validate_depot_key_str(&padded_upper);
    assert!(valid_res.valid);
    assert_eq!(valid_res.normalized.as_deref(), Some(expected_lower));
    assert!(valid_res.error.is_none());

    for bad_key in [
        "",
        "abcd",
        &"a".repeat(63),
        &"a".repeat(65),
        &format!("{}g", "0".repeat(63)),
    ] {
        let res = validate_depot_key_str(bad_key);
        assert!(!res.valid, "expected key '{bad_key}' to be rejected");
        assert!(res.normalized.is_none());
        assert!(res.error.is_some());
    }
}

#[test]
fn validates_start_download_input_and_clamps_max_downloads() {
    let manifest_bytes = synthetic_manifest_bytes(481, 3_183_503_801_510_301_321);
    let key = SYNTHETIC_DEPOT_KEY.to_owned();

    // Duplicate depot_id rejection
    let dup_input = StartDownloadInput {
        app_id: 480,
        game_title: "Spacewar".to_owned(),
        header_image_url: None,
        output_dir: "/tmp/spacewar".to_owned(),
        max_downloads: Some(8),
        depots: vec![
            DepotDownloadInput {
                file_name: "first.manifest".to_owned(),
                manifest_bytes: manifest_bytes.clone(),
                depot_key: key.clone(),
            },
            DepotDownloadInput {
                file_name: "second.manifest".to_owned(),
                manifest_bytes: manifest_bytes.clone(),
                depot_key: key.clone(),
            },
        ],
    };
    let dup_err = validate_start_download_input(&dup_input).unwrap_err();
    assert!(dup_err.contains("481"));

    // Invalid key rejection
    let mut bad_key_input = spacewar_input("/tmp/spacewar");
    bad_key_input.depots[0].depot_key = "not-a-valid-key".to_owned();
    assert!(validate_start_download_input(&bad_key_input).is_err());

    // Empty outputDir rejection
    let mut empty_dir_input = spacewar_input("   ");
    empty_dir_input.app_id = 480;
    assert!(validate_start_download_input(&empty_dir_input).is_err());

    // Zero app_id and empty depots rejection
    let mut zero_app_input = spacewar_input("/tmp/spacewar");
    zero_app_input.app_id = 0;
    assert!(validate_start_download_input(&zero_app_input).is_err());

    let mut no_depots_input = spacewar_input("/tmp/spacewar");
    no_depots_input.depots.clear();
    assert!(validate_start_download_input(&no_depots_input).is_err());

    // Clamping maxDownloads to 1..=32 (and default 8)
    let mut clamp_low = spacewar_input("/tmp/spacewar");
    clamp_low.max_downloads = Some(0);
    assert_eq!(
        validate_start_download_input(&clamp_low)
            .expect("low clamp")
            .max_downloads,
        MIN_MAX_DOWNLOADS
    );

    let mut clamp_high = spacewar_input("/tmp/spacewar");
    clamp_high.max_downloads = Some(128);
    assert_eq!(
        validate_start_download_input(&clamp_high)
            .expect("high clamp")
            .max_downloads,
        MAX_MAX_DOWNLOADS
    );

    let mut default_dl = spacewar_input("/tmp/spacewar");
    default_dl.max_downloads = None;
    assert_eq!(
        validate_start_download_input(&default_dl)
            .expect("default max_downloads")
            .max_downloads,
        DEFAULT_MAX_DOWNLOADS
    );
}

#[test]
fn progress_aggregator_throttles_150_to_250ms_tracks_verify_and_guards_zero_bytes() {
    assert!(
        PROGRESS_EMIT_INTERVAL >= Duration::from_millis(150)
            && PROGRESS_EMIT_INTERVAL <= Duration::from_millis(250),
        "PROGRESS_EMIT_INTERVAL ({PROGRESS_EMIT_INTERVAL:?}) must be within 150-250ms"
    );

    let mut agg = ProgressAggregator::new();
    let mut job = DownloadJobSnapshot {
        job_id: "job-agg".to_owned(),
        app_id: 480,
        game_title: "Spacewar".to_owned(),
        header_image_url: None,
        output_dir: "/tmp/spacewar".to_owned(),
        status: JobStatus::Queued,
        bytes_total: 1000,
        bytes_completed: 0,
        downloaded_bytes: 0,
        percent: 0.0,
        speed_bytes_per_sec: 0.0,
        depots: vec![DepotProgressSnapshot {
            depot_id: 481,
            manifest_gid: "3183503801510301321".to_owned(),
            file_name: "spacewar.manifest".to_owned(),
            status: DepotStatus::Queued,
            files_total: 2,
            bytes_total: 1000,
            bytes_completed: 0,
            downloaded_bytes: 0,
            error: None,
        }],
        error: None,
        created_at_ms: 1_700_000_000_000,
    };

    let t0 = Instant::now();
    // Coarse event flushes immediately
    assert!(agg.apply_event(
        &mut job,
        ProgressEvent::DepotStarted {
            depot_id: 481,
            manifest_gid: 3183503801510301321,
            files_total: 2,
            bytes_total: 1000,
        },
        t0,
    ));

    // FileVerifying updates status, throttled inside window
    assert!(!agg.apply_event(
        &mut job,
        ProgressEvent::FileVerifying {
            depot_id: 481,
            path: PathBuf::from("a.bin"),
        },
        t0 + Duration::from_millis(50),
    ));
    assert_eq!(job.status, JobStatus::Verifying);

    // ChunkCompleted at +100ms is throttled (<150ms)
    assert!(!agg.apply_event(
        &mut job,
        ProgressEvent::ChunkCompleted {
            depot_id: 481,
            path: PathBuf::from("a.bin"),
            file_bytes_completed: 400,
            file_size: 500,
            downloaded_increment: 200,
            uncompressed_increment: 400,
            total_downloaded: 200,
            total_uncompressed: 400,
        },
        t0 + Duration::from_millis(100),
    ));
    assert_eq!(job.bytes_completed, 400);

    // FileCompleted at +250ms (>= interval) emits and reflects verified/reused bytes
    assert!(agg.apply_event(
        &mut job,
        ProgressEvent::FileCompleted {
            depot_id: 481,
            path: PathBuf::from("a.bin"),
            depot_bytes_completed: 500,
            depot_bytes_total: 1000,
        },
        t0 + Duration::from_millis(250),
    ));
    assert_eq!(job.bytes_completed, 500);
    assert!((job.percent - 50.0).abs() < 0.01);

    // ChunkCompleted at +500ms emits and computes positive speed
    assert!(agg.apply_event(
        &mut job,
        ProgressEvent::ChunkCompleted {
            depot_id: 481,
            path: PathBuf::from("b.bin"),
            file_bytes_completed: 500,
            file_size: 500,
            downloaded_increment: 250,
            uncompressed_increment: 500,
            total_downloaded: 450,
            total_uncompressed: 1000,
        },
        t0 + Duration::from_millis(500),
    ));
    assert_eq!(job.bytes_completed, 1000);
    assert!(job.speed_bytes_per_sec > 0.0);

    // Zero-byte guard: 0.0% while running, 100.0% on Finished
    let mut zero_agg = ProgressAggregator::new();
    let mut zero_job = DownloadJobSnapshot {
        bytes_total: 0,
        depots: vec![DepotProgressSnapshot {
            bytes_total: 0,
            ..job.depots[0].clone()
        }],
        ..job.clone()
    };
    zero_job.bytes_completed = 0;
    zero_job.percent = 0.0;
    zero_job.status = JobStatus::Queued;

    assert!(zero_agg.apply_event(
        &mut zero_job,
        ProgressEvent::DepotStarted {
            depot_id: 481,
            manifest_gid: 3183503801510301321,
            files_total: 0,
            bytes_total: 0,
        },
        t0,
    ));
    assert_eq!(zero_job.percent, 0.0);

    assert!(zero_agg.apply_event(
        &mut zero_job,
        ProgressEvent::Finished {
            report: DownloadReport {
                app_id: 480,
                depots: vec![DepotReport {
                    depot_id: Some(481),
                    manifest_gid: Some(3183503801510301321),
                    files: 0,
                    bytes_total: 0,
                    downloaded_bytes: 0,
                    error: None,
                }],
                downloaded_bytes: 0,
                uncompressed_bytes: 0,
                duration: Duration::from_millis(1),
            },
        },
        t0 + Duration::from_millis(10),
    ));
    assert_eq!(zero_job.status, JobStatus::Completed);
    assert_eq!(zero_job.percent, 100.0);
    assert_eq!(zero_job.speed_bytes_per_sec, 0.0);
}

#[tokio::test]
async fn download_manager_sequential_queue_cancel_retry_verify_partial_failure_and_dismiss() {
    let backend = Arc::new(MockDepotBackend::new());
    let emitter = Arc::new(RecordingEmitter::new());

    // Script 1 (Job 1): waits for cancel while active
    let active_started = Arc::new(Notify::new());
    let active_started_clone = Arc::clone(&active_started);
    backend.push_script(move |_req, tx, cancel| async move {
        let _ = tx
            .send(ProgressEvent::DepotStarted {
                depot_id: 481,
                manifest_gid: 3183503801510301321,
                files_total: 2,
                bytes_total: 1000,
            })
            .await;
        active_started_clone.notify_one();
        cancel.cancelled().await;
        Err(DownloaderError::Cancelled)
    });

    // Script 2 (Job 2): finishes with partial depot failure (Wait: Job 2 runs right after Job 1 is cancelled)
    let job2_gate = Arc::new(Notify::new());
    let job2_gate_clone = Arc::clone(&job2_gate);
    backend.push_script(move |_req, tx, _cancel| async move {
        job2_gate_clone.notified().await;
        let report = DownloadReport {
            app_id: 480,
            depots: vec![
                DepotReport {
                    depot_id: Some(481),
                    manifest_gid: Some(3183503801510301321),
                    files: 2,
                    bytes_total: 1000,
                    downloaded_bytes: 200,
                    error: Some("CDN chunk checksum mismatch".to_owned()),
                },
                DepotReport {
                    depot_id: Some(482),
                    manifest_gid: Some(9124639090373514581),
                    files: 1,
                    bytes_total: 500,
                    downloaded_bytes: 100,
                    error: None,
                },
            ],
            downloaded_bytes: 300,
            uncompressed_bytes: 500,
            duration: Duration::from_millis(10),
        };
        let _ = tx
            .send(ProgressEvent::Finished {
                report: report.clone(),
            })
            .await;
        Ok(report)
    });

    // Script 3 (Retry of cancelled Job 1): completes cleanly
    backend.push_script(|_req, tx, _cancel| async move {
        let report = DownloadReport {
            app_id: 480,
            depots: vec![DepotReport {
                depot_id: Some(481),
                manifest_gid: Some(3183503801510301321),
                files: 2,
                bytes_total: 1000,
                downloaded_bytes: 400,
                error: None,
            }],
            downloaded_bytes: 400,
            uncompressed_bytes: 1000,
            duration: Duration::from_millis(10),
        };
        let _ = tx
            .send(ProgressEvent::Finished {
                report: report.clone(),
            })
            .await;
        Ok(report)
    });

    // Script 4 (Verify Files on completed Job 1): verifies and completes
    backend.push_script(|_req, tx, _cancel| async move {
        let _ = tx
            .send(ProgressEvent::FileVerifying {
                depot_id: 481,
                path: PathBuf::from("game.exe"),
            })
            .await;
        let _ = tx
            .send(ProgressEvent::FileCompleted {
                depot_id: 481,
                path: PathBuf::from("game.exe"),
                depot_bytes_completed: 1000,
                depot_bytes_total: 1000,
            })
            .await;
        let report = DownloadReport {
            app_id: 480,
            depots: vec![DepotReport {
                depot_id: Some(481),
                manifest_gid: Some(3183503801510301321),
                files: 2,
                bytes_total: 1000,
                downloaded_bytes: 0,
                error: None,
            }],
            downloaded_bytes: 0,
            uncompressed_bytes: 1000,
            duration: Duration::from_millis(5),
        };
        let _ = tx
            .send(ProgressEvent::Finished {
                report: report.clone(),
            })
            .await;
        Ok(report)
    });

    let manager = DownloadManager::new(backend.clone(), emitter.clone());

    let job1 = manager
        .enqueue_download(spacewar_input("/tmp/acceptance-1"))
        .await
        .expect("enqueue job1");
    let job2 = manager
        .enqueue_download(spacewar_input("/tmp/acceptance-2"))
        .await
        .expect("enqueue job2");

    active_started.notified().await;

    // Sequential queue invariant: job1 active, job2 still queued, only 1 backend run started.
    let mid = manager.snapshot().await;
    assert_eq!(mid.active_job_id.as_deref(), Some(job1.job_id.as_str()));
    assert_eq!(mid.jobs[1].status, JobStatus::Queued);
    assert_eq!(backend.started_count(), 1);

    // Output dir lookup resolves into game-named subfolder and rejects unknown job_id.
    assert_eq!(
        manager.get_output_dir(&job1.job_id).await.unwrap(),
        PathBuf::from("/tmp/acceptance-1")
            .join("Spacewar")
            .to_string_lossy()
    );
    assert!(manager.get_output_dir("unknown-job-id").await.is_err());

    // Cancel active job1 -> job1 becomes Cancelled, job2 starts (paused on gate).
    manager
        .cancel_download(&job1.job_id)
        .await
        .expect("cancel active job1");

    let after_cancel = wait_for_snapshot(&manager, |s| {
        s.jobs[0].status == JobStatus::Cancelled
            && s.active_job_id.as_deref() == Some(job2.job_id.as_str())
    })
    .await;
    assert_eq!(after_cancel.jobs[0].status, JobStatus::Cancelled);

    // Dismissing an active job must be rejected.
    assert!(manager.dismiss_download(&job2.job_id).await.is_err());

    // Let job2 finish with partial depot failure.
    job2_gate.notify_one();
    let after_job2 = wait_for_snapshot(&manager, |s| {
        s.active_job_id.is_none() && s.jobs[1].status == JobStatus::Failed
    })
    .await;
    assert_eq!(after_job2.jobs[1].status, JobStatus::Failed);
    assert!(after_job2.jobs[1]
        .error
        .as_deref()
        .unwrap_or_default()
        .contains("CDN chunk checksum mismatch"));
    assert_eq!(after_job2.jobs[1].depots[0].status, DepotStatus::Failed);

    // Retry cancelled job1 -> completes.
    manager
        .retry_download(&job1.job_id)
        .await
        .expect("retry cancelled job1");
    let after_retry = wait_for_snapshot(&manager, |s| {
        s.active_job_id.is_none() && s.jobs[0].status == JobStatus::Completed
    })
    .await;
    assert_eq!(after_retry.jobs[0].status, JobStatus::Completed);
    assert_eq!(after_retry.jobs[0].percent, 100.0);

    // Verify files on completed job1 -> re-queues and completes cleanly.
    manager
        .retry_download(&job1.job_id)
        .await
        .expect("verify files on completed job1");
    let after_verify = wait_for_snapshot(&manager, |s| {
        s.active_job_id.is_none()
            && s.jobs[0].status == JobStatus::Completed
            && s.jobs[0].downloaded_bytes == 0
    })
    .await;
    assert_eq!(after_verify.jobs[0].status, JobStatus::Completed);
    assert_eq!(after_verify.jobs[0].percent, 100.0);

    // Dismiss both terminal jobs.
    manager
        .dismiss_download(&job1.job_id)
        .await
        .expect("dismiss job1");
    manager
        .dismiss_download(&job2.job_id)
        .await
        .expect("dismiss job2");
    let empty = manager.snapshot().await;
    assert!(empty.jobs.is_empty());
    assert!(emitter.count() > 0);

    // Also sanity-check NoopEmitter compiles & works cleanly.
    let _noop_mgr = DownloadManager::new(backend, Arc::new(NoopEmitter));
}

#[test]
fn verifies_cargo_toml_capabilities_and_absent_github_workflows() {
    let cargo_toml = read_repo_string("src-tauri/Cargo.toml");
    assert!(
        cargo_toml.contains("steam-depot-downloader-mod = \"0.3\""),
        "Cargo.toml must depend on crates.io steam-depot-downloader-mod = \"0.3\""
    );
    assert!(
        !cargo_toml.contains("path ="),
        "Cargo.toml must not contain a local path dependency"
    );

    let cap_raw = read_repo_string("src-tauri/capabilities/default.json");
    let cap_json: serde_json::Value =
        serde_json::from_str(&cap_raw).expect("capabilities/default.json must be valid JSON");

    let urls = cap_json["remote"]["urls"]
        .as_array()
        .expect("remote.urls must be an array");
    assert!(
        urls.iter()
            .any(|v| v.as_str() == Some("https://store.steampowered.com/*")),
        "capabilities must grant remote URL https://store.steampowered.com/*"
    );

    let permissions = cap_json["permissions"]
        .as_array()
        .expect("permissions must be an array");
    let expected_allow_cmds = [
        "allow-get-platform-info",
        "allow-pick-download-dir",
        "allow-pick-manifest-files",
        "allow-parse-manifest",
        "allow-validate-depot-key",
        "allow-start-download",
        "allow-cancel-download",
        "allow-retry-download",
        "allow-dismiss-download",
        "allow-get-downloads-snapshot",
        "allow-open-download-dir",
    ];
    for perm in expected_allow_cmds {
        assert!(
            permissions.iter().any(|v| v.as_str() == Some(perm)),
            "capabilities/default.json missing permission '{perm}'"
        );
    }

    assert!(
        !repo_root().join(".github/workflows").exists(),
        ".github/workflows/ must not exist"
    );
}
