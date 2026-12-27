import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type {
  DownloadJobSnapshot,
  DownloadsSnapshot,
  DragStatePayload,
  KeyValidationResult,
  ParsedManifestSummary,
  PickedManifestItem,
  PlatformInfo,
  SemaverIpc,
  StartDownloadInput,
} from "./types.js";

export const DOWNLOADS_UPDATED_EVENT = "downloads://updated";
export const DRAG_STATE_EVENT = "semaver://drag-state";
export const FILES_DROPPED_EVENT = "semaver://files-dropped";

export function toByteArray(bytes: Uint8Array | ArrayBuffer): number[] {
  if (bytes instanceof Uint8Array) {
    return Array.from(bytes);
  }
  return Array.from(new Uint8Array(bytes));
}

export function createTauriIpc(): SemaverIpc {
  return {
    getPlatformInfo(): Promise<PlatformInfo> {
      return invoke<PlatformInfo>("get_platform_info");
    },

    pickDownloadDir(initialDir?: string | null): Promise<string | null> {
      return invoke<string | null>("pick_download_dir", {
        initialDir: initialDir ?? null,
      });
    },

    pickManifestFiles(): Promise<PickedManifestItem[]> {
      return invoke<PickedManifestItem[]>("pick_manifest_files");
    },

    parseManifest(fileName: string, bytes: Uint8Array): Promise<ParsedManifestSummary> {
      return invoke<ParsedManifestSummary>("parse_manifest", {
        fileName,
        bytes: toByteArray(bytes),
      });
    },

    validateDepotKey(key: string): Promise<KeyValidationResult> {
      return invoke<KeyValidationResult>("validate_depot_key", { key });
    },

    startDownload(input: StartDownloadInput): Promise<DownloadJobSnapshot> {
      return invoke<DownloadJobSnapshot>("start_download", { input });
    },

    cancelDownload(jobId: string): Promise<void> {
      return invoke<void>("cancel_download", { jobId });
    },

    retryDownload(jobId: string): Promise<DownloadJobSnapshot> {
      return invoke<DownloadJobSnapshot>("retry_download", { jobId });
    },

    dismissDownload(jobId: string): Promise<void> {
      return invoke<void>("dismiss_download", { jobId });
    },

    getDownloadsSnapshot(): Promise<DownloadsSnapshot> {
      return invoke<DownloadsSnapshot>("get_downloads_snapshot");
    },

    openDownloadDir(jobId: string): Promise<void> {
      return invoke<void>("open_download_dir", { jobId });
    },

    async onDownloadsUpdated(
      handler: (snapshot: DownloadsSnapshot) => void,
    ): Promise<() => void> {
      const unlisten = await listen<DownloadsSnapshot>(
        DOWNLOADS_UPDATED_EVENT,
        (event) => {
          handler(event.payload);
        },
      );
      return unlisten;
    },

    async onDragState(
      handler: (payload: DragStatePayload) => void,
    ): Promise<() => void> {
      const unlisten = await listen<DragStatePayload>(
        DRAG_STATE_EVENT,
        (event) => {
          handler(event.payload);
        },
      );
      return unlisten;
    },

    async onFilesDropped(
      handler: (items: PickedManifestItem[]) => void,
    ): Promise<() => void> {
      const unlisten = await listen<PickedManifestItem[]>(
        FILES_DROPPED_EVENT,
        (event) => {
          handler(event.payload);
        },
      );
      return unlisten;
    },
  };
}

let activeIpc: SemaverIpc = createTauriIpc();

export function getIpc(): SemaverIpc {
  return activeIpc;
}

export function setIpcForTesting(customIpc: SemaverIpc): void {
  activeIpc = customIpc;
}

export function resetIpc(): void {
  activeIpc = createTauriIpc();
}
