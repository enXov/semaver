use std::collections::HashMap;
use std::path::PathBuf;
use std::time::{Duration, Instant};

use steam_depot_downloader_mod::{DownloadReport, ProgressEvent};

use crate::types::{DepotStatus, DownloadJobSnapshot, JobStatus};

pub const PROGRESS_EMIT_INTERVAL: Duration = Duration::from_millis(200);
const SPEED_EMA_ALPHA: f64 = 0.35;

#[derive(Debug, Default)]
struct DepotByteTracker {
    completed_files_bytes: u64,
    in_flight_files: HashMap<PathBuf, u64>,
}

impl DepotByteTracker {
    fn total_bytes(&self) -> u64 {
        let in_flight: u64 = self.in_flight_files.values().copied().sum();
        self.completed_files_bytes.saturating_add(in_flight)
    }
}

#[derive(Debug, Default)]
pub struct ProgressAggregator {
    last_emit: Option<Instant>,
    last_sample_time: Option<Instant>,
    last_sample_downloaded: u64,
    has_speed_sample: bool,
    ema_speed: f64,
    depot_trackers: HashMap<u32, DepotByteTracker>,
}

impl ProgressAggregator {
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    pub fn on_event(
        &mut self,
        job: &mut DownloadJobSnapshot,
        event: ProgressEvent,
    ) -> bool {
        self.apply_event(job, event, Instant::now())
    }

