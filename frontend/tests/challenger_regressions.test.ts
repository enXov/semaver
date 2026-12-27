// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  registerDownloadModal,
  SEMAVER_MODAL_TAG,
  type SemaverDownloadModal,
} from "../src/components/download-modal.js";
import { resetIpc, setIpcForTesting } from "../src/ipc.js";
import { parseSteamAppRoute } from "../src/steam-dom.js";
import { DOWNLOAD_MODAL_STYLES } from "../src/styles.js";
import type {
  DownloadJobSnapshot,
  ParsedManifestSummary,
  PlatformInfo,
  SemaverIpc,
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

function createFakeIpc(): SemaverIpc {
  return {
    getPlatformInfo: async (): Promise<PlatformInfo> => ({
      platform: "linux",
      defaultDownloadDir: "/home/user/Downloads/Semaver",
      canPickDir: true,
      canOpenDir: true,
    }),
    pickDownloadDir: async () => null,
    parseManifest: async (fileName: string): Promise<ParsedManifestSummary> => ({
      fileName,
      depotId: 481,
      manifestGid: "18446744073709551615",
      creationUnix: 1700000000,
      filenamesEncrypted: false,
      filesCount: 1,
      totalSizeUncompressed: 0,
      totalSizeCompressed: 0,
    }),
    validateDepotKey: async (key: string) => ({
      valid: /^[0-9a-fA-F]{64}$/.test(key.trim()),
      normalized: key.trim().toLowerCase(),
      error: null,
    }),
    startDownload: async (input): Promise<DownloadJobSnapshot> => ({
      jobId: "job-1",
      appId: input.appId,
      gameTitle: input.gameTitle,
      headerImageUrl: input.headerImageUrl,
      outputDir: input.outputDir,
      status: "queued",
      bytesTotal: 0,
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
  };
}

describe("Challenger boundary & regression probes", () => {
  let modal: SemaverDownloadModal;

  beforeEach(() => {
    setIpcForTesting(createFakeIpc());
    registerDownloadModal();
    modal = document.createElement(SEMAVER_MODAL_TAG) as SemaverDownloadModal;
    document.body.append(modal);
  });

  afterEach(() => {
    modal.remove();
    resetIpc();
    vi.restoreAllMocks();
  });

  it("handles Steam URL query/hash and oversized appId boundaries", () => {
    expect(parseSteamAppRoute("/app/480")).toBe(480);
    expect(parseSteamAppRoute("/app/480/")).toBe(480);
    expect(parseSteamAppRoute("/app/0/")).toBeNull();
    expect(parseSteamAppRoute("/app/99999999999999999999/")).toBeNull();
    expect(parseSteamAppRoute("/agecheck/app/480/")).toBeNull();
    expect(parseSteamAppRoute("/news/app/480/")).toBeNull();
  });

  it("preserves >MAX_SAFE_INTEGER manifestGid string and blocks out-of-range maxDownloads (0, -1, 999)", async () => {
    modal.open(
      { appId: 480, gameTitle: "Spacewar", headerImageUrl: null },
      {
        platform: "linux",
        defaultDownloadDir: "/home/user/Downloads/Semaver",
        canPickDir: true,
        canOpenDir: true,
      },
    );
    await modal.addFiles([makeMockFile("u64max.manifest", [1, 2, 3])]);

    const shadow = modal.shadowRoot!;
    expect(modal.manifestEntries[0]?.summary.manifestGid).toBe("18446744073709551615");
    expect(shadow.querySelector(".depot-badge")).toBeNull();
    expect(shadow.querySelector(".manifest-sub")?.textContent).not.toContain("Manifest ");

    shadow.querySelector<HTMLButtonElement>('[data-role="next-btn"]')!.click();
    expect(shadow.querySelector(".depot-key-row .depot-badge")).toBeNull();
    expect(shadow.querySelector(".depot-key-row .manifest-sub")?.textContent).not.toContain(
      "Manifest ",
    );
    const keyInput = shadow.querySelector<HTMLInputElement>(".depot-key-row input")!;
    keyInput.value = VALID_KEY_64;
    keyInput.dispatchEvent(new Event("input", { bubbles: true }));

    const submitBtn = shadow.querySelector<HTMLButtonElement>('[data-role="submit-btn"]')!;
    const maxDlInput = shadow.querySelector<HTMLInputElement>('[data-role="max-downloads"]')!;
    expect(submitBtn.disabled).toBe(false);

    for (const badVal of ["0", "-1", "999", "1.5"]) {
      maxDlInput.value = badVal;
      maxDlInput.dispatchEvent(new Event("input", { bubbles: true }));
      expect(submitBtn.disabled).toBe(true);
    }

    maxDlInput.value = "";
    maxDlInput.dispatchEvent(new Event("input", { bubbles: true }));
    expect(submitBtn.disabled).toBe(false);
  });

  it("displays field-error elements for invalid outputDir and maxDownloads (not color-only)", async () => {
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

    const dirInput = shadow.querySelector<HTMLInputElement>('[data-role="output-dir"]')!;
    dirInput.value = "";
    dirInput.dispatchEvent(new Event("input", { bubbles: true }));
    dirInput.dispatchEvent(new Event("blur", { bubbles: true }));

    const maxDlInput = shadow.querySelector<HTMLInputElement>('[data-role="max-downloads"]')!;
    maxDlInput.value = "999";
    maxDlInput.dispatchEvent(new Event("input", { bubbles: true }));
    maxDlInput.dispatchEvent(new Event("blur", { bubbles: true }));

    // Verify that the CSS rule showing `.field-error` in DOWNLOAD_MODAL_STYLES actually matches
    // `#sv-output-dir-error` and `#sv-max-dl-error` in the rendered DOM.
    const rulesThatShowFieldError = DOWNLOAD_MODAL_STYLES.split("}")
      .filter((block) => block.includes(".field-error") && block.includes("display: block"))
      .map((block) => block.split("{")[0]!.trim());

    const matchesOutputDirError = rulesThatShowFieldError.some((selector) => {
      try {
        return shadow.querySelector(selector)?.id === "sv-output-dir-error";
      } catch {
        return false;
      }
    });
    const matchesMaxDlError = rulesThatShowFieldError.some((selector) => {
      try {
        return shadow.querySelector(selector)?.id === "sv-max-dl-error";
      } catch {
        return false;
      }
    });

    expect(matchesOutputDirError).toBe(true);
    expect(matchesMaxDlError).toBe(true);
  });

  it("marks whitespace-only outputDir as aria-invalid='true' when blurred or submitted", async () => {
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

    const dirInput = shadow.querySelector<HTMLInputElement>('[data-role="output-dir"]')!;
    const submitBtn = shadow.querySelector<HTMLButtonElement>('[data-role="submit-btn"]')!;
    const keyInput = shadow.querySelector<HTMLInputElement>(".depot-key-row input")!;
    keyInput.value = VALID_KEY_64;
    keyInput.dispatchEvent(new Event("input", { bubbles: true }));

    dirInput.value = "   ";
    dirInput.dispatchEvent(new Event("input", { bubbles: true }));
    dirInput.dispatchEvent(new Event("blur", { bubbles: true }));

    expect(submitBtn.disabled).toBe(true);
    expect(dirInput.getAttribute("aria-invalid")).toBe("true");
  });
});
