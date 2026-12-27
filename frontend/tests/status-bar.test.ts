// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  registerAppOverlay,
  SEMAVER_OVERLAY_TAG,
  type SemaverAppOverlay,
} from "../src/components/app-overlay.js";
import { SEMAVER_DRAWER_TAG, type SemaverDownloadsDrawer } from "../src/components/downloads-drawer.js";
import { SEMAVER_STATUS_BAR_TAG, type SemaverStatusBar } from "../src/components/status-bar.js";
import { resetIpc, setIpcForTesting } from "../src/ipc.js";
import type { DownloadJobSnapshot, DownloadsSnapshot, PlatformInfo, SemaverIpc } from "../src/types.js";

function makeJob(overrides: Partial<DownloadJobSnapshot> = {}): DownloadJobSnapshot {
  return {
    jobId: "job-active",
    appId: 480,
    gameTitle: "Spacewar",
    headerImageUrl: null,
    outputDir: "/home/user/Downloads/Semaver/Spacewar",
    status: "downloading",
    bytesTotal: 100 * 1024 * 1024,
    bytesCompleted: 50 * 1024 * 1024,
    downloadedBytes: 25 * 1024 * 1024,
    percent: 50,
    speedBytesPerSec: 12.5 * 1024 * 1024,
    depots: [
      {
        depotId: 481,
        manifestGid: "3183503801510301321",
        fileName: "spacewar.manifest",
        status: "downloading",
        filesTotal: 10,
        bytesTotal: 100 * 1024 * 1024,
        bytesCompleted: 50 * 1024 * 1024,
        downloadedBytes: 25 * 1024 * 1024,
        error: null,
      },
    ],
    error: null,
    createdAtMs: 1000,
    ...overrides,
  };
}

