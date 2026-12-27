mod common;

use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use common::{synthetic_manifest_bytes, SYNTHETIC_DEPOT_KEY};

use semaver_lib::downloader::{DepotBackend, MockDepotBackend, RealDepotBackend};
use semaver_lib::manager::{DownloadManager, NoopEmitter, SnapshotEmitter};
use semaver_lib::progress::{ProgressAggregator, PROGRESS_EMIT_INTERVAL};
use semaver_lib::types::{
    DepotDownloadInput, DepotProgressSnapshot, DepotStatus, DownloadJobSnapshot, DownloadsSnapshot,
    JobStatus, StartDownloadInput,
};
use semaver_lib::validation::{parse_manifest_bytes, validate_depot_key_str, validate_start_download_input};
use steam_depot_downloader_mod::{
    DepotReport, DownloadReport, DownloadRequest, ManifestSource, ProgressEvent,
};
use tokio::sync::Notify;

fn spacewar_input(output_dir: &str) -> StartDownloadInput {
    StartDownloadInput {
        app_id: 480,
        game_title: "Spacewar".to_owned(),
        header_image_url: None,
        output_dir: output_dir.to_owned(),
        max_downloads: Some(4),
        depots: vec![DepotDownloadInput {
            file_name: "depot_481.manifest".to_owned(),
            manifest_bytes: synthetic_manifest_bytes(481, 3_183_503_801_510_301_321),
            depot_key: SYNTHETIC_DEPOT_KEY.to_owned(),
        }],
    }
}

struct CountingEmitter {
    snapshots: Mutex<Vec<DownloadsSnapshot>>,
}

impl CountingEmitter {
    fn new() -> Self {
        Self {
            snapshots: Mutex::new(Vec::new()),
        }
    }

    fn count(&self) -> usize {
        self.snapshots.lock().expect("lock").len()
    }
}

impl SnapshotEmitter for CountingEmitter {
    fn emit_updated(&self, snapshot: DownloadsSnapshot) {
        self.snapshots.lock().expect("lock").push(snapshot);
    }
}

