use std::collections::VecDeque;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use steam_depot_downloader_mod::{DownloadRequest, Error as DownloaderError, ManifestSource};
use tauri::Emitter;
use tokio::sync::Mutex;

use crate::downloader::{CancelSignal, DepotBackend};
use crate::progress::{reconcile_report, ProgressAggregator};
use crate::types::{
    DepotProgressSnapshot, DepotStatus, DownloadJobSnapshot, DownloadsSnapshot, JobStatus,
    StartDownloadInput,
};
use crate::validation::{validate_start_download_input, ValidatedStartInput};

pub const DOWNLOADS_UPDATED_EVENT: &str = "downloads://updated";

pub trait SnapshotEmitter: Send + Sync + 'static {
    fn emit_updated(&self, snapshot: DownloadsSnapshot);
}

pub struct TauriSnapshotEmitter {
    app: tauri::AppHandle,
}

impl TauriSnapshotEmitter {
    #[must_use]
    pub fn new(app: tauri::AppHandle) -> Self {
        Self { app }
    }
}

impl SnapshotEmitter for TauriSnapshotEmitter {
    fn emit_updated(&self, snapshot: DownloadsSnapshot) {
        let _ = self.app.emit(DOWNLOADS_UPDATED_EVENT, snapshot);
    }
}

#[derive(Default)]
pub struct NoopEmitter;

impl SnapshotEmitter for NoopEmitter {
    fn emit_updated(&self, _snapshot: DownloadsSnapshot) {}
}

struct JobRecord {
    snapshot: DownloadJobSnapshot,
    validated: ValidatedStartInput,
    cancel_requested: bool,
    active_run_id: Option<u64>,
}

#[derive(Default)]
struct ManagerState {
    jobs: Vec<JobRecord>,
    queue: VecDeque<String>,
    active_job_id: Option<String>,
    active_cancel: Option<(String, u64, CancelSignal)>,
    next_seq: u64,
    next_run_id: u64,
}

impl ManagerState {
    fn build_snapshot(&self) -> DownloadsSnapshot {
        DownloadsSnapshot {
            active_job_id: self.active_job_id.clone(),
            jobs: self.jobs.iter().map(|r| r.snapshot.clone()).collect(),
        }
    }

    fn find_job_mut(&mut self, job_id: &str) -> Option<&mut JobRecord> {
        self.jobs.iter_mut().find(|r| r.snapshot.job_id == job_id)
    }

    fn find_job(&self, job_id: &str) -> Option<&JobRecord> {
        self.jobs.iter().find(|r| r.snapshot.job_id == job_id)
    }
}

pub struct DownloadManager {
    state: Mutex<ManagerState>,
    backend: Arc<dyn DepotBackend>,
    emitter: Arc<dyn SnapshotEmitter>,
}

impl DownloadManager {
    #[must_use]
    pub fn new(backend: Arc<dyn DepotBackend>, emitter: Arc<dyn SnapshotEmitter>) -> Arc<Self> {
        Arc::new(Self {
            state: Mutex::new(ManagerState::default()),
            backend,
            emitter,
        })
    }

