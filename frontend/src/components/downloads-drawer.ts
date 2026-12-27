import { getIpc } from "../ipc.js";
import { applyStylesheet, DOWNLOADS_DRAWER_STYLES } from "../styles.js";
import type { DownloadJobSnapshot, DownloadsSnapshot, PlatformInfo } from "../types.js";
import {
  attachLightDismissFallback,
  closeModalDialog,
  openModalDialog,
} from "../utils/dialog-helpers.js";
import {
  formatBytes,
  formatErrorMessage,
  formatPercent,
  formatSpeed,
  formatStatusLabel,
} from "../utils/format.js";

const DRAWER_TEMPLATE = document.createElement("template");
DRAWER_TEMPLATE.innerHTML = `
  <dialog class="sv-drawer" closedby="any" aria-labelledby="sv-drawer-title">
    <div class="drawer-header">
      <div class="drawer-title-group">
        <h1 id="sv-drawer-title" class="drawer-title">Downloads</h1>
        <span class="drawer-summary" data-role="summary"></span>
      </div>
      <button type="button" class="close-btn" data-role="close-btn" aria-label="Close downloads drawer">&times;</button>
    </div>

    <div class="drawer-body">
      <div class="job-error" data-role="action-error" hidden></div>
      <div class="empty-state" data-role="empty-state">
        No downloads yet. Open any Steam game page and click Download to begin.
      </div>
      <div data-role="jobs-list"></div>
    </div>
  </dialog>
`;

export const SEMAVER_DRAWER_TAG = "semaver-downloads-drawer";

function statusRank(job: DownloadJobSnapshot, activeJobId: string | null): number {
  if (
    job.jobId === activeJobId ||
    job.status === "downloading" ||
    job.status === "verifying"
  ) {
    return 0;
  }
  if (job.status === "queued") {
    return 1;
  }
  return 2;
}

export function sortJobsForDrawer(snapshot: DownloadsSnapshot): DownloadJobSnapshot[] {
  return [...snapshot.jobs].sort((a, b) => {
    const rankDiff = statusRank(a, snapshot.activeJobId) - statusRank(b, snapshot.activeJobId);
    if (rankDiff !== 0) {
      return rankDiff;
    }
    return b.createdAtMs - a.createdAtMs;
  });
}

export class SemaverDownloadsDrawer extends HTMLElement {
  #dialog: HTMLDialogElement;
  #summaryEl: HTMLElement;
  #closeBtn: HTMLButtonElement;
  #actionErrorEl: HTMLElement;
  #emptyEl: HTMLElement;
  #jobsListEl: HTMLElement;