async fn wait_for<F>(manager: &Arc<DownloadManager>, pred: F) -> DownloadsSnapshot
where
    F: Fn(&DownloadsSnapshot) -> bool,
{
    for _ in 0..200 {
        let snap = manager.snapshot().await;
        if pred(&snap) {
            return snap;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    manager.snapshot().await
}

#[test]
fn rejects_truncated_manifest_slices_and_preserves_u64_max_manifest_gid() {
    let valid_bytes = synthetic_manifest_bytes(481, 3_183_503_801_510_301_321);
    assert!(valid_bytes.len() > 32);

    // Every truncated prefix from 0..len/2 must error cleanly without panicking.
    for prefix_len in [0, 1, 4, 8, 16, valid_bytes.len() / 2, valid_bytes.len() - 1] {
        let err = parse_manifest_bytes("truncated.manifest", &valid_bytes[..prefix_len])
            .expect_err("truncated manifest must fail");
        assert!(!err.is_empty());
    }

    // u64::MAX manifest_gid (> Number.MAX_SAFE_INTEGER) must remain exact decimal string.
    let mut agg = ProgressAggregator::new();
    let mut job = DownloadJobSnapshot {
        job_id: "job-gid".to_owned(),
        app_id: 480,
        game_title: "Spacewar".to_owned(),
        header_image_url: None,
        output_dir: "/tmp/gid".to_owned(),
        status: JobStatus::Queued,
        bytes_total: 0,
        bytes_completed: 0,
        downloaded_bytes: 0,
        percent: 0.0,
        speed_bytes_per_sec: 0.0,
        depots: vec![DepotProgressSnapshot {
            depot_id: 481,
            manifest_gid: "0".to_owned(),
            file_name: "spacewar.manifest".to_owned(),
            status: DepotStatus::Queued,
            files_total: 0,
            bytes_total: 0,
            bytes_completed: 0,
            downloaded_bytes: 0,
            error: None,
        }],
        error: None,
        created_at_ms: 1,
    };

    let t0 = Instant::now();
    agg.apply_event(
        &mut job,
        ProgressEvent::ManifestLoaded {
            depot_id: 481,
            manifest_gid: u64::MAX,
            creation_unix: 1700000000,
        },
        t0,
    );
    assert_eq!(job.depots[0].manifest_gid, "18446744073709551615");

    // 63-char, 65-char, non-hex, and CRLF-padded keys
    let raw_key = SYNTHETIC_DEPOT_KEY;
    assert!(validate_depot_key_str(&format!("\r\n {}\r\n", raw_key.to_ascii_uppercase())).valid);
    assert!(!validate_depot_key_str(&raw_key[..63]).valid);
    assert!(!validate_depot_key_str(&format!("{raw_key}a")).valid);
    assert!(!validate_depot_key_str(&format!("{}z", &raw_key[..63])).valid);

    // maxDownloads = 0 and 999 clamp to 1..=32; whitespace-only output_dir rejected
    let mut low = spacewar_input("/tmp/out");
    low.max_downloads = Some(0);
    assert_eq!(validate_start_download_input(&low).unwrap().max_downloads, 1);

    let mut high = spacewar_input("/tmp/out");
    high.max_downloads = Some(999);
    assert_eq!(validate_start_download_input(&high).unwrap().max_downloads, 32);

    let ws_dir = spacewar_input("   \t\n ");
    assert!(validate_start_download_input(&ws_dir).is_err());
}

#[test]
fn throttles_heavy_chunk_completed_burst_within_150_to_250ms_bound() {
    assert!(
        PROGRESS_EMIT_INTERVAL >= Duration::from_millis(150)
            && PROGRESS_EMIT_INTERVAL <= Duration::from_millis(250)
    );

    let mut agg = ProgressAggregator::new();
    let mut job = DownloadJobSnapshot {
        job_id: "job-burst".to_owned(),
        app_id: 480,
        game_title: "Spacewar".to_owned(),
        header_image_url: None,
        output_dir: "/tmp/burst".to_owned(),
        status: JobStatus::Queued,
        bytes_total: 10_000,
        bytes_completed: 0,
        downloaded_bytes: 0,
        percent: 0.0,
        speed_bytes_per_sec: 0.0,
        depots: vec![DepotProgressSnapshot {
            depot_id: 481,
            manifest_gid: "3183503801510301321".to_owned(),
            file_name: "spacewar.manifest".to_owned(),
            status: DepotStatus::Queued,
            files_total: 1,
            bytes_total: 10_000,
            bytes_completed: 0,
            downloaded_bytes: 0,
            error: None,
        }],
        error: None,
        created_at_ms: 1,
    };

    let t0 = Instant::now();
    assert!(agg.apply_event(
        &mut job,
        ProgressEvent::DepotStarted {
            depot_id: 481,
            manifest_gid: 3183503801510301321,
            files_total: 1,
            bytes_total: 10_000,
        },
        t0,
    ));

    // 1000 ChunkCompleted events at 1ms intervals (1000ms total)
    let mut emissions = 0usize;
    for i in 1..=1000u64 {
        let emitted = agg.apply_event(
            &mut job,
            ProgressEvent::ChunkCompleted {
                depot_id: 481,
                path: PathBuf::from("big.pak"),
                file_bytes_completed: i * 10,
                file_size: 10_000,
                downloaded_increment: 5,
                uncompressed_increment: 10,
                total_downloaded: i * 5,
                total_uncompressed: i * 10,
            },
            t0 + Duration::from_millis(i),
        );
        if emitted {
            emissions += 1;
        }
    }

    // Over 1000ms with 200ms interval -> exactly 5 emissions (at 200, 400, 600, 800, 1000ms).
    assert_eq!(emissions, 5);
    assert_eq!(job.bytes_completed, 10_000);
    assert_eq!(job.downloaded_bytes, 5_000);
}

#[tokio::test]
async fn rejects_unknown_job_ids_and_active_retry_or_dismiss_and_handles_dropped_backend_run() {
    let backend = Arc::new(MockDepotBackend::new());
    let emitter = Arc::new(CountingEmitter::new());

    let gate = Arc::new(Notify::new());
    let gate_clone = Arc::clone(&gate);
    backend.push_script(move |_req, tx, cancel| async move {
        let _ = tx
            .send(ProgressEvent::DepotStarted {
                depot_id: 481,
                manifest_gid: 3183503801510301321,
                files_total: 1,
                bytes_total: 100,
            })
            .await;
        tokio::select! {
            _ = gate_clone.notified() => Ok(DownloadReport {
                app_id: 480,
                depots: vec![],
                downloaded_bytes: 0,
                uncompressed_bytes: 0,
                duration: Duration::from_millis(1),
            }),
            _ = cancel.cancelled() => Err(steam_depot_downloader_mod::Error::Cancelled),
        }
    });

    let manager = DownloadManager::new(backend, emitter.clone());

    assert!(manager.cancel_download("missing").await.is_err());
    assert!(manager.retry_download("missing").await.is_err());
    assert!(manager.dismiss_download("missing").await.is_err());
    assert!(manager.get_output_dir("missing").await.is_err());

    let job = manager
        .enqueue_download(spacewar_input("/tmp/active-check"))
        .await
        .expect("enqueue");

    // Active job cannot be retried or dismissed
    assert!(manager.retry_download(&job.job_id).await.is_err());
    assert!(manager.dismiss_download(&job.job_id).await.is_err());

    gate.notify_one();
    let done = wait_for(&manager, |s| {
        s.active_job_id.is_none() && s.jobs[0].status == JobStatus::Completed
    })
    .await;
    assert_eq!(done.jobs[0].status, JobStatus::Completed);
    assert!(emitter.count() >= 2);

    // Dropping a RealDepotBackend run prematurely must cancel cleanly without hanging.
    let real_backend = RealDepotBackend::new().expect("real backend");
    let req = DownloadRequest::builder()
        .app_id(480)
        .depots([(
            ManifestSource::Bytes(synthetic_manifest_bytes(481, 3_183_503_801_510_301_321)),
            SYNTHETIC_DEPOT_KEY.to_owned(),
        )])
        .output_dir(PathBuf::from("/tmp/semaver-drop-test"))
        .build()
        .expect("build request");
    let run = real_backend.start(req);
    drop(run);
}

/// Regression test for DownloadManager race:
/// When ProgressEvent::Finished is processed on `run.events` before `join_fut` finishes,
/// `snapshot.jobs[0].status` transitions to `Completed` while `active_job_id` is still `Some`.
/// Calling `retry_download` in that window returns `Ok(Queued)`, then `drive_single_job`'s
/// finalization overwrites `status` back to `Completed` and `dequeue_next_job` skips the retry!
#[tokio::test]
async fn retry_download_after_finished_event_before_join_must_execute_retry() {
    let backend = Arc::new(MockDepotBackend::new());
    let emitter = Arc::new(NoopEmitter);

    let post_finished_gate = Arc::new(Notify::new());
    let gate_clone = Arc::clone(&post_finished_gate);

    // Run 1: sends ProgressEvent::Finished, then waits before join resolves.
    backend.push_script(move |_req, tx, _cancel| async move {
        let report = DownloadReport {
            app_id: 480,
            depots: vec![DepotReport {
                depot_id: Some(481),
                manifest_gid: Some(3183503801510301321),
                files: 1,
                bytes_total: 100,
                downloaded_bytes: 50,
                error: None,
            }],
            downloaded_bytes: 50,
            uncompressed_bytes: 100,
            duration: Duration::from_millis(5),
        };
        let _ = tx
            .send(ProgressEvent::Finished {
                report: report.clone(),
            })
            .await;
        gate_clone.notified().await;
        Ok(report)
    });

    // Run 2 (the retry): completes immediately.
    backend.push_script(|_req, tx, _cancel| async move {
        let report = DownloadReport {
            app_id: 480,
            depots: vec![DepotReport {
                depot_id: Some(481),
                manifest_gid: Some(3183503801510301321),
                files: 1,
                bytes_total: 100,
                downloaded_bytes: 0,
                error: None,
            }],
            downloaded_bytes: 0,
            uncompressed_bytes: 100,
            duration: Duration::from_millis(1),
        };
        let _ = tx
            .send(ProgressEvent::Finished {
                report: report.clone(),
            })
            .await;
        Ok(report)
    });

    let manager = DownloadManager::new(backend.clone(), emitter);
    let job = manager
        .enqueue_download(spacewar_input("/tmp/retry-race"))
        .await
        .expect("enqueue");

    // Wait until ProgressEvent::Finished has updated the snapshot to Completed.
    let mid = wait_for(&manager, |s| s.jobs[0].status == JobStatus::Completed).await;
    assert_eq!(mid.jobs[0].status, JobStatus::Completed);

    // User clicks "Verify Files" (retry_download) right after seeing Completed in UI.
    let retry_result = manager.retry_download(&job.job_id).await;

    // Release run 1's join future.
    post_finished_gate.notify_one();

    if retry_result.is_ok() {
        let final_snap = wait_for(&manager, |s| {
            s.active_job_id.is_none()
                && s.jobs[0].status == JobStatus::Completed
                && backend.started_count() == 2
        })
        .await;
        assert_eq!(
            backend.started_count(),
            2,
            "retry_download returned Ok(Queued) but the retried job was silently dropped (final status: {:?})",
            final_snap.jobs[0].status
        );
    }
}

/// Regression test for DownloadManager race:
/// When ProgressEvent::Finished has already marked the job `Completed` in snapshot,
/// calling `cancel_download` before `join_fut` finishes must NOT succeed and overwrite
/// the already-completed job to `Cancelled`.
#[tokio::test]
async fn cancel_download_after_finished_event_must_not_corrupt_completed_job_to_cancelled() {
    let backend = Arc::new(MockDepotBackend::new());
    let emitter = Arc::new(NoopEmitter);

    let post_finished_gate = Arc::new(Notify::new());
    let gate_clone = Arc::clone(&post_finished_gate);

    backend.push_script(move |_req, tx, _cancel| async move {
        let report = DownloadReport {
            app_id: 480,
            depots: vec![DepotReport {
                depot_id: Some(481),
                manifest_gid: Some(3183503801510301321),
                files: 1,
                bytes_total: 100,
                downloaded_bytes: 50,
                error: None,
            }],
            downloaded_bytes: 50,
            uncompressed_bytes: 100,
            duration: Duration::from_millis(5),
        };
        let _ = tx
            .send(ProgressEvent::Finished {
                report: report.clone(),
            })
            .await;
        gate_clone.notified().await;
        Ok(report)
    });

    let manager = DownloadManager::new(backend, emitter);
    let job = manager
        .enqueue_download(spacewar_input("/tmp/cancel-race"))
        .await
        .expect("enqueue");

    let mid = wait_for(&manager, |s| s.jobs[0].status == JobStatus::Completed).await;
    assert_eq!(mid.jobs[0].status, JobStatus::Completed);

    let cancel_res = manager.cancel_download(&job.job_id).await;
    post_finished_gate.notify_one();

    let final_snap = wait_for(&manager, |s| s.active_job_id.is_none()).await;
    assert!(
        cancel_res.is_err(),
        "cancel_download on already-Completed job must be rejected"
    );
    assert_eq!(
        final_snap.jobs[0].status,
        JobStatus::Completed,
        "already-Completed job must not be overwritten to Cancelled"
    );
}