    /// Applies a [`ProgressEvent`] to `job` and returns `true` when an update should be emitted
    /// to the frontend (either immediately for coarse/terminal events, or throttled to
    /// [`PROGRESS_EMIT_INTERVAL`] for high-frequency per-file/chunk events).
    pub fn apply_event(
        &mut self,
        job: &mut DownloadJobSnapshot,
        event: ProgressEvent,
        now: Instant,
    ) -> bool {
        let mut is_coarse_or_terminal = false;

        match event {
            ProgressEvent::ServerListLoaded { .. } => {
                if job.status == JobStatus::Queued {
                    job.status = JobStatus::Downloading;
                }
                is_coarse_or_terminal = true;
            }
            ProgressEvent::ManifestLoaded {
                depot_id,
                manifest_gid,
                ..
            } => {
                if let Some(depot) = job.depots.iter_mut().find(|d| d.depot_id == depot_id) {
                    depot.manifest_gid = manifest_gid.to_string();
                }
                is_coarse_or_terminal = true;
            }
            ProgressEvent::DepotStarted {
                depot_id,
                manifest_gid,
                files_total,
                bytes_total,
            } => {
                if job.status == JobStatus::Queued {
                    job.status = JobStatus::Downloading;
                }
                if let Some(depot) = job.depots.iter_mut().find(|d| d.depot_id == depot_id) {
                    depot.manifest_gid = manifest_gid.to_string();
                    depot.files_total = files_total;
                    depot.bytes_total = bytes_total;
                    if matches!(depot.status, DepotStatus::Queued) {
                        depot.status = DepotStatus::Downloading;
                    }
                }
                recompute_job_totals(job);
                is_coarse_or_terminal = true;
            }
            ProgressEvent::FileVerifying { depot_id, .. } => {
                if !job.status.is_terminal() {
                    job.status = JobStatus::Verifying;
                }
                if let Some(depot) = job.depots.iter_mut().find(|d| d.depot_id == depot_id) {
                    if !matches!(depot.status, DepotStatus::Completed | DepotStatus::Failed) {
                        depot.status = DepotStatus::Verifying;
                    }
                }
            }
            ProgressEvent::FileStarted { depot_id, .. } => {
                if !job.status.is_terminal() {
                    job.status = JobStatus::Downloading;
                }
                if let Some(depot) = job.depots.iter_mut().find(|d| d.depot_id == depot_id) {
                    if !matches!(depot.status, DepotStatus::Completed | DepotStatus::Failed) {
                        depot.status = DepotStatus::Downloading;
                    }
                }
            }
            ProgressEvent::ChunkCompleted {
                depot_id,
                path,
                file_bytes_completed,
                file_size,
                downloaded_increment,
                total_downloaded,
                ..
            } => {
                if !job.status.is_terminal() {
                    job.status = JobStatus::Downloading;
                }
                let tracker = self.depot_trackers.entry(depot_id).or_default();
                let clamped_file_bytes = if file_size > 0 {
                    file_bytes_completed.min(file_size)
                } else {
                    file_bytes_completed
                };
                tracker.in_flight_files.insert(path, clamped_file_bytes);
                let tracked_bytes = tracker.total_bytes();

                if let Some(depot) = job.depots.iter_mut().find(|d| d.depot_id == depot_id) {
                    if !matches!(depot.status, DepotStatus::Completed | DepotStatus::Failed) {
                        depot.status = DepotStatus::Downloading;
                    }
                    depot.downloaded_bytes = depot.downloaded_bytes.saturating_add(downloaded_increment);
                    let updated = depot.bytes_completed.max(tracked_bytes);
                    depot.bytes_completed = if depot.bytes_total > 0 {
                        updated.min(depot.bytes_total)
                    } else {
                        updated
                    };
                }

                let depot_downloaded_sum: u64 =
                    job.depots.iter().map(|d| d.downloaded_bytes).sum();
                job.downloaded_bytes = job
                    .downloaded_bytes
                    .max(total_downloaded)
                    .max(depot_downloaded_sum);
                recompute_job_totals(job);
            }
            ProgressEvent::FileCompleted {
                depot_id,
                path,
                depot_bytes_completed,
                depot_bytes_total,
            } => {
                let tracker = self.depot_trackers.entry(depot_id).or_default();
                tracker.in_flight_files.remove(&path);
                tracker.completed_files_bytes =
                    tracker.completed_files_bytes.max(depot_bytes_completed);
                let tracked_bytes = tracker.total_bytes().max(depot_bytes_completed);

                if let Some(depot) = job.depots.iter_mut().find(|d| d.depot_id == depot_id) {
                    if depot_bytes_total > 0 {
                        depot.bytes_total = depot.bytes_total.max(depot_bytes_total);
                    }
                    let updated = depot.bytes_completed.max(tracked_bytes);
                    depot.bytes_completed = if depot.bytes_total > 0 {
                        updated.min(depot.bytes_total)
                    } else {
                        updated
                    };
                }
                recompute_job_totals(job);
            }
            ProgressEvent::DepotCompleted {
                depot_id,
                manifest_gid,
                downloaded_bytes,
            } => {
                self.depot_trackers.remove(&depot_id);
                if let Some(depot) = job.depots.iter_mut().find(|d| d.depot_id == depot_id) {
                    depot.manifest_gid = manifest_gid.to_string();
                    depot.status = DepotStatus::Completed;
                    depot.bytes_completed = depot.bytes_total;
                    depot.downloaded_bytes = depot.downloaded_bytes.max(downloaded_bytes);
                    depot.error = None;
                }
                let depot_downloaded_sum: u64 =
                    job.depots.iter().map(|d| d.downloaded_bytes).sum();
                job.downloaded_bytes = job.downloaded_bytes.max(depot_downloaded_sum);
                recompute_job_totals(job);
                is_coarse_or_terminal = true;
            }
            ProgressEvent::DepotFailed { depot_id, error } => {
                if let Some(id) = depot_id {
                    self.depot_trackers.remove(&id);
                    if let Some(depot) = job.depots.iter_mut().find(|d| d.depot_id == id) {
                        depot.status = DepotStatus::Failed;
                        depot.error = Some(error);
                    }
                } else {
                    job.error = Some(error);
                }
                recompute_job_totals(job);
                is_coarse_or_terminal = true;
            }
            ProgressEvent::Finished { report } => {
                reconcile_report(job, &report);
                self.reset_speed(job);
                self.last_emit = Some(now);
                return true;
            }
        }

        self.update_speed(job, now);

        if is_coarse_or_terminal {
            self.last_emit = Some(now);
            return true;
        }

        match self.last_emit {
            None => {
                self.last_emit = Some(now);
                true
            }
            Some(prev) if now.duration_since(prev) >= PROGRESS_EMIT_INTERVAL => {
                self.last_emit = Some(now);
                true
            }
            Some(_) => false,
        }
    }

