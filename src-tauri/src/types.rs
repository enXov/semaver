use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PlatformInfo {
    pub platform: String,
    pub default_download_dir: String,
    pub can_pick_dir: bool,
    pub can_pick_files: bool,
    pub can_open_dir: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PickedManifestItem {
    pub file_name: String,
    pub bytes: Vec<u8>,
    pub summary: Option<ParsedManifestSummary>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DragStatePayload {
    pub dragging: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ParsedManifestSummary {
    pub file_name: String,
    pub depot_id: u32,
    pub manifest_gid: String,
    pub creation_unix: u32,
    pub filenames_encrypted: bool,
    pub files_count: usize,
    pub total_size_uncompressed: u64,
    pub total_size_compressed: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct KeyValidationResult {
    pub valid: bool,
    pub normalized: Option<String>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DepotDownloadInput {
    pub file_name: String,
    pub manifest_bytes: Vec<u8>,
    pub depot_key: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartDownloadInput {
    pub app_id: u32,
    pub game_title: String,
    pub header_image_url: Option<String>,
    pub output_dir: String,
    pub max_downloads: Option<usize>,
    pub depots: Vec<DepotDownloadInput>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum JobStatus {
    Queued,
    Verifying,
    Downloading,
    Completed,
    Failed,
    Cancelled,
}

impl JobStatus {
    #[must_use]
    pub fn is_terminal(self) -> bool {
        matches!(self, Self::Completed | Self::Failed | Self::Cancelled)
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum DepotStatus {
    Queued,
    Verifying,
    Downloading,
    Completed,
    Failed,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DepotProgressSnapshot {
    pub depot_id: u32,
    pub manifest_gid: String,
    pub file_name: String,
    pub status: DepotStatus,
    pub files_total: usize,
    pub bytes_total: u64,
    pub bytes_completed: u64,
    pub downloaded_bytes: u64,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DownloadJobSnapshot {
    pub job_id: String,
    pub app_id: u32,
    pub game_title: String,
    pub header_image_url: Option<String>,
    pub output_dir: String,
    pub status: JobStatus,
    pub bytes_total: u64,
    pub bytes_completed: u64,
    pub downloaded_bytes: u64,
    pub percent: f64,
    pub speed_bytes_per_sec: f64,
    pub depots: Vec<DepotProgressSnapshot>,
    pub error: Option<String>,
    pub created_at_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DownloadsSnapshot {
    pub active_job_id: Option<String>,
    pub jobs: Vec<DownloadJobSnapshot>,
}
