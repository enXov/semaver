// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  registerDownloadModal,
  SEMAVER_MODAL_TAG,
  type SemaverDownloadModal,
} from "../src/components/download-modal.js";
import { resetIpc, setIpcForTesting, toByteArray } from "../src/ipc.js";
import type {
  DownloadJobSnapshot,
  ParsedManifestSummary,
  PlatformInfo,
  SemaverIpc,
  StartDownloadInput,
} from "../src/types.js";

const VALID_KEY_64 = "410c88e63fbfc9d184683d5734c8d22d4948c70b6292273888197ad98b678db4";

function makeMockFile(name: string, bytes: number[]): File {
  const arr = new Uint8Array(bytes);
  const file = new File([arr], name, { type: "application/octet-stream" });
  if (typeof file.arrayBuffer !== "function") {
    Object.defineProperty(file, "arrayBuffer", {
      value: async () => arr.buffer.slice(0),
    });
  }
  return file;
}

function createFakeIpc(overrides?: Partial<SemaverIpc>): SemaverIpc {
  return {
    getPlatformInfo: async (): Promise<PlatformInfo> => ({
      platform: "linux",
      defaultDownloadDir: "/home/user/Downloads/Semaver",
      canPickDir: true,
      canOpenDir: true,
    }),
    pickDownloadDir: async () => "/tmp/custom-games",
    parseManifest: async (fileName: string, bytes: Uint8Array): Promise<ParsedManifestSummary> => {
      if (bytes.length === 0 || fileName.includes("bad")) {
        throw new Error("invalid manifest payload");
      }
      const depotId = fileName.includes("482") ? 482 : 481;
      return {
        fileName,
        depotId,
        manifestGid: depotId === 481 ? "3183503801510301321" : "9124639090373514581",
        creationUnix: 1700000000,
        filenamesEncrypted: false,
        filesCount: 12,
        totalSizeUncompressed: 1024 * 1024 * 50,
        totalSizeCompressed: 1024 * 1024 * 25,
      };
    },
    validateDepotKey: async (key: string) => ({
      valid: /^[0-9a-fA-F]{64}$/.test(key.trim()),
      normalized: key.trim().toLowerCase(),
      error: null,
    }),
    startDownload: async (input: StartDownloadInput): Promise<DownloadJobSnapshot> => ({
      jobId: "job-1",
      appId: input.appId,
      gameTitle: input.gameTitle,
      headerImageUrl: input.headerImageUrl,
      outputDir: input.outputDir,
      status: "queued",
      bytesTotal: 1024 * 1024 * 50,
      bytesCompleted: 0,
      downloadedBytes: 0,
      percent: 0,
      speedBytesPerSec: 0,
      depots: [],
      error: null,
      createdAtMs: Date.now(),
    }),
    cancelDownload: async () => {},
    retryDownload: async () => {
      throw new Error("unused");
    },
    dismissDownload: async () => {},
    getDownloadsSnapshot: async () => ({ activeJobId: null, jobs: [] }),
    openDownloadDir: async () => {},
    onDownloadsUpdated: async () => () => {},
    ...overrides,
  };
}