    pub async fn enqueue_download(
        self: &Arc<Self>,
        input: StartDownloadInput,
    ) -> Result<DownloadJobSnapshot, String> {
        let validated = validate_start_download_input(&input)?;
        let created_at_ms = now_unix_ms();

        let (job_snapshot, full_snapshot) = {
            let mut state = self.state.lock().await;
            state.next_seq += 1;
            let job_id = format!("job-{}", state.next_seq);

            let depots: Vec<DepotProgressSnapshot> = validated
                .depots
                .iter()
                .map(|d| DepotProgressSnapshot {
                    depot_id: d.summary.depot_id,
                    manifest_gid: d.summary.manifest_gid.clone(),
                    file_name: d.summary.file_name.clone(),
                    status: DepotStatus::Queued,
                    files_total: d.summary.files_count,
                    bytes_total: d.summary.total_size_uncompressed,
                    bytes_completed: 0,
                    downloaded_bytes: 0,
                    error: None,
                })
                .collect();

            let bytes_total: u64 = depots.iter().map(|d| d.bytes_total).sum();

            let job_snapshot = DownloadJobSnapshot {
                job_id: job_id.clone(),
                app_id: validated.app_id,
                game_title: validated.game_title.clone(),
                header_image_url: validated.header_image_url.clone(),
                output_dir: validated.output_dir.clone(),
                status: JobStatus::Queued,
                bytes_total,
                bytes_completed: 0,
                downloaded_bytes: 0,
                percent: 0.0,
                speed_bytes_per_sec: 0.0,
                depots,
                error: None,
                created_at_ms,
            };

            state.jobs.push(JobRecord {
                snapshot: job_snapshot.clone(),
                validated,
                cancel_requested: false,
                active_run_id: None,
            });
            state.queue.push_back(job_id);
            let full_snapshot = state.build_snapshot();
            (job_snapshot, full_snapshot)
        };

        self.emitter.emit_updated(full_snapshot);
        self.try_start_next().await;

        let latest = {
            let state = self.state.lock().await;
            state
                .find_job(&job_snapshot.job_id)
                .map(|r| r.snapshot.clone())
                .unwrap_or(job_snapshot)
        };
        Ok(latest)
    }

    pub async fn cancel_download(self: &Arc<Self>, job_id: &str) -> Result<(), String> {
        let emit_snapshot = {
            let mut state = self.state.lock().await;

            let (is_terminal, status, active_run_id) = {
                let record = state
                    .find_job(job_id)
                    .ok_or_else(|| format!("Download job '{job_id}' was not found."))?;
                (
                    record.snapshot.status.is_terminal(),
                    record.snapshot.status,
                    record.active_run_id,
                )
            };

            if is_terminal {
                return Err(format!(
                    "Download job '{job_id}' is already in terminal state {status:?}."
                ));
            }

            if let Some((active_id, active_rid, token)) = state.active_cancel.clone() {
                if active_id == job_id && active_run_id == Some(active_rid) {
                    if let Some(record) = state.find_job_mut(job_id) {
                        record.cancel_requested = true;
                    }
                    token.cancel();
                    None
                } else {
                    Self::cancel_queued_locked(&mut state, job_id)?
                }
            } else {
                Self::cancel_queued_locked(&mut state, job_id)?
            }
        };

        if let Some(snapshot) = emit_snapshot {
            self.emitter.emit_updated(snapshot);
        }
        Ok(())
    }

    fn cancel_queued_locked(
        state: &mut ManagerState,
        job_id: &str,
    ) -> Result<Option<DownloadsSnapshot>, String> {
        let record = state
            .find_job_mut(job_id)
            .ok_or_else(|| format!("Download job '{job_id}' was not found."))?;

        if record.snapshot.status.is_terminal() {
            return Err(format!(
                "Download job '{job_id}' is already in terminal state {:?}.",
                record.snapshot.status
            ));
        }

        if record.snapshot.status != JobStatus::Queued {
            record.cancel_requested = true;
            return Ok(None);
        }

        record.snapshot.status = JobStatus::Cancelled;
        record.snapshot.speed_bytes_per_sec = 0.0;
        record.snapshot.error = None;
        state.queue.retain(|queued_id| queued_id != job_id);
        Ok(Some(state.build_snapshot()))
    }

