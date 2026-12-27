// @vitest-environment jsdom
// @vitest-environment-options { "url": "https://store.steampowered.com/agecheck/app/480/" }
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SemaverAppOverlay } from "../src/components/app-overlay.js";
import { SEMAVER_OVERLAY_TAG } from "../src/components/app-overlay.js";
import { SEMAVER_CARD_TAG, type SemaverDownloadCard } from "../src/components/download-card.js";
import { SEMAVER_MODAL_TAG, type SemaverDownloadModal } from "../src/components/download-modal.js";
import {
  SEMAVER_DRAWER_TAG,
  type SemaverDownloadsDrawer,
} from "../src/components/downloads-drawer.js";
import { SEMAVER_STATUS_BAR_TAG, type SemaverStatusBar } from "../src/components/status-bar.js";
import { resetIpc, setIpcForTesting } from "../src/ipc.js";
import type {
  DownloadJobSnapshot,
  DownloadsSnapshot,
  ParsedManifestSummary,
  PlatformInfo,
  SemaverIpc,
  StartDownloadInput,
} from "../src/types.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const desktopHtml = readFileSync(path.join(__dirname, "fixtures", "desktop-app-480.html"), "utf8");
const sampleManifestBytes = new Uint8Array([0xd0, 0x17, 0xf6, 0x71, 0x04, 0x00, 0x00, 0x00, 1, 2, 3, 4]);
const sampleKeyRaw = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff\n";
const sampleKeyTrimmed = sampleKeyRaw.trim().toLowerCase();

function makeMockFile(name: string, bytes: Uint8Array): File {
  const copy = new Uint8Array(bytes);
  const file = new File([copy], name, { type: "application/octet-stream" });
  if (typeof file.arrayBuffer !== "function") {
    Object.defineProperty(file, "arrayBuffer", {
      value: async () => copy.buffer.slice(0),
    });
  }
  return file;
}

function makeSnapshotJob(overrides: Partial<DownloadJobSnapshot> = {}): DownloadJobSnapshot {
  return {
    jobId: "job-480",
    appId: 480,
    gameTitle: "Spacewar",
    headerImageUrl:
      "https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/480/header.jpg",
    outputDir: "/home/user/Downloads/Semaver",
    status: "downloading",
    bytesTotal: 200 * 1024 * 1024,
    bytesCompleted: 100 * 1024 * 1024,
    downloadedBytes: 60 * 1024 * 1024,
    percent: 50,
    speedBytesPerSec: 10 * 1024 * 1024,
    depots: [
      {
        depotId: 481,
        manifestGid: "3183503801510301321",
        fileName: "depot_481.manifest",
        status: "downloading",
        filesTotal: 15,
        bytesTotal: 200 * 1024 * 1024,
        bytesCompleted: 100 * 1024 * 1024,
        downloadedBytes: 60 * 1024 * 1024,
        error: null,
      },
    ],
    error: null,
    createdAtMs: 1700000000000,
    ...overrides,
  };
}