    pub fn reset_speed(&mut self, job: &mut DownloadJobSnapshot) {
        self.ema_speed = 0.0;
        self.has_speed_sample = false;
        self.last_sample_time = None;
        job.speed_bytes_per_sec = 0.0;
    }

    fn update_speed(&mut self, job: &mut DownloadJobSnapshot, now: Instant) {
        if job.status.is_terminal() {
            self.reset_speed(job);
            return;
        }

        match self.last_sample_time {
            None => {
                self.last_sample_time = Some(now);
                self.last_sample_downloaded = job.downloaded_bytes;
            }
            Some(prev_time) => {
                let elapsed = now.duration_since(prev_time);
                if elapsed >= PROGRESS_EMIT_INTERVAL {
                    let delta_bytes = job
                        .downloaded_bytes
                        .saturating_sub(self.last_sample_downloaded)
                        as f64;
                    let dt_secs = elapsed.as_secs_f64();
                    let instant_speed = if dt_secs > 0.0 {
                        delta_bytes / dt_secs
                    } else {
                        0.0
                    };

                    if !self.has_speed_sample {
                        self.ema_speed = instant_speed;
                        self.has_speed_sample = true;
                    } else {
                        self.ema_speed =
                            SPEED_EMA_ALPHA * instant_speed + (1.0 - SPEED_EMA_ALPHA) * self.ema_speed;
                    }

                    self.last_sample_time = Some(now);
                    self.last_sample_downloaded = job.downloaded_bytes;
                    job.speed_bytes_per_sec = self.ema_speed;
                }
            }
        }
    }
}

pub fn recompute_job_totals(job: &mut DownloadJobSnapshot) {
    let bytes_total: u64 = job.depots.iter().map(|d| d.bytes_total).sum();
    let bytes_completed: u64 = job
        .depots
        .iter()
        .map(|d| {
            if d.bytes_total > 0 {
                d.bytes_completed.min(d.bytes_total)
            } else {
                d.bytes_completed
            }
        })
        .sum();

    job.bytes_total = bytes_total;
    job.bytes_completed = if bytes_total > 0 {
        bytes_completed.min(bytes_total)
    } else {
        bytes_completed
    };

    job.percent = if bytes_total == 0 {
        if job.status == JobStatus::Completed {
            100.0
        } else {
            0.0
        }
    } else {
        ((job.bytes_completed as f64 / bytes_total as f64) * 100.0).clamp(0.0, 100.0)
    };
}