    pub async fn retry_download(
        self: &Arc<Self>,
        job_id: &str,
    ) -> Result<DownloadJobSnapshot, String> {
        let (job_snapshot, full_snapshot) = {
            let mut state = self.state.lock().await;
            let record = state
                .find_job_mut(job_id)
                .ok_or_else(|| format!("Download job '{job_id}' was not found."))?;

            if !record.snapshot.status.is_terminal() {
                return Err(format!(
                    "Download job '{job_id}' is currently active or queued and cannot be retried."
                ));
            }

            record.cancel_requested = false;
            record.snapshot.status = JobStatus::Queued;
            record.snapshot.bytes_completed = 0;
            record.snapshot.downloaded_bytes = 0;
            record.snapshot.percent = 0.0;
            record.snapshot.speed_bytes_per_sec = 0.0;
            record.snapshot.error = None;
            for (depot, validated_depot) in record
                .snapshot
                .depots
                .iter_mut()
                .zip(record.validated.depots.iter())
            {
                depot.status = DepotStatus::Queued;
                depot.files_total = validated_depot.summary.files_count;
                depot.bytes_total = validated_depot.summary.total_size_uncompressed;
                depot.bytes_completed = 0;
                depot.downloaded_bytes = 0;
                depot.error = None;
            }
            record.snapshot.bytes_total = record
                .snapshot
                .depots
                .iter()
                .map(|d| d.bytes_total)
                .sum();

            let job_snapshot = record.snapshot.clone();
            if !state.queue.iter().any(|id| id == job_id) {
                state.queue.push_back(job_id.to_owned());
            }
            let full_snapshot = state.build_snapshot();
            (job_snapshot, full_snapshot)
        };

        self.emitter.emit_updated(full_snapshot);
        self.try_start_next().await;

        let latest = {
            let state = self.state.lock().await;
            state
                .find_job(job_id)
                .map(|r| r.snapshot.clone())
                .unwrap_or(job_snapshot)
        };
        Ok(latest)
    }

    pub async fn dismiss_download(&self, job_id: &str) -> Result<(), String> {
        let full_snapshot = {
            let mut state = self.state.lock().await;
            let pos = state
                .jobs
                .iter()
                .position(|r| r.snapshot.job_id == job_id)
                .ok_or_else(|| format!("Download job '{job_id}' was not found."))?;

            if !state.jobs[pos].snapshot.status.is_terminal() {
                return Err(format!(
                    "Cannot dismiss active or queued download job '{job_id}'."
                ));
            }

            state.jobs.remove(pos);
            state.queue.retain(|id| id != job_id);
            state.build_snapshot()
        };

        self.emitter.emit_updated(full_snapshot);
        Ok(())
    }

    pub async fn snapshot(&self) -> DownloadsSnapshot {
        self.state.lock().await.build_snapshot()
    }

    pub async fn get_output_dir(&self, job_id: &str) -> Result<String, String> {
        let state = self.state.lock().await;
        state
            .find_job(job_id)
            .map(|r| r.snapshot.output_dir.clone())
            .ok_or_else(|| format!("Download job '{job_id}' was not found."))
    }

    async fn try_start_next(self: &Arc<Self>) {
        if let Some((job_id, run_id, run)) = self.dequeue_next_job().await {
            let manager = Arc::clone(self);
            tokio::spawn(async move {
                manager.run_worker_loop(job_id, run_id, run).await;
            });
        }
    }

    async fn dequeue_next_job(&self) -> Option<(String, u64, crate::downloader::BackendRun)> {
        let mut to_emit: Vec<DownloadsSnapshot> = Vec::new();
        let started = loop {
            let next_item = {
                let mut state = self.state.lock().await;
                if state.active_job_id.is_some() {
                    break None;
                }
                let Some(next_id) = state.queue.pop_front() else {
                    break None;
                };
                let request_result = {
                    let Some(record) = state.find_job(&next_id) else {
                        continue;
                    };
                    if record.snapshot.status != JobStatus::Queued {
                        continue;
                    }
                    build_download_request(&record.validated)
                };

                match request_result {
                    Ok(request) => {
                        state.next_run_id += 1;
                        let run_id = state.next_run_id;
                        if let Some(record) = state.find_job_mut(&next_id) {
                            record.snapshot.status = JobStatus::Downloading;
                            record.snapshot.error = None;
                            record.active_run_id = Some(run_id);
                        }
                        state.active_job_id = Some(next_id.clone());
                        let snapshot = state.build_snapshot();
                        Some(Ok((next_id, run_id, request, snapshot)))
                    }
                    Err(err) => {
                        if let Some(record) = state.find_job_mut(&next_id) {
                            record.snapshot.status = JobStatus::Failed;
                            record.snapshot.error = Some(err);
                            record.snapshot.speed_bytes_per_sec = 0.0;
                            record.active_run_id = None;
                        }
                        Some(Err(state.build_snapshot()))
                    }
                }
            };

            match next_item {
                None => break None,
                Some(Err(snapshot)) => {
                    to_emit.push(snapshot);
                }
                Some(Ok((job_id, run_id, request, snapshot))) => {
                    let run = self.backend.start(request);
                    {
                        let mut state = self.state.lock().await;
                        if state
                            .find_job(&job_id)
                            .is_some_and(|r| r.active_run_id == Some(run_id) && r.cancel_requested)
                        {
                            run.cancel.cancel();
                        }
                        state.active_cancel = Some((job_id.clone(), run_id, run.cancel.clone()));
                    }
                    to_emit.push(snapshot);
                    break Some((job_id, run_id, run));
                }
            }
        };

        for snapshot in to_emit {
            self.emitter.emit_updated(snapshot);
        }

        started
    }