describe("2-step SemaverDownloadModal", () => {
  let modal: SemaverDownloadModal;

  beforeEach(() => {
    registerDownloadModal();
    modal = document.createElement(SEMAVER_MODAL_TAG) as SemaverDownloadModal;
    document.body.append(modal);
  });

  afterEach(() => {
    modal.remove();
    resetIpc();
    vi.restoreAllMocks();
  });

  it("renders native <dialog closedby='any'> cleanly without subtitle, Cancel button, or broken file accept filter", () => {
    setIpcForTesting(createFakeIpc());
    modal.open(
      { appId: 480, gameTitle: "Spacewar", headerImageUrl: null },
      {
        platform: "linux",
        defaultDownloadDir: "/home/user/Downloads/Semaver",
        canPickDir: true,
        canPickFiles: true,
        canOpenDir: true,
      },
    );

    const shadow = modal.shadowRoot!;
    const dialog = shadow.querySelector("dialog");
    expect(dialog).not.toBeNull();
    expect(dialog?.getAttribute("closedby")).toBe("any");
    expect(dialog?.hasAttribute("role")).toBe(false);
    expect(dialog?.hasAttribute("aria-modal")).toBe(false);
    expect(modal.isOpen).toBe(true);

    // Cleaned header, dropzone, and footer per user feedback
    expect(shadow.querySelector('[data-role="subtitle"]')).toBeNull();
    expect(shadow.querySelector('[data-role="cancel-btn"]')).toBeNull();
    expect(shadow.querySelector(".dropzone-title")?.textContent?.trim()).toBe(
      "Drag & drop .manifest files here",
    );
    expect(shadow.querySelector(".dropzone-hint")).toBeNull();
    expect(shadow.querySelector<HTMLButtonElement>('[data-role="back-btn"]')?.hidden).toBe(true);
    expect(shadow.querySelector<HTMLButtonElement>('[data-role="submit-btn"]')?.hidden).toBe(true);
    expect(shadow.querySelector<HTMLElement>('[data-role="error-banner"]')?.hidden).toBe(true);
    expect(shadow.querySelector('[data-role="output-dir-hint"]')?.textContent).toContain(
      '"Spacewar"',
    );

    // No broken MIME accept filter on file input (allows .manifest on Linux/Android)
    const fileInput = shadow.querySelector<HTMLInputElement>('[data-role="file-input"]');
    expect(fileInput?.hasAttribute("accept")).toBe(false);
  });

  it("supports native desktop pickManifestFiles dialog and native drag-and-drop events", async () => {
    const pickManifestSpy = vi.fn(async () => [
      {
        fileName: "depot_481.manifest",
        bytes: [1, 2, 3],
        summary: {
          fileName: "depot_481.manifest",
          depotId: 481,
          manifestGid: "3183503801510301321",
          creationUnix: 1700000000,
          filenamesEncrypted: false,
          filesCount: 10,
          totalSizeUncompressed: 1024 * 1024,
          totalSizeCompressed: 512 * 1024,
        },
        error: null,
      },
    ]);
    setIpcForTesting(createFakeIpc({ pickManifestFiles: pickManifestSpy }));

    modal.open(
      { appId: 480, gameTitle: "Spacewar", headerImageUrl: null },
      {
        platform: "linux",
        defaultDownloadDir: "/home/user/Downloads/Semaver",
        canPickDir: true,
        canPickFiles: true,
        canOpenDir: true,
      },
    );

    const shadow = modal.shadowRoot!;
    shadow.querySelector<HTMLButtonElement>('[data-role="select-files-btn"]')!.click();
    await vi.waitFor(() => {
      expect(pickManifestSpy).toHaveBeenCalledTimes(1);
      expect(modal.manifestEntries).toHaveLength(1);
    });

    // Native drag state highlights dropzone on Step 1
    const dropzone = shadow.querySelector<HTMLElement>('[data-role="dropzone"]')!;
    modal.setNativeDragOver(true);
    expect(dropzone.classList.contains("is-dragover")).toBe(true);
    modal.setNativeDragOver(false);
    expect(dropzone.classList.contains("is-dragover")).toBe(false);

    // Native drop rejects duplicate Depot ID and surfaces invalid item errors
    modal.addPickedManifests([
      {
        fileName: "dup_481.manifest",
        bytes: [9, 9, 9],
        summary: {
          fileName: "dup_481.manifest",
          depotId: 481,
          manifestGid: "3183503801510301321",
          creationUnix: 1700000000,
          filenamesEncrypted: false,
          filesCount: 10,
          totalSizeUncompressed: 1024 * 1024,
          totalSizeCompressed: 512 * 1024,
        },
        error: null,
      },
      {
        fileName: "broken.manifest",
        bytes: [],
        summary: null,
        error: "Failed to parse manifest",
      },
    ]);
    const errorBanner = shadow.querySelector<HTMLElement>('[data-role="error-banner"]')!;
    expect(errorBanner.hidden).toBe(false);
    expect(errorBanner.textContent).toContain("Duplicate Depot ID 481");
    expect(errorBanner.textContent).toContain("broken.manifest");
    expect(modal.manifestEntries).toHaveLength(1);
  });

  it("handles Step 1 manifest add/remove, invalid files, and duplicate depot_id errors", async () => {
    setIpcForTesting(createFakeIpc());
    modal.open(
      { appId: 480, gameTitle: "Spacewar", headerImageUrl: null },
      {
        platform: "linux",
        defaultDownloadDir: "/home/user/Downloads/Semaver",
        canPickDir: true,
        canOpenDir: true,
      },
    );

    const shadow = modal.shadowRoot!;
    const nextBtn = shadow.querySelector<HTMLButtonElement>('[data-role="next-btn"]')!;
    const errorBanner = shadow.querySelector<HTMLElement>('[data-role="error-banner"]')!;
    expect(nextBtn.disabled).toBe(true);

    // Invalid manifest
    await modal.addFiles([makeMockFile("bad.manifest", [1, 2, 3])]);
    expect(errorBanner.hidden).toBe(false);
    expect(errorBanner.textContent).toContain("bad.manifest");
    expect(errorBanner.textContent).toContain("invalid manifest payload");
    expect(nextBtn.disabled).toBe(true);

    // Valid manifest + duplicate depot_id collision
    await modal.addFiles([
      makeMockFile("depot_481.manifest", [10, 20, 30]),
      makeMockFile("depot_481_copy.manifest", [11, 21, 31]),
    ]);
    expect(modal.manifestEntries).toHaveLength(1);
    expect(errorBanner.hidden).toBe(false);
    expect(errorBanner.textContent).toContain("Duplicate Depot ID 481");
    expect(nextBtn.disabled).toBe(false);

    // Add second distinct depot
    await modal.addFiles([makeMockFile("depot_482.manifest", [40, 50, 60])]);
    expect(modal.manifestEntries).toHaveLength(2);

    // Remove first depot
    const removeButtons = shadow.querySelectorAll<HTMLButtonElement>(".manifest-row button");
    expect(removeButtons).toHaveLength(2);
    removeButtons[0]?.click();
    expect(modal.manifestEntries).toHaveLength(1);
    expect(modal.manifestEntries[0]?.summary.depotId).toBe(482);
  });

  it("enforces 64-hex validation, auto-trims keys, adapts desktop vs Android UI, and submits start_download", async () => {
    const startSpy = vi.fn(createFakeIpc().startDownload);
    const pickSpy = vi.fn(async () => "/mnt/games/Spacewar");
    setIpcForTesting(
      createFakeIpc({
        startDownload: startSpy,
        pickDownloadDir: pickSpy,
      }),
    );

    modal.open(
      {
        appId: 480,
        gameTitle: "Spacewar",
        headerImageUrl: "https://cdn.example/480.jpg",
      },
      {
        platform: "linux",
        defaultDownloadDir: "/home/user/Downloads/Semaver",
        canPickDir: true,
        canOpenDir: true,
      },
    );

    await modal.addFiles([
      makeMockFile("depot_481.manifest", [1, 2, 3, 4]),
      makeMockFile("depot_482.manifest", [5, 6, 7, 8]),
    ]);

    const shadow = modal.shadowRoot!;
    shadow.querySelector<HTMLButtonElement>('[data-role="next-btn"]')!.click();
    expect(modal.currentStep).toBe(2);

    const submitBtn = shadow.querySelector<HTMLButtonElement>('[data-role="submit-btn"]')!;
    const browseBtn = shadow.querySelector<HTMLButtonElement>('[data-role="browse-dir-btn"]')!;
    const androidBadge = shadow.querySelector<HTMLElement>('[data-role="android-dir-badge"]')!;
    expect(browseBtn.hidden).toBe(false);
    expect(androidBadge.hidden).toBe(true);
    expect(submitBtn.disabled).toBe(true);

    // Browse directory updates output dir
    browseBtn.click();
    await Promise.resolve();
    const dirInput = shadow.querySelector<HTMLInputElement>('[data-role="output-dir"]')!;
    expect(pickSpy).toHaveBeenCalledWith("/home/user/Downloads/Semaver");
    expect(dirInput.value).toBe("/mnt/games/Spacewar");

    // Enter invalid short key + blur to verify ARIA sync and live region
    const keyInputs = shadow.querySelectorAll<HTMLInputElement>(".depot-key-row input");
    expect(keyInputs).toHaveLength(2);
    const input0 = keyInputs[0]!;
    const input1 = keyInputs[1]!;

    expect(input0.getAttribute("aria-invalid")).toBe("false");
    input0.value = "abc123";
    input0.dispatchEvent(new Event("input", { bubbles: true }));
    input0.dispatchEvent(new Event("blur", { bubbles: true }));
    expect(input0.getAttribute("aria-invalid")).toBe("true");
    expect(input0.getAttribute("aria-describedby")).toContain("sv-key-err-481");
    expect(submitBtn.disabled).toBe(true);

    // Enter valid key with surrounding whitespace/newline on row 0; row 1 still empty -> disabled
    input0.value = `  ${VALID_KEY_64.toUpperCase()}\n`;
    input0.dispatchEvent(new Event("input", { bubbles: true }));
    expect(input0.value).toBe(VALID_KEY_64.toUpperCase());
    expect(input0.getAttribute("aria-invalid")).toBe("false");
    expect(submitBtn.disabled).toBe(true);

    // Enter valid key on row 1 -> Download button becomes enabled
    input1.value = VALID_KEY_64;
    input1.dispatchEvent(new Event("input", { bubbles: true }));
    expect(submitBtn.disabled).toBe(false);

    // Submit
    submitBtn.click();
    await Promise.resolve();
    await Promise.resolve();

    expect(startSpy).toHaveBeenCalledTimes(1);
    const payload = startSpy.mock.calls[0]?.[0];
    expect(payload).toEqual({
      appId: 480,
      gameTitle: "Spacewar",
      headerImageUrl: "https://cdn.example/480.jpg",
      outputDir: "/mnt/games/Spacewar",
      maxDownloads: 8,
      depots: [
        {
          fileName: "depot_481.manifest",
          manifestBytes: toByteArray(new Uint8Array([1, 2, 3, 4])),
          depotKey: VALID_KEY_64,
        },
        {
          fileName: "depot_482.manifest",
          manifestBytes: toByteArray(new Uint8Array([5, 6, 7, 8])),
          depotKey: VALID_KEY_64,
        },
      ],
    });
    expect(modal.isOpen).toBe(false);

    // Verify Android platform info hides Browse button and shows Android storage badge
    modal.open(
      { appId: 480, gameTitle: "Spacewar", headerImageUrl: null },
      {
        platform: "android",
        defaultDownloadDir: "/storage/emulated/0/Android/data/io.github.semaver.app/files/Download/Semaver",
        canPickDir: false,
        canOpenDir: false,
      },
    );
    expect(browseBtn.hidden).toBe(true);
    expect(androidBadge.hidden).toBe(false);
  });

  it("keeps modal open with error banner on startDownload failure and preserves state across Back/Next", async () => {
    setIpcForTesting(
      createFakeIpc({
        startDownload: async () => {
          throw new Error("Depot key mismatch");
        },
      }),
    );

    modal.open(
      { appId: 480, gameTitle: "Spacewar", headerImageUrl: null },
      {
        platform: "linux",
        defaultDownloadDir: "/home/user/Downloads/Semaver",
        canPickDir: true,
        canOpenDir: true,
      },
    );
    await modal.addFiles([makeMockFile("depot_481.manifest", [1, 2, 3])]);

    const shadow = modal.shadowRoot!;
    shadow.querySelector<HTMLButtonElement>('[data-role="next-btn"]')!.click();
    expect(modal.currentStep).toBe(2);

    const keyInput = shadow.querySelector<HTMLInputElement>(".depot-key-row input")!;
    keyInput.value = VALID_KEY_64;
    keyInput.dispatchEvent(new Event("input", { bubbles: true }));

    // Navigate Back and Next again -> entered key is preserved
    shadow.querySelector<HTMLButtonElement>('[data-role="back-btn"]')!.click();
    expect(modal.currentStep).toBe(1);
    shadow.querySelector<HTMLButtonElement>('[data-role="next-btn"]')!.click();
    expect(modal.currentStep).toBe(2);
    expect(shadow.querySelector<HTMLInputElement>(".depot-key-row input")!.value).toBe(VALID_KEY_64);

    // Submit fails -> modal stays open and error banner displays failure
    shadow.querySelector<HTMLButtonElement>('[data-role="submit-btn"]')!.click();
    await vi.waitFor(() => {
      const banner = shadow.querySelector<HTMLElement>('[data-role="error-banner"]')!;
      expect(banner.hidden).toBe(false);
      expect(banner.textContent).toContain("Depot key mismatch");
    });
    expect(modal.isOpen).toBe(true);
  });

  it("supports pointer-bounds light-dismiss fallback when closedBy is absent", () => {
    setIpcForTesting(createFakeIpc());
    modal.open(
      { appId: 480, gameTitle: "Spacewar", headerImageUrl: null },
      {
        platform: "linux",
        defaultDownloadDir: "/home/user/Downloads/Semaver",
        canPickDir: true,
        canOpenDir: true,
      },
    );
    const dialog = modal.shadowRoot!.querySelector<HTMLDialogElement>("dialog")!;
    vi.spyOn(dialog, "getBoundingClientRect").mockReturnValue({
      left: 100,
      right: 500,
      top: 100,
      bottom: 400,
      width: 400,
      height: 300,
      x: 100,
      y: 100,
      toJSON: () => ({}),
    });

    // Click inside dialog bounds -> stays open
    const insideDown = new MouseEvent("pointerdown", { clientX: 200, clientY: 200 });
    const insideUp = new MouseEvent("pointerup", { clientX: 200, clientY: 200 });
    dialog.dispatchEvent(insideDown);
    dialog.dispatchEvent(insideUp);
    expect(modal.isOpen).toBe(true);

    // Press inside, release outside (text selection drag) -> stays open
    const dragOutsideUp = new MouseEvent("pointerup", { clientX: 20, clientY: 20 });
    dialog.dispatchEvent(insideDown);
    dialog.dispatchEvent(dragOutsideUp);
    expect(modal.isOpen).toBe(true);

    // Press and release outside -> closes dialog
    const outsideDown = new MouseEvent("pointerdown", { clientX: 20, clientY: 20 });
    const outsideUp = new MouseEvent("pointerup", { clientX: 20, clientY: 20 });
    dialog.dispatchEvent(outsideDown);
    dialog.dispatchEvent(outsideUp);
    expect(modal.isOpen).toBe(false);
  });
});
