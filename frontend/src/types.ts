export type PlatformName = "linux" | "windows" | "macos" | "android" | "other";

export interface PlatformInfo {
  platform: PlatformName;
  defaultDownloadDir: string;
  canPickDir: boolean;
  canPickFiles?: boolean;
  canOpenDir: boolean;
}

export interface PickedManifestItem {
  fileName: string;
  bytes: number[];
  summary: ParsedManifestSummary | null;
  error: string | null;
}

export interface DragStatePayload {
  dragging: boolean;
}

export interface ParsedManifestSummary {
  fileName: string;
  depotId: number;
  manifestGid: string;
  creationUnix: number;
  filenamesEncrypted: boolean;
  filesCount: number;
  totalSizeUncompressed: number;
  totalSizeCompressed: number;
}

export interface KeyValidationResult {
  valid: boolean;
  normalized: string | null;
  error: string | null;
}

export interface DepotDownloadInput {
  fileName: string;
  manifestBytes: number[];
  depotKey: string;
}

export interface StartDownloadInput {
  appId: number;
  gameTitle: string;
  headerImageUrl: string | null;
  outputDir: string;
  maxDownloads: number | null;
  depots: DepotDownloadInput[];
}

export type JobStatus =
  | "queued"
  | "verifying"
  | "downloading"
  | "completed"
  | "failed"
  | "cancelled";

export type DepotStatus =
  | "queued"
  | "verifying"
  | "downloading"
  | "completed"
  | "failed";

export interface DepotProgressSnapshot {
  depotId: number;
  manifestGid: string;
  fileName: string;
  status: DepotStatus;
  filesTotal: number;
  bytesTotal: number;
  bytesCompleted: number;
  downloadedBytes: number;
  error: string | null;
}

export interface DownloadJobSnapshot {
  jobId: string;
  appId: number;
  gameTitle: string;
  headerImageUrl: string | null;
  outputDir: string;
  status: JobStatus;
  bytesTotal: number;
  bytesCompleted: number;
  downloadedBytes: number;
  percent: number;
  speedBytesPerSec: number;
  depots: DepotProgressSnapshot[];
  error: string | null;
  createdAtMs: number;
}

export interface DownloadsSnapshot {
  activeJobId: string | null;
  jobs: DownloadJobSnapshot[];
}

export interface SteamAppMetadata {
  appId: number;
  gameTitle: string;
  headerImageUrl: string | null;
}

export interface ManifestEntry {
  id: string;
  summary: ParsedManifestSummary;
  bytes: Uint8Array;
  depotKey: string;
}

export interface SemaverIpc {
  getPlatformInfo(): Promise<PlatformInfo>;
  pickDownloadDir(initialDir?: string | null): Promise<string | null>;
  pickManifestFiles?(): Promise<PickedManifestItem[]>;
  parseManifest(fileName: string, bytes: Uint8Array): Promise<ParsedManifestSummary>;
  validateDepotKey(key: string): Promise<KeyValidationResult>;
  startDownload(input: StartDownloadInput): Promise<DownloadJobSnapshot>;
  cancelDownload(jobId: string): Promise<void>;
  retryDownload(jobId: string): Promise<DownloadJobSnapshot>;
  dismissDownload(jobId: string): Promise<void>;
  getDownloadsSnapshot(): Promise<DownloadsSnapshot>;
  openDownloadDir(jobId: string): Promise<void>;
  onDownloadsUpdated(handler: (snapshot: DownloadsSnapshot) => void): Promise<() => void>;
  onDragState?(handler: (payload: DragStatePayload) => void): Promise<() => void>;
  onFilesDropped?(handler: (items: PickedManifestItem[]) => void): Promise<() => void>;
}