describe("SemaverStatusBar, SemaverDownloadsDrawer & SemaverAppOverlay", () => {
  let emitSnapshot: ((snapshot: DownloadsSnapshot) => void) | null = null;
  let cancelSpy: ReturnType<typeof vi.fn>;
  let retrySpy: ReturnType<typeof vi.fn>;
  let dismissSpy: ReturnType<typeof vi.fn>;
  let openDirSpy: ReturnType<typeof vi.fn>;
  let platformInfo: PlatformInfo;
  let initialSnapshot: DownloadsSnapshot;

  beforeEach(() => {
    emitSnapshot = null;
    cancelSpy = vi.fn(async () => {});
    retrySpy = vi.fn(async () => makeJob({ status: "queued" }));
    dismissSpy = vi.fn(async () => {});
    openDirSpy = vi.fn(async () => {});
    platformInfo = {
      platform: "linux",
      defaultDownloadDir: "/home/user/Downloads/Semaver",
      canPickDir: true,
      canOpenDir: true,
    };
    initialSnapshot = { activeJobId: null, jobs: [] };

    const fakeIpc: SemaverIpc = {
      getPlatformInfo: async () => platformInfo,
      pickDownloadDir: async () => null,
      parseManifest: async () => {
        throw new Error("unused");
      },
      validateDepotKey: async () => ({ valid: true, normalized: null, error: null }),
      startDownload: async () => makeJob(),
      cancelDownload: cancelSpy,
      retryDownload: retrySpy,
      dismissDownload: dismissSpy,
      getDownloadsSnapshot: async () => initialSnapshot,
      openDownloadDir: openDirSpy,
      onDownloadsUpdated: async (handler) => {
        emitSnapshot = handler;
        return () => {
          emitSnapshot = null;
        };
      },
    };
    setIpcForTesting(fakeIpc);
    registerAppOverlay();
  });

  afterEach(() => {
    document.body.innerHTML = "";
    resetIpc();
    vi.restoreAllMocks();
  });

  it("renders centered static idle bar without Idle/Open text and transitions to active download metrics", async () => {
    const overlay = document.createElement(SEMAVER_OVERLAY_TAG) as SemaverAppOverlay;
    document.body.append(overlay);
    await vi.waitFor(() => {
      expect(emitSnapshot).not.toBeNull();
    });

    const statusBar = overlay.shadowRoot!.querySelector<SemaverStatusBar>(SEMAVER_STATUS_BAR_TAG)!;
    const barShadow = statusBar.shadowRoot!;
    expect(barShadow.textContent).not.toContain("Downloads — Idle");
    expect(barShadow.textContent).not.toContain("Open Downloads");
    expect(barShadow.textContent).not.toContain("Close Downloads");
    expect(barShadow.querySelector('[data-role="chevron"]')).toBeNull();
    expect(barShadow.querySelector<HTMLElement>('[data-role="left"]')?.hidden).toBe(true);
    expect(barShadow.querySelector<HTMLElement>('[data-role="right"]')?.hidden).toBe(true);
    expect(barShadow.querySelector<HTMLElement>('[data-role="progress-wrap"]')?.hidden).toBe(false);

    const progress = barShadow.querySelector<HTMLProgressElement>("progress")!;
    expect(progress.hasAttribute("value")).toBe(true);
    expect(progress.value).toBe(0);

    emitSnapshot?.({
      activeJobId: "job-active",
      jobs: [makeJob()],
    });

    expect(barShadow.querySelector<HTMLElement>('[data-role="left"]')?.hidden).toBe(false);
    expect(barShadow.querySelector<HTMLElement>('[data-role="right"]')?.hidden).toBe(false);
    expect(barShadow.querySelector('[data-role="title"]')?.textContent).toBe("Spacewar");
    expect(barShadow.querySelector('[data-role="status"]')?.textContent).toBe("Downloading");
    expect(barShadow.querySelector('[data-role="percent"]')?.textContent).toBe("50.0%");
    expect(barShadow.querySelector('[data-role="speed"]')?.textContent).toBe("12.50 MB/s");
    expect(barShadow.querySelector('[data-role="bytes"]')?.textContent).toBe("50.00 MB / 100.0 MB");
    expect(progress.value).toBe(50);

    // Indeterminate verifying state omits value when bytesCompleted === 0
    emitSnapshot?.({
      activeJobId: "job-active",
      jobs: [makeJob({ status: "verifying", bytesCompleted: 0, percent: 0, speedBytesPerSec: 0 })],
    });
    expect(barShadow.querySelector('[data-role="status"]')?.textContent).toBe("Verifying");
    expect(progress.hasAttribute("value")).toBe(false);

    // Returning to idle restores static value=0 (never stuck indeterminate)
    emitSnapshot?.({
      activeJobId: null,
      jobs: [],
    });
    expect(progress.hasAttribute("value")).toBe(true);
    expect(progress.value).toBe(0);
    expect(barShadow.querySelector<HTMLElement>('[data-role="left"]')?.hidden).toBe(true);
    expect(barShadow.querySelector<HTMLElement>('[data-role="right"]')?.hidden).toBe(true);
  });

  it("opens drawer on bar click, orders jobs, and wires Cancel/Retry/Verify/OpenFolder/Dismiss", async () => {
    initialSnapshot = {
      activeJobId: "job-active",
      jobs: [
        makeJob({
          jobId: "job-completed",
          gameTitle: "Completed Game",
          status: "completed",
          percent: 100,
          bytesCompleted: 100 * 1024 * 1024,
          createdAtMs: 500,
        }),
        makeJob({
          jobId: "job-failed",
          gameTitle: "Failed Game",
          status: "failed",
          error: "Invalid depot key",
          createdAtMs: 800,
        }),
        makeJob({
          jobId: "job-queued",
          gameTitle: "Queued Game",
          status: "queued",
          percent: 0,
          bytesCompleted: 0,
          createdAtMs: 1200,
        }),
        makeJob({
          jobId: "job-active",
          gameTitle: "Active Game",
          status: "downloading",
          createdAtMs: 900,
        }),
      ],
    };

    const overlay = document.createElement(SEMAVER_OVERLAY_TAG) as SemaverAppOverlay;
    document.body.append(overlay);
    await vi.waitFor(() => {
      expect(emitSnapshot).not.toBeNull();
    });

    const statusBar = overlay.shadowRoot!.querySelector<SemaverStatusBar>(SEMAVER_STATUS_BAR_TAG)!;
    const drawer = overlay.shadowRoot!.querySelector<SemaverDownloadsDrawer>(SEMAVER_DRAWER_TAG)!;
    const trigger = statusBar.shadowRoot!.querySelector<HTMLButtonElement>('[data-role="trigger"]')!;

    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(drawer.isOpen).toBe(false);

    trigger.click();
    expect(drawer.isOpen).toBe(true);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");

    const cards = Array.from(drawer.shadowRoot!.querySelectorAll<HTMLElement>(".job-card"));
    expect(cards.map((c) => c.dataset.jobId)).toEqual([
      "job-active",
      "job-queued",
      "job-failed",
      "job-completed",
    ]);
    expect(cards[0]!.querySelector(".job-meta")?.textContent).toBe(
      "/home/user/Downloads/Semaver/Spacewar",
    );
    expect(cards[0]!.textContent).not.toContain("App 480");
    expect(cards[0]!.textContent).not.toContain("Depot 481");

    // Cancel active job
    cards[0]!.querySelector<HTMLButtonElement>("button")?.click();
    expect(cancelSpy).toHaveBeenCalledWith("job-active");

    // Retry & Dismiss on failed job
    const failedButtons = Array.from(cards[2]!.querySelectorAll<HTMLButtonElement>("button"));
    expect(failedButtons.map((b) => b.textContent)).toEqual(["Retry", "Dismiss"]);
    failedButtons[0]!.click();
    failedButtons[1]!.click();
    expect(retrySpy).toHaveBeenCalledWith("job-failed");
    expect(dismissSpy).toHaveBeenCalledWith("job-failed");

    // Verify Files, Open Folder, Dismiss on completed job (desktop)
    const completedButtons = Array.from(cards[3]!.querySelectorAll<HTMLButtonElement>("button"));
    expect(completedButtons.map((b) => b.textContent)).toEqual([
      "Verify Files",
      "Open Folder",
      "Dismiss",
    ]);
    completedButtons[0]!.click();
    completedButtons[1]!.click();
    expect(retrySpy).toHaveBeenCalledWith("job-completed");
    expect(openDirSpy).toHaveBeenCalledWith("job-completed");

    // Hide Open Folder on Android (canOpenDir: false)
    drawer.platformInfo = {
      platform: "android",
      defaultDownloadDir: "/storage/emulated/0/Download/Semaver",
      canPickDir: false,
      canOpenDir: false,
    };
    const androidCompletedButtons = Array.from(
      drawer.shadowRoot!.querySelectorAll<HTMLButtonElement>(
        '[data-job-id="job-completed"] button',
      ),
    );
    expect(androidCompletedButtons.map((b) => b.textContent)).toEqual([
      "Verify Files",
      "Dismiss",
    ]);
  });
});