    async fn run_worker_loop(
        self: Arc<Self>,
        mut current_id: String,
        mut current_run_id: u64,
        mut current_run: crate::downloader::BackendRun,
    ) {
        loop {
            self.drive_single_job(&current_id, current_run_id, current_run)
                .await;
            match self.dequeue_next_job().await {
                Some((next_id, next_run_id, next_run)) => {
                    current_id = next_id;
                    current_run_id = next_run_id;
                    current_run = next_run;
                }
                None => break,
            }
        }
    }

    fn apply_run_event_locked(
        state: &mut ManagerState,
        job_id: &str,
        run_id: u64,
        aggregator: &mut ProgressAggregator,
        event: steam_depot_downloader_mod::ProgressEvent,
    ) -> bool {
        let is_finished = matches!(
            event,
            steam_depot_downloader_mod::ProgressEvent::Finished { .. }
        );
        let should_emit = if let Some(record) = state.find_job_mut(job_id) {
            if record.active_run_id != Some(run_id) || record.snapshot.status.is_terminal() {
                false
            } else {
                let emit = aggregator.apply_event(&mut record.snapshot, event, Instant::now());
                if is_finished {
                    record.active_run_id = None;
                }
                emit
            }
        } else {
            false
        };

        if is_finished
            && state
                .active_cancel
                .as_ref()
                .is_some_and(|(id, rid, _)| id == job_id && *rid == run_id)
        {
            state.active_cancel = None;
        }

        should_emit
    }