  #cleanupLightDismiss: (() => void) | null = null;
  #snapshot: DownloadsSnapshot = { activeJobId: null, jobs: [] };
  #platformInfo: PlatformInfo = {
    platform: "linux",
    defaultDownloadDir: "",
    canPickDir: true,
    canOpenDir: true,
  };

  constructor() {
    super();
    const shadow = this.attachShadow({ mode: "open" });
    applyStylesheet(shadow, DOWNLOADS_DRAWER_STYLES);
    shadow.append(DRAWER_TEMPLATE.content.cloneNode(true));

    this.#dialog = shadow.querySelector("dialog.sv-drawer") as HTMLDialogElement;
    this.#summaryEl = shadow.querySelector('[data-role="summary"]') as HTMLElement;
    this.#closeBtn = shadow.querySelector('[data-role="close-btn"]') as HTMLButtonElement;
    this.#actionErrorEl = shadow.querySelector('[data-role="action-error"]') as HTMLElement;
    this.#emptyEl = shadow.querySelector('[data-role="empty-state"]') as HTMLElement;
    this.#jobsListEl = shadow.querySelector('[data-role="jobs-list"]') as HTMLElement;

    this.#closeBtn.addEventListener("click", () => this.close());
    this.#dialog.addEventListener("close", () => {
      this.#dialog.returnValue = "";
      this.dispatchEvent(
        new CustomEvent("semaver:drawer-closed", {
          bubbles: true,
          composed: true,
        }),
      );
    });
  }

  connectedCallback(): void {
    this.#cleanupLightDismiss?.();
    this.#cleanupLightDismiss = attachLightDismissFallback(this.#dialog);
    this.#render();
  }

  disconnectedCallback(): void {
    this.#cleanupLightDismiss?.();
    this.#cleanupLightDismiss = null;
  }

  get isOpen(): boolean {
    return this.#dialog.open || this.#dialog.hasAttribute("open");
  }

  set snapshot(value: DownloadsSnapshot) {
    this.#snapshot = value;
    this.#render();
  }

  get snapshot(): DownloadsSnapshot {
    return this.#snapshot;
  }

  set platformInfo(value: PlatformInfo) {
    this.#platformInfo = value;
    this.#render();
  }

  open(): void {
    this.#actionErrorEl.hidden = true;
    this.#render();
    openModalDialog(this.#dialog);
  }

  close(): void {
    closeModalDialog(this.#dialog);
  }

  toggle(): void {
    if (this.isOpen) {
      this.close();
    } else {
      this.open();
    }
  }

  async #runAction(fn: () => Promise<unknown>): Promise<void> {
    this.#actionErrorEl.hidden = true;
    try {
      await fn();
    } catch (err) {
      this.#actionErrorEl.textContent = formatErrorMessage(err);
      this.#actionErrorEl.hidden = false;
    }
  }

  #render(): void {
    const ordered = sortJobsForDrawer(this.#snapshot);
    const activeCount = ordered.filter(
      (j) => j.status === "downloading" || j.status === "verifying",
    ).length;
    const queuedCount = ordered.filter((j) => j.status === "queued").length;

    const summaryParts: string[] = [];
    if (activeCount > 0) summaryParts.push(`${activeCount} active`);
    if (queuedCount > 0) summaryParts.push(`${queuedCount} queued`);
    if (summaryParts.length === 0 && ordered.length > 0) {
      summaryParts.push(`${ordered.length} total`);
    }
    this.#summaryEl.textContent = summaryParts.join(" · ");

    this.#emptyEl.hidden = ordered.length > 0;
    this.#jobsListEl.replaceChildren();

    for (const job of ordered) {
      this.#jobsListEl.append(this.#renderJobCard(job));
    }
  }

  #renderJobCard(job: DownloadJobSnapshot): HTMLElement {
    const card = document.createElement("article");
    card.className = "job-card";
    card.dataset.jobId = job.jobId;

    const top = document.createElement("div");
    top.className = "job-top";

    const titleWrap = document.createElement("div");
    const title = document.createElement("h2");
    title.className = "job-title";
    title.textContent = job.gameTitle;

    const meta = document.createElement("div");
    meta.className = "job-meta";
    meta.textContent = job.outputDir;
    titleWrap.append(title, meta);

    const pill = document.createElement("span");
    pill.className = `status-pill status-${job.status}`;
    pill.textContent = formatStatusLabel(job.status);

    top.append(titleWrap, pill);

    const progressRow = document.createElement("div");
    progressRow.className = "job-progress-row";
    const progress = document.createElement("progress");
    progress.className = "sv-progress";
    progress.max = 100;
    progress.setAttribute("aria-label", `${job.gameTitle} download progress`);
    if (job.status === "verifying" && job.bytesCompleted === 0) {
      progress.removeAttribute("value");
    } else {
      progress.value = Math.min(100, Math.max(0, job.percent));
    }
    progressRow.append(progress);

    const metrics = document.createElement("div");
    metrics.className = "job-metrics";
    const leftMetric = document.createElement("span");
    leftMetric.textContent = `${formatPercent(job.percent)} · ${formatBytes(job.bytesCompleted)} / ${formatBytes(job.bytesTotal)}`;
    const rightMetric = document.createElement("span");
    rightMetric.textContent =
      job.status === "downloading" || job.status === "verifying"
        ? formatSpeed(job.speedBytesPerSec)
        : formatStatusLabel(job.status);
    metrics.append(leftMetric, rightMetric);

    card.append(top, progressRow, metrics);

    if (job.error) {
      const errorBox = document.createElement("div");
      errorBox.className = "job-error";
      errorBox.textContent = job.error;
      card.append(errorBox);
    } else {
      const depotErrors = job.depots
        .map((depot) => depot.error)
        .filter((err): err is string => Boolean(err));
      if (depotErrors.length > 0) {
        const errorBox = document.createElement("div");
        errorBox.className = "job-error";
        errorBox.textContent = depotErrors.join("; ");
        card.append(errorBox);
      }
    }

    const actions = document.createElement("div");
    actions.className = "job-actions";

    if (
      job.status === "queued" ||
      job.status === "verifying" ||
      job.status === "downloading"
    ) {
      const cancelBtn = document.createElement("button");
      cancelBtn.type = "button";
      cancelBtn.className = "action-btn action-btn-danger";
      cancelBtn.textContent = "Cancel";
      cancelBtn.addEventListener("click", () => {
        void this.#runAction(() => getIpc().cancelDownload(job.jobId));
      });
      actions.append(cancelBtn);
    }

    if (job.status === "failed" || job.status === "cancelled") {
      const retryBtn = document.createElement("button");
      retryBtn.type = "button";
      retryBtn.className = "action-btn action-btn-primary";
      retryBtn.textContent = "Retry";
      retryBtn.addEventListener("click", () => {
        void this.#runAction(() => getIpc().retryDownload(job.jobId));
      });
      actions.append(retryBtn);
    }

    if (job.status === "completed") {
      const verifyBtn = document.createElement("button");
      verifyBtn.type = "button";
      verifyBtn.className = "action-btn action-btn-primary";
      verifyBtn.textContent = "Verify Files";
      verifyBtn.addEventListener("click", () => {
        void this.#runAction(() => getIpc().retryDownload(job.jobId));
      });
      actions.append(verifyBtn);

      if (this.#platformInfo.canOpenDir) {
        const openFolderBtn = document.createElement("button");
        openFolderBtn.type = "button";
        openFolderBtn.className = "action-btn";
        openFolderBtn.textContent = "Open Folder";
        openFolderBtn.addEventListener("click", () => {
          void this.#runAction(() => getIpc().openDownloadDir(job.jobId));
        });
        actions.append(openFolderBtn);
      }
    }

    if (
      job.status === "completed" ||
      job.status === "failed" ||
      job.status === "cancelled"
    ) {
      const dismissBtn = document.createElement("button");
      dismissBtn.type = "button";
      dismissBtn.className = "action-btn";
      dismissBtn.textContent = "Dismiss";
      dismissBtn.addEventListener("click", () => {
        void this.#runAction(() => getIpc().dismissDownload(job.jobId));
      });
      actions.append(dismissBtn);
    }

    card.append(actions);
    return card;
  }
}

export function registerDownloadsDrawer(): void {
  if (typeof customElements !== "undefined" && !customElements.get(SEMAVER_DRAWER_TAG)) {
    customElements.define(SEMAVER_DRAWER_TAG, SemaverDownloadsDrawer);
  }
}