describe("Semaver end-to-end black-box acceptance", () => {
  let emitDownloads: ((snapshot: DownloadsSnapshot) => void) | null = null;
  let platformInfo: PlatformInfo;

  let startDownloadSpy: ReturnType<typeof vi.fn>;
  let cancelDownloadSpy: ReturnType<typeof vi.fn>;
  let retryDownloadSpy: ReturnType<typeof vi.fn>;
  let dismissDownloadSpy: ReturnType<typeof vi.fn>;
  let openDownloadDirSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    delete window.__SEMAVER_MOUNTED__;
    document.head.innerHTML = "";
    document.body.innerHTML = "";
    emitDownloads = null;

    platformInfo = {
      platform: "linux",
      defaultDownloadDir: "/home/user/Downloads/Semaver",
      canPickDir: true,
      canOpenDir: true,
    };

    startDownloadSpy = vi.fn(async (input: StartDownloadInput): Promise<DownloadJobSnapshot> => {
      return makeSnapshotJob({
        status: "queued",
        percent: 0,
        bytesCompleted: 0,
        downloadedBytes: 0,
        speedBytesPerSec: 0,
        outputDir: input.outputDir,
      });
    });
    cancelDownloadSpy = vi.fn(async () => {});
    retryDownloadSpy = vi.fn(async () => makeSnapshotJob({ status: "queued", percent: 0 }));
    dismissDownloadSpy = vi.fn(async () => {});
    openDownloadDirSpy = vi.fn(async () => {});

    const ipc: SemaverIpc = {
      getPlatformInfo: async () => platformInfo,
      pickDownloadDir: async () => "/games/Steam/Spacewar",
      parseManifest: async (fileName: string, bytes: Uint8Array): Promise<ParsedManifestSummary> => {
        if (bytes.length === 0 || fileName.includes("invalid")) {
          throw new Error("corrupt depot manifest");
        }
        if (fileName.includes("482")) {
          return {
            fileName,
            depotId: 482,
            manifestGid: "9124639090373514581",
            creationUnix: 1700000100,
            filenamesEncrypted: false,
            filesCount: 8,
            totalSizeUncompressed: 50 * 1024 * 1024,
            totalSizeCompressed: 25 * 1024 * 1024,
          };
        }
        return {
          fileName,
          depotId: 481,
          manifestGid: "3183503801510301321",
          creationUnix: 1700000000,
          filenamesEncrypted: false,
          filesCount: 15,
          totalSizeUncompressed: 150 * 1024 * 1024,
          totalSizeCompressed: 75 * 1024 * 1024,
        };
      },
      validateDepotKey: async (key: string) => ({
        valid: /^[0-9a-fA-F]{64}$/.test(key.trim()),
        normalized: key.trim().toLowerCase(),
        error: null,
      }),
      startDownload: startDownloadSpy,
      cancelDownload: cancelDownloadSpy,
      retryDownload: retryDownloadSpy,
      dismissDownload: dismissDownloadSpy,
      getDownloadsSnapshot: async () => ({ activeJobId: null, jobs: [] }),
      openDownloadDir: openDownloadDirSpy,
      onDownloadsUpdated: async (handler) => {
        emitDownloads = handler;
        return () => {
          emitDownloads = null;
        };
      },
    };
    setIpcForTesting(ipc);
  });

  afterEach(() => {
    delete window.__SEMAVER_MOUNTED__;
    document.head.innerHTML = "";
    document.body.innerHTML = "";
    resetIpc();
    vi.restoreAllMocks();
  });

  it("runs full Steam DOM -> 2-step modal -> IPC -> status bar & drawer -> navigation cleanup flow", async () => {
    // 1. Bootstrap entrypoint on /agecheck/app/480/ -> must NOT inject <semaver-download-card>
    document.documentElement.innerHTML = desktopHtml;
    window.history.replaceState(null, "", "https://store.steampowered.com/agecheck/app/480/");

    const { mountSemaver } = await import("../src/index.js");
    expect(window.__SEMAVER_MOUNTED__).toBe(true);
    // Idempotency guard: second mountSemaver returns null
    expect(mountSemaver(window, document)).toBeNull();

    const overlay = document.querySelector<SemaverAppOverlay>(SEMAVER_OVERLAY_TAG)!;
    expect(overlay).not.toBeNull();
    expect(document.querySelector(SEMAVER_CARD_TAG)).toBeNull();

    const purchaseWrapper = document.querySelector<HTMLElement>(
      ".game_area_purchase_game_wrapper:not(.dynamic_bundle_description)",
    )!;
    expect(purchaseWrapper.hasAttribute("data-semaver-hidden")).toBe(false);

    // 2. Navigate to /app/480/Spacewar/ -> card inserted directly above original purchase card without hiding it
    window.history.pushState(null, "", "https://store.steampowered.com/app/480/Spacewar/");
    await vi.waitFor(() => {
      expect(document.querySelector(SEMAVER_CARD_TAG)).not.toBeNull();
    });

    const card = document.querySelector<SemaverDownloadCard>(SEMAVER_CARD_TAG)!;
    expect(card.metadata).toEqual({
      appId: 480,
      gameTitle: "Spacewar",
      headerImageUrl:
        "https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/480/header.jpg",
    });
    expect(card.nextElementSibling).toBe(purchaseWrapper);
    expect(purchaseWrapper.hasAttribute("data-semaver-hidden")).toBe(false);
    expect(purchaseWrapper.style.display).not.toBe("none");

    // 3. Click Download button in card Shadow DOM -> opens modal <dialog>
    await vi.waitFor(() => {
      expect(emitDownloads).not.toBeNull();
    });
    card.shadowRoot!.querySelector<HTMLButtonElement>('[data-role="download-btn"]')!.click();

    const modal = overlay.shadowRoot!.querySelector<SemaverDownloadModal>(SEMAVER_MODAL_TAG)!;
    const modalShadow = modal.shadowRoot!;
    const dialog = modalShadow.querySelector("dialog")!;
    expect(dialog).not.toBeNull();
    expect(modal.isOpen).toBe(true);

    // Step 1: invalid manifest error, duplicate depot_id error, add multiple, remove one
    const nextBtn = modalShadow.querySelector<HTMLButtonElement>('[data-role="next-btn"]')!;
    const errorBanner = modalShadow.querySelector<HTMLElement>('[data-role="error-banner"]')!;
    expect(nextBtn.disabled).toBe(true);

    await modal.addFiles([makeMockFile("invalid.manifest", new Uint8Array([1, 2, 3]))]);
    expect(errorBanner.hidden).toBe(false);
    expect(errorBanner.textContent).toContain("invalid.manifest");
    expect(nextBtn.disabled).toBe(true);

    await modal.addFiles([
      makeMockFile("depot_481.manifest", sampleManifestBytes),
      makeMockFile("depot_481_dup.manifest", sampleManifestBytes),
    ]);
    expect(modal.manifestEntries).toHaveLength(1);
    expect(errorBanner.hidden).toBe(false);
    expect(errorBanner.textContent).toContain("Duplicate Depot ID 481");

    const depot482Bytes = new Uint8Array([9, 8, 7, 6]);
    const depot483Bytes = new Uint8Array([5, 4, 3, 2]);
    // Add depot 482 and a removable extra copy? Wait: depot482 & 481 are distinct; let's remove 481 or 482
    await modal.addFiles([makeMockFile("depot_482.manifest", depot482Bytes)]);
    expect(modal.manifestEntries).toHaveLength(2);

    // Remove depot 482, then re-add to ensure remove works and we still exercise multi-depot Step 2
    const removeButtons = modalShadow.querySelectorAll<HTMLButtonElement>(".manifest-row button");
    expect(removeButtons).toHaveLength(2);
    removeButtons[1]!.click();
    expect(modal.manifestEntries).toHaveLength(1);

    await modal.addFiles([makeMockFile("depot_482_readded.manifest", depot483Bytes)]);
    expect(modal.manifestEntries).toHaveLength(2);

    nextBtn.click();
    expect(modal.currentStep).toBe(2);

    // Step 2: desktop Browse visible, Download disabled until all rows have valid 64-hex keys
    const submitBtn = modalShadow.querySelector<HTMLButtonElement>('[data-role="submit-btn"]')!;
    const browseBtn = modalShadow.querySelector<HTMLButtonElement>('[data-role="browse-dir-btn"]')!;
    expect(browseBtn.hidden).toBe(false);
    expect(submitBtn.disabled).toBe(true);

    const keyInputs = modalShadow.querySelectorAll<HTMLInputElement>(".depot-key-row input");
    expect(keyInputs).toHaveLength(2);

    // Invalid key keeps Download disabled
    keyInputs[0]!.value = "short-bad-key";
    keyInputs[0]!.dispatchEvent(new Event("input", { bubbles: true }));
    expect(submitBtn.disabled).toBe(true);

    // Valid key (with uppercase + trailing newline) on row 0; row 1 empty -> still disabled
    keyInputs[0]!.value = ` ${sampleKeyRaw.toUpperCase()}\n`;
    keyInputs[0]!.dispatchEvent(new Event("input", { bubbles: true }));
    expect(submitBtn.disabled).toBe(true);

    // Valid key on row 1 -> Download becomes enabled
    keyInputs[1]!.value = sampleKeyTrimmed;
    keyInputs[1]!.dispatchEvent(new Event("input", { bubbles: true }));
    expect(submitBtn.disabled).toBe(false);

    // Submit start_download -> sends Array byte payloads and closes modal
    submitBtn.click();
    await vi.waitFor(() => {
      expect(startDownloadSpy).toHaveBeenCalledTimes(1);
    });

    const submittedInput = startDownloadSpy.mock.calls[0]?.[0] as StartDownloadInput;
    expect(submittedInput.appId).toBe(480);
    expect(submittedInput.gameTitle).toBe("Spacewar");
    expect(submittedInput.depots).toHaveLength(2);
    expect(Array.isArray(submittedInput.depots[0]?.manifestBytes)).toBe(true);
    expect(submittedInput.depots[0]?.manifestBytes.length).toBe(sampleManifestBytes.length);
    expect(submittedInput.depots[0]?.depotKey).toBe(sampleKeyTrimmed);
    expect(Array.isArray(submittedInput.depots[1]?.manifestBytes)).toBe(true);
    expect(submittedInput.depots[1]?.manifestBytes).toEqual([5, 4, 3, 2]);
    expect(modal.isOpen).toBe(false);

    // 4. Status bar & drawer react to downloads://updated snapshots (active -> cancel -> retry -> verify -> desktop vs Android)
    const statusBar = overlay.shadowRoot!.querySelector<SemaverStatusBar>(SEMAVER_STATUS_BAR_TAG)!;
    const barShadow = statusBar.shadowRoot!;
    const drawer = overlay.shadowRoot!.querySelector<SemaverDownloadsDrawer>(SEMAVER_DRAWER_TAG)!;
    const drawerShadow = drawer.shadowRoot!;

    emitDownloads?.({
      activeJobId: "job-480",
      jobs: [makeSnapshotJob()],
    });

    expect(barShadow.querySelector('[data-role="title"]')?.textContent).toBe("Spacewar");
    expect(barShadow.querySelector('[data-role="percent"]')?.textContent).toBe("50.0%");
    expect(barShadow.querySelector('[data-role="speed"]')?.textContent).toBe("10.00 MB/s");

    // Open drawer & click Cancel on active job
    barShadow.querySelector<HTMLButtonElement>('[data-role="trigger"]')!.click();
    expect(drawer.isOpen).toBe(true);
    drawerShadow.querySelector<HTMLButtonElement>('[data-job-id="job-480"] button')!.click();
    expect(cancelDownloadSpy).toHaveBeenCalledWith("job-480");

    // Emit cancelled job -> Retry
    emitDownloads?.({
      activeJobId: null,
      jobs: [makeSnapshotJob({ status: "cancelled", speedBytesPerSec: 0 })],
    });
    const retryBtn = Array.from(
      drawerShadow.querySelectorAll<HTMLButtonElement>('[data-job-id="job-480"] button'),
    ).find((b) => b.textContent === "Retry");
    expect(retryBtn).toBeDefined();
    retryBtn!.click();
    expect(retryDownloadSpy).toHaveBeenCalledWith("job-480");

    // Emit completed job -> Verify Files + Open Folder on desktop
    emitDownloads?.({
      activeJobId: null,
      jobs: [
        makeSnapshotJob({
          status: "completed",
          percent: 100,
          bytesCompleted: 200 * 1024 * 1024,
          speedBytesPerSec: 0,
        }),
      ],
    });
    const desktopBtns = Array.from(
      drawerShadow.querySelectorAll<HTMLButtonElement>('[data-job-id="job-480"] button'),
    ).map((b) => b.textContent);
    expect(desktopBtns).toEqual(["Verify Files", "Open Folder", "Dismiss"]);

    drawerShadow
      .querySelectorAll<HTMLButtonElement>('[data-job-id="job-480"] button')[0]!
      .click();
    expect(retryDownloadSpy).toHaveBeenCalledTimes(2);

    drawerShadow
      .querySelectorAll<HTMLButtonElement>('[data-job-id="job-480"] button')[1]!
      .click();
    expect(openDownloadDirSpy).toHaveBeenCalledWith("job-480");

    // Android platform visibility: hides Open Folder in drawer and hides Browse in modal
    const androidPlatform: PlatformInfo = {
      platform: "android",
      defaultDownloadDir: "/storage/emulated/0/Download/Semaver",
      canPickDir: false,
      canOpenDir: false,
    };
    drawer.platformInfo = androidPlatform;
    const androidBtns = Array.from(
      drawerShadow.querySelectorAll<HTMLButtonElement>('[data-job-id="job-480"] button'),
    ).map((b) => b.textContent);
    expect(androidBtns).toEqual(["Verify Files", "Dismiss"]);

    drawer.close();
    modal.open(card.metadata, androidPlatform);
    expect(modalShadow.querySelector<HTMLButtonElement>('[data-role="browse-dir-btn"]')!.hidden).toBe(
      true,
    );
    expect(
      modalShadow.querySelector<HTMLElement>('[data-role="android-dir-badge"]')!.hidden,
    ).toBe(false);
    modal.close();

    // 5. Navigate away from /app/480/Spacewar/ to / -> removes injected card cleanly
    window.history.pushState(null, "", "https://store.steampowered.com/");
    await vi.waitFor(() => {
      expect(document.querySelector(SEMAVER_CARD_TAG)).toBeNull();
    });
    expect(purchaseWrapper.style.display).toBe("");
  });
});