pub fn reconcile_report(job: &mut DownloadJobSnapshot, report: &DownloadReport) {
    job.downloaded_bytes = job.downloaded_bytes.max(report.downloaded_bytes);

    for depot_report in &report.depots {
        if let Some(depot_id) = depot_report.depot_id {
            if let Some(depot) = job.depots.iter_mut().find(|d| d.depot_id == depot_id) {
                if let Some(gid) = depot_report.manifest_gid {
                    depot.manifest_gid = gid.to_string();
                }
                depot.files_total = depot.files_total.max(depot_report.files);
                if depot_report.bytes_total > 0 {
                    depot.bytes_total = depot_report.bytes_total;
                }
                depot.downloaded_bytes = depot.downloaded_bytes.max(depot_report.downloaded_bytes);
                if let Some(err) = &depot_report.error {
                    depot.status = DepotStatus::Failed;
                    depot.error = Some(err.clone());
                } else {
                    depot.status = DepotStatus::Completed;
                    depot.bytes_completed = depot.bytes_total;
                    depot.error = None;
                }
            }
        }
    }

    if report.has_failures() {
        job.status = JobStatus::Failed;
        let errors: Vec<String> = report
            .failed()
            .filter_map(|d| {
                d.error.as_ref().map(|err| match d.depot_id {
                    Some(id) => format!("Depot {id}: {err}"),
                    None => err.clone(),
                })
            })
            .collect();
        if !errors.is_empty() {
            job.error = Some(errors.join("; "));
        }
    } else {
        job.status = JobStatus::Completed;
        job.error = None;
        for depot in &mut job.depots {
            depot.status = DepotStatus::Completed;
            depot.bytes_completed = depot.bytes_total;
        }
    }

    recompute_job_totals(job);
    if job.status == JobStatus::Completed && job.bytes_total == 0 {
        job.percent = 100.0;
    }
    job.speed_bytes_per_sec = 0.0;
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::types::DepotProgressSnapshot;
    use steam_depot_downloader_mod::DepotReport;

    fn sample_job(bytes_total: u64) -> DownloadJobSnapshot {
        DownloadJobSnapshot {
            job_id: "job-1".to_owned(),
            app_id: 480,
            game_title: "Spacewar".to_owned(),
            header_image_url: None,
            output_dir: "/tmp/spacewar".to_owned(),
            status: JobStatus::Queued,
            bytes_total,
            bytes_completed: 0,
            downloaded_bytes: 0,
            percent: 0.0,
            speed_bytes_per_sec: 0.0,
            depots: vec![DepotProgressSnapshot {
                depot_id: 481,
                manifest_gid: "3183503801510301321".to_owned(),
                file_name: "spacewar.manifest".to_owned(),
                status: DepotStatus::Queued,
                files_total: 10,
                bytes_total,
                bytes_completed: 0,
                downloaded_bytes: 0,
                error: None,
            }],
            error: None,
            created_at_ms: 1_700_000_000_000,
        }
    }

    #[test]
    fn throttles_chunk_events_under_200ms_and_emits_at_or_above_200ms() {
        let mut agg = ProgressAggregator::new();
        let mut job = sample_job(1000);
        let t0 = Instant::now();

        // Coarse event emits immediately at t0.
        let emitted = agg.apply_event(
            &mut job,
            ProgressEvent::DepotStarted {
                depot_id: 481,
                manifest_gid: 3183503801510301321,
                files_total: 2,
                bytes_total: 1000,
            },
            t0,
        );
        assert!(emitted);

        // Chunks at +50ms and +140ms must be throttled.
        let e1 = agg.apply_event(
            &mut job,
            ProgressEvent::ChunkCompleted {
                depot_id: 481,
                path: PathBuf::from("a.bin"),
                file_bytes_completed: 250,
                file_size: 500,
                downloaded_increment: 100,
                uncompressed_increment: 250,
                total_downloaded: 100,
                total_uncompressed: 250,
            },
            t0 + Duration::from_millis(50),
        );
        assert!(!e1);
        assert_eq!(job.bytes_completed, 250);
        assert_eq!(job.downloaded_bytes, 100);

        let e2 = agg.apply_event(
            &mut job,
            ProgressEvent::ChunkCompleted {
                depot_id: 481,
                path: PathBuf::from("a.bin"),
                file_bytes_completed: 500,
                file_size: 500,
                downloaded_increment: 100,
                uncompressed_increment: 250,
                total_downloaded: 200,
                total_uncompressed: 500,
            },
            t0 + Duration::from_millis(140),
        );
        assert!(!e2);
        assert_eq!(job.bytes_completed, 500);
        assert_eq!(job.downloaded_bytes, 200);

        // Chunk at +200ms emits and computes speed (200 bytes / 0.2s = 1000 B/s).
        let e3 = agg.apply_event(
            &mut job,
            ProgressEvent::ChunkCompleted {
                depot_id: 481,
                path: PathBuf::from("b.bin"),
                file_bytes_completed: 250,
                file_size: 500,
                downloaded_increment: 100,
                uncompressed_increment: 250,
                total_downloaded: 300,
                total_uncompressed: 750,
            },
            t0 + Duration::from_millis(200),
        );
        assert!(e3);
        assert_eq!(job.bytes_completed, 750);
        assert_eq!(job.downloaded_bytes, 300);
        assert!((job.percent - 75.0).abs() < 0.01);
        assert!(job.speed_bytes_per_sec > 0.0);

        // DepotCompleted flushes immediately even at +210ms.
        let e4 = agg.apply_event(
            &mut job,
            ProgressEvent::DepotCompleted {
                depot_id: 481,
                manifest_gid: 3183503801510301321,
                downloaded_bytes: 350,
            },
            t0 + Duration::from_millis(210),
        );
        assert!(e4);
        assert_eq!(job.depots[0].status, DepotStatus::Completed);
        assert_eq!(job.bytes_completed, 1000);
        assert_eq!(job.downloaded_bytes, 350);
    }

    #[test]
    fn tracks_verify_and_reuse_via_file_completed_and_guards_zero_byte_depots() {
        let mut agg = ProgressAggregator::new();
        let mut job = sample_job(1000);
        let t0 = Instant::now();

        let _ = agg.apply_event(
            &mut job,
            ProgressEvent::FileVerifying {
                depot_id: 481,
                path: PathBuf::from("existing.pak"),
            },
            t0,
        );
        assert_eq!(job.status, JobStatus::Verifying);
        assert_eq!(job.depots[0].status, DepotStatus::Verifying);

        // FileCompleted advances bytesCompleted even without ChunkCompleted (reused file).
        let _ = agg.apply_event(
            &mut job,
            ProgressEvent::FileCompleted {
                depot_id: 481,
                path: PathBuf::from("existing.pak"),
                depot_bytes_completed: 600,
                depot_bytes_total: 1000,
            },
            t0 + Duration::from_millis(250),
        );
        assert_eq!(job.bytes_completed, 600);
        assert!((job.percent - 60.0).abs() < 0.01);

        // Zero-byte job guard: 0% while running, 100% upon completion.
        let mut empty_job = sample_job(0);
        let mut empty_agg = ProgressAggregator::new();
        let _ = empty_agg.apply_event(
            &mut empty_job,
            ProgressEvent::DepotStarted {
                depot_id: 481,
                manifest_gid: 3183503801510301321,
                files_total: 0,
                bytes_total: 0,
            },
            t0,
        );
        assert_eq!(empty_job.percent, 0.0);

        let finished = empty_agg.apply_event(
            &mut empty_job,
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
                    duration: Duration::from_millis(5),
                },
            },
            t0 + Duration::from_millis(10),
        );
        assert!(finished);
        assert_eq!(empty_job.status, JobStatus::Completed);
        assert_eq!(empty_job.percent, 100.0);
        assert_eq!(empty_job.speed_bytes_per_sec, 0.0);
    }

    #[test]
    fn depot_failed_and_finished_flush_immediately() {
        let mut agg = ProgressAggregator::new();
        let mut job = sample_job(1000);
        let t0 = Instant::now();

        let _ = agg.apply_event(
            &mut job,
            ProgressEvent::DepotStarted {
                depot_id: 481,
                manifest_gid: 3183503801510301321,
                files_total: 1,
                bytes_total: 1000,
            },
            t0,
        );

        let failed_emitted = agg.apply_event(
            &mut job,
            ProgressEvent::DepotFailed {
                depot_id: Some(481),
                error: "HTTP 403".to_owned(),
            },
            t0 + Duration::from_millis(20),
        );
        assert!(failed_emitted);
        assert_eq!(job.depots[0].status, DepotStatus::Failed);
        assert_eq!(job.depots[0].error.as_deref(), Some("HTTP 403"));
    }
}