    async fn drive_single_job(
        &self,
        job_id: &str,
        run_id: u64,
        mut run: crate::downloader::BackendRun,
    ) {
        let mut aggregator = ProgressAggregator::new();
        let mut join_fut = run.join;
        let mut events_open = true;
        let mut join_result: Option<
            steam_depot_downloader_mod::Result<steam_depot_downloader_mod::DownloadReport>,
        > = None;

        while events_open || join_result.is_none() {
            tokio::select! {
                maybe_event = run.events.recv(), if events_open => {
                    match maybe_event {
                        Some(event) => {
                            let emit_snapshot = {
                                let mut state = self.state.lock().await;
                                if Self::apply_run_event_locked(
                                    &mut state,
                                    job_id,
                                    run_id,
                                    &mut aggregator,
                                    event,
                                ) {
                                    Some(state.build_snapshot())
                                } else {
                                    None
                                }
                            };
                            if let Some(snapshot) = emit_snapshot {
                                self.emitter.emit_updated(snapshot);
                            }
                        }
                        None => {
                            events_open = false;
                        }
                    }
                }
                res = &mut join_fut, if join_result.is_none() => {
                    join_result = Some(res);
                    // Drain any remaining buffered progress events synchronously before finalizing.
                    while let Ok(event) = run.events.try_recv() {
                        let mut state = self.state.lock().await;
                        let _ = Self::apply_run_event_locked(
                            &mut state,
                            job_id,
                            run_id,
                            &mut aggregator,
                            event,
                        );
                    }
                    events_open = false;
                }
            }
        }

        let final_res = join_result.expect("join future must have resolved");

        let final_snapshot = {
            let mut state = self.state.lock().await;
            let cancel_requested = state
                .find_job(job_id)
                .is_some_and(|r| r.active_run_id == Some(run_id) && r.cancel_requested);

            if let Some(record) = state.find_job_mut(job_id) {
                if record.active_run_id == Some(run_id) && !record.snapshot.status.is_terminal() {
                    match final_res {
                        Err(DownloaderError::Cancelled) => {
                            record.snapshot.status = JobStatus::Cancelled;
                            record.snapshot.error = None;
                            aggregator.reset_speed(&mut record.snapshot);
                        }
                        _ if cancel_requested => {
                            record.snapshot.status = JobStatus::Cancelled;
                            record.snapshot.error = None;
                            aggregator.reset_speed(&mut record.snapshot);
                        }
                        Err(err) => {
                            record.snapshot.status = JobStatus::Failed;
                            record.snapshot.error = Some(err.to_string());
                            aggregator.reset_speed(&mut record.snapshot);
                        }
                        Ok(report) => {
                            reconcile_report(&mut record.snapshot, &report);
                            aggregator.reset_speed(&mut record.snapshot);
                        }
                    }
                    record.active_run_id = None;
                }
            }

            if state.active_job_id.as_deref() == Some(job_id) {
                state.active_job_id = None;
            }
            if state
                .active_cancel
                .as_ref()
                .is_some_and(|(id, rid, _)| id == job_id && *rid == run_id)
            {
                state.active_cancel = None;
            }

            state.build_snapshot()
        };

        self.emitter.emit_updated(final_snapshot);
    }
}

fn build_download_request(validated: &ValidatedStartInput) -> Result<DownloadRequest, String> {
    DownloadRequest::builder()
        .app_id(validated.app_id)
        .depots(validated.depots.iter().map(|d| {
            (
                ManifestSource::Bytes(d.manifest_bytes.clone()),
                d.normalized_key.clone(),
            )
        }))
        .output_dir(PathBuf::from(&validated.output_dir))
        .max_downloads(validated.max_downloads)
        .build()
        .map_err(|err| format!("Failed to build download request: {err}"))
}

