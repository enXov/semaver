import { getIpc } from "../ipc.js";
import type { DownloadsSnapshot, PlatformInfo, SteamAppMetadata } from "../types.js";
import {
  registerDownloadModal,
  SEMAVER_MODAL_TAG,
  type SemaverDownloadModal,
} from "./download-modal.js";
import {
  registerDownloadsDrawer,
  SEMAVER_DRAWER_TAG,
  type SemaverDownloadsDrawer,
} from "./downloads-drawer.js";
import {
  registerStatusBar,
  SEMAVER_STATUS_BAR_TAG,
  type SemaverStatusBar,
} from "./status-bar.js";

export const SEMAVER_OVERLAY_TAG = "semaver-app-overlay";

export class SemaverAppOverlay extends HTMLElement {
  #modal: SemaverDownloadModal;
  #statusBar: SemaverStatusBar;
  #drawer: SemaverDownloadsDrawer;
  #platformInfo: PlatformInfo = {
    platform: "linux",
    defaultDownloadDir: "",
    canPickDir: true,
    canPickFiles: true,
    canOpenDir: true,
  };
  #unlisteners: Array<() => void> = [];
  #initialized = false;

  constructor() {
    super();
    registerDownloadModal();
    registerStatusBar();
    registerDownloadsDrawer();

    const shadow = this.attachShadow({ mode: "open" });
    this.#modal = document.createElement(SEMAVER_MODAL_TAG) as SemaverDownloadModal;
    this.#statusBar = document.createElement(SEMAVER_STATUS_BAR_TAG) as SemaverStatusBar;
    this.#drawer = document.createElement(SEMAVER_DRAWER_TAG) as SemaverDownloadsDrawer;

    shadow.append(this.#statusBar, this.#modal, this.#drawer);

    this.#statusBar.addEventListener("semaver:toggle-drawer", () => {
      this.#drawer.toggle();
      this.#statusBar.drawerOpen = this.#drawer.isOpen;
    });

    this.#drawer.addEventListener("semaver:drawer-closed", () => {
      this.#statusBar.drawerOpen = false;
    });

    this.#modal.addEventListener("semaver:download-started", () => {
      void this.refreshSnapshot();
    });
  }

  connectedCallback(): void {
    if (!this.#initialized) {
      this.#initialized = true;
      void this.#bootstrap();
    }
  }

  disconnectedCallback(): void {
    for (const unlisten of this.#unlisteners) {
      unlisten();
    }
    this.#unlisteners = [];
    this.#initialized = false;
  }

  openModal(metadata: SteamAppMetadata): void {
    this.#modal.open(metadata, this.#platformInfo);
  }

  async refreshSnapshot(): Promise<void> {
    try {
      const snapshot = await getIpc().getDownloadsSnapshot();
      this.#applySnapshot(snapshot);
    } catch {
      // Ignore transient snapshot fetch errors outside Tauri runtime
    }
  }

  async #bootstrap(): Promise<void> {
    const ipc = getIpc();
    try {
      const info = await ipc.getPlatformInfo();
      this.#platformInfo = info;
      this.#modal.platformInfo = info;
      this.#drawer.platformInfo = info;
    } catch {
      // Keep defaults if invoked before backend ready
    }

    await this.refreshSnapshot();

    try {
      const unlistenDownloads = await ipc.onDownloadsUpdated((snapshot) => {
        this.#applySnapshot(snapshot);
      });
      this.#unlisteners.push(unlistenDownloads);
    } catch {
      // Ignore if Tauri event listener is unavailable
    }

    if (typeof ipc.onDragState === "function") {
      try {
        const unlistenDrag = await ipc.onDragState((payload) => {
          this.#modal.setNativeDragOver(payload.dragging);
        });
        this.#unlisteners.push(unlistenDrag);
      } catch {
        // Ignore if native drag-state event listener is unavailable
      }
    }

    if (typeof ipc.onFilesDropped === "function") {
      try {
        const unlistenDrop = await ipc.onFilesDropped((items) => {
          if (this.#modal.isOpen && this.#modal.currentStep === 1) {
            this.#modal.addPickedManifests(items);
          }
        });
        this.#unlisteners.push(unlistenDrop);
      } catch {
        // Ignore if native files-dropped event listener is unavailable
      }
    }
  }

  #applySnapshot(snapshot: DownloadsSnapshot): void {
    this.#statusBar.snapshot = snapshot;
    this.#drawer.snapshot = snapshot;
  }
}

export function registerAppOverlay(): void {
  if (typeof customElements !== "undefined" && !customElements.get(SEMAVER_OVERLAY_TAG)) {
    customElements.define(SEMAVER_OVERLAY_TAG, SemaverAppOverlay);
  }
}