fn now_unix_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use steam_depot_downloader_mod::{DepotReport, DownloadReport, Error as DownloaderError, ProgressEvent};
    use tokio::sync::Notify;

    use super::*;
    use crate::downloader::MockDepotBackend;
    use crate::types::DepotDownloadInput;
    use crate::validation::tests::{synthetic_manifest_bytes, SYNTHETIC_DEPOT_KEY};

    struct RecordingEmitter {
        snapshots: Mutex<Vec<DownloadsSnapshot>>,
        notify: Notify,
    }

    impl RecordingEmitter {
        fn new() -> Self {
            Self {
                snapshots: Mutex::new(Vec::new()),
                notify: Notify::new(),
            }
        }

        async fn latest(&self) -> Option<DownloadsSnapshot> {
            self.snapshots.lock().await.last().cloned()
        }
    }

    impl SnapshotEmitter for RecordingEmitter {
        fn emit_updated(&self, snapshot: DownloadsSnapshot) {
            if let Ok(mut guard) = self.snapshots.try_lock() {
                guard.push(snapshot);
            }
            self.notify.notify_waiters();
        }
    }

    fn spacewar_input(output_dir: &str) -> StartDownloadInput {
        let manifest_bytes = synthetic_manifest_bytes(481, 3_183_503_801_510_301_321);
        let depot_key = SYNTHETIC_DEPOT_KEY.to_owned();

        StartDownloadInput {
            app_id: 480,
            game_title: "Spacewar".to_owned(),
            header_image_url: Some("https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/480/header.jpg".to_owned()),
            output_dir: output_dir.to_owned(),
            max_downloads: Some(4),
            depots: vec![DepotDownloadInput {
                file_name: "depot_481.manifest".to_owned(),
                manifest_bytes,
                depot_key,
            }],
        }
    }

    async fn wait_until<F>(manager: &Arc<DownloadManager>, pred: F) -> DownloadsSnapshot
    where
        F: Fn(&DownloadsSnapshot) -> bool,
    {
        for _ in 0..100 {
            let snap = manager.snapshot().await;
            if pred(&snap) {
                return snap;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        manager.snapshot().await
    }

    #[tokio::test]
    async fn queues_second_job_and_transitions_through_completion() {
        let backend = Arc::new(MockDepotBackend::new());
        let emitter = Arc::new(RecordingEmitter::new());

        let first_gate = Arc::new(Notify::new());
        let first_gate_clone = Arc::clone(&first_gate);

        backend.push_script(move |_req, tx, _cancel| async move {
            let _ = tx
                .send(ProgressEvent::DepotStarted {
                    depot_id: 481,
                    manifest_gid: 3183503801510301321,
                    files_total: 2,
                    bytes_total: 1000,
                })
                .await;
            let _ = tx
                .send(ProgressEvent::ChunkCompleted {
                    depot_id: 481,
                    path: PathBuf::from("game.exe"),
                    file_bytes_completed: 500,
                    file_size: 1000,
                    downloaded_increment: 250,
                    uncompressed_increment: 500,
                    total_downloaded: 250,
                    total_uncompressed: 500,
                })
                .await;
            first_gate_clone.notified().await;
            let report = DownloadReport {
                app_id: 480,
                depots: vec![DepotReport {
                    depot_id: Some(481),
                    manifest_gid: Some(3183503801510301321),
                    files: 2,
                    bytes_total: 1000,
                    downloaded_bytes: 500,
                    error: None,
                }],
                downloaded_bytes: 500,
                uncompressed_bytes: 1000,
                duration: Duration::from_millis(20),
            };
            let _ = tx
                .send(ProgressEvent::Finished {
                    report: report.clone(),
                })
                .await;
            Ok(report)
        });

        backend.push_script(|_req, tx, _cancel| async move {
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
            .enqueue_download(spacewar_input("/tmp/sw1"))
            .await
            .expect("enqueue 1");
        let job2 = manager
            .enqueue_download(spacewar_input("/tmp/sw2"))
            .await
            .expect("enqueue 2");

        // While job1 is paused on gate, job1 is active and job2 stays queued.
        let mid_snap = wait_until(&manager, |s| {
            s.jobs.len() == 2
                && s.active_job_id.as_deref() == Some(job1.job_id.as_str())
                && s.jobs[0].bytes_completed == 500
        })
        .await;
        assert_eq!(mid_snap.jobs[0].status, JobStatus::Downloading);
        assert_eq!(mid_snap.jobs[1].status, JobStatus::Queued);
        assert_eq!(backend.started_count(), 1);

        // Release job1 -> job1 completes and job2 runs & completes sequentially.
        first_gate.notify_one();

        let done_snap = wait_until(&manager, |s| {
            s.active_job_id.is_none()
                && s.jobs.iter().all(|j| j.status == JobStatus::Completed)
        })
        .await;
        assert_eq!(done_snap.jobs[0].status, JobStatus::Completed);
        assert_eq!(done_snap.jobs[0].percent, 100.0);
        assert_eq!(done_snap.jobs[1].job_id, job2.job_id);
        assert_eq!(done_snap.jobs[1].status, JobStatus::Completed);
        assert_eq!(done_snap.jobs[1].percent, 100.0);
        assert_eq!(backend.started_count(), 2);
        assert!(emitter.latest().await.is_some());

        // Unknown job_id lookup must fail.
        assert!(manager.get_output_dir("nonexistent").await.is_err());
        assert_eq!(
            manager.get_output_dir(&job1.job_id).await.unwrap(),
            PathBuf::from("/tmp/sw1")
                .join("Spacewar")
                .to_string_lossy()
        );
    }

    #[tokio::test]
    async fn cancels_active_and_queued_jobs_and_supports_retry_and_dismiss() {
        let backend = Arc::new(MockDepotBackend::new());
        let emitter = Arc::new(NoopEmitter);

        // Script 1 waits for cancellation token.
        backend.push_script(|_req, tx, cancel| async move {
            let _ = tx
                .send(ProgressEvent::DepotStarted {
                    depot_id: 481,
                    manifest_gid: 3183503801510301321,
                    files_total: 2,
                    bytes_total: 1000,
                })
                .await;
            cancel.cancelled().await;
            Err(DownloaderError::Cancelled)
        });

        // Script 2 (after retry of job1) succeeds.
        backend.push_script(|_req, tx, _cancel| async move {
            let report = DownloadReport {
                app_id: 480,
                depots: vec![DepotReport {
                    depot_id: Some(481),
                    manifest_gid: Some(3183503801510301321),
                    files: 2,
                    bytes_total: 1000,
                    downloaded_bytes: 100,
                    error: None,
                }],
                downloaded_bytes: 100,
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

        let manager = DownloadManager::new(backend, emitter);
        let job1 = manager
            .enqueue_download(spacewar_input("/tmp/sw1"))
            .await
            .expect("job1");
        let job2 = manager
            .enqueue_download(spacewar_input("/tmp/sw2"))
            .await
            .expect("job2");

        // Cancel queued job2 immediately.
        manager
            .cancel_download(&job2.job_id)
            .await
            .expect("cancel queued");
        let snap = manager.snapshot().await;
        assert_eq!(snap.jobs[1].status, JobStatus::Cancelled);

        // Cancel active job1.
        manager
            .cancel_download(&job1.job_id)
            .await
            .expect("cancel active");
        let snap = wait_until(&manager, |s| {
            s.active_job_id.is_none() && s.jobs[0].status == JobStatus::Cancelled
        })
        .await;
        assert_eq!(snap.jobs[0].status, JobStatus::Cancelled);
        assert_eq!(snap.jobs[0].speed_bytes_per_sec, 0.0);

        // Cannot dismiss active? Both are cancelled now, retry job1 -> completes.
        let retried = manager.retry_download(&job1.job_id).await.expect("retry");
        assert!(matches!(
            retried.status,
            JobStatus::Queued | JobStatus::Downloading | JobStatus::Completed
        ));

        let snap = wait_until(&manager, |s| {
            s.active_job_id.is_none() && s.jobs[0].status == JobStatus::Completed
        })
        .await;
        assert_eq!(snap.jobs[0].status, JobStatus::Completed);

        // Dismiss both terminal jobs.
        manager.dismiss_download(&job1.job_id).await.expect("dismiss 1");
        manager.dismiss_download(&job2.job_id).await.expect("dismiss 2");
        assert!(manager.snapshot().await.jobs.is_empty());
    }

    #[tokio::test]
    async fn reports_partial_depot_failure_as_failed_job() {
        let backend = Arc::new(MockDepotBackend::new());
        let emitter = Arc::new(NoopEmitter);

        backend.push_script(|_req, tx, _cancel| async move {
            let _ = tx
                .send(ProgressEvent::DepotFailed {
                    depot_id: Some(481),
                    error: "CDN returned HTTP 404".to_owned(),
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
                    error: Some("CDN returned HTTP 404".to_owned()),
                }],
                downloaded_bytes: 0,
                uncompressed_bytes: 0,
                duration: Duration::from_millis(5),
            };
            let _ = tx
                .send(ProgressEvent::Finished {
                    report: report.clone(),
                })
                .await;
            Ok(report)
        });

        let manager = DownloadManager::new(backend, emitter);
        let job = manager
            .enqueue_download(spacewar_input("/tmp/sw_fail"))
            .await
            .expect("enqueue");

        let snap = wait_until(&manager, |s| {
            s.active_job_id.is_none() && s.jobs[0].status == JobStatus::Failed
        })
        .await;

        assert_eq!(snap.jobs[0].job_id, job.job_id);
        assert_eq!(snap.jobs[0].depots[0].status, DepotStatus::Failed);
        assert!(snap.jobs[0]
            .error
            .as_deref()
            .unwrap_or_default()
            .contains("404"));
    }
}
