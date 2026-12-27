import { applyStylesheet, STATUS_BAR_STYLES } from "../styles.js";
import type { DownloadJobSnapshot, DownloadsSnapshot } from "../types.js";
import {
  formatBytes,
  formatPercent,
  formatSpeed,
  formatStatusLabel,
} from "../utils/format.js";

const STATUS_BAR_TEMPLATE = document.createElement("template");
STATUS_BAR_TEMPLATE.innerHTML = `
  <div class="bar-wrapper">
    <button
      type="button"
      class="bar-trigger"
      data-role="trigger"
      aria-expanded="false"
      aria-label="Toggle Downloads Drawer"
      title="Downloads"
    >
      <div class="bar-left" data-role="left" hidden>
        <span class="bar-dot" data-role="dot" aria-hidden="true" hidden></span>
        <span class="bar-title" data-role="title" hidden></span>
        <span class="bar-status" data-role="status" hidden></span>
      </div>
      <div class="bar-center" data-role="progress-wrap">
        <progress
          class="sv-progress"
          data-role="progress"
          value="0"
          max="100"
          aria-label="Download progress"
        ></progress>
      </div>
      <div class="bar-right" data-role="right" hidden>
        <span class="bar-metric" data-role="percent" hidden></span>
        <span class="bar-metric" data-role="speed" hidden></span>
        <span class="bar-metric bar-bytes" data-role="bytes" hidden></span>
      </div>
    </button>
  </div>
`;

export const SEMAVER_STATUS_BAR_TAG = "semaver-status-bar";

function selectActiveJob(snapshot: DownloadsSnapshot): DownloadJobSnapshot | null {
  if (snapshot.activeJobId) {
    const match = snapshot.jobs.find((job) => job.jobId === snapshot.activeJobId);
    if (match) {
      return match;
    }
  }
  return (
    snapshot.jobs.find(
      (job) =>
        job.status === "downloading" ||
        job.status === "verifying" ||
        job.status === "queued",
    ) ?? null
  );
}

export class SemaverStatusBar extends HTMLElement {
  #triggerBtn: HTMLButtonElement;
  #leftEl: HTMLElement;
  #dotEl: HTMLElement;
  #titleEl: HTMLElement;
  #statusEl: HTMLElement;
  #progressWrap: HTMLElement;
  #progressEl: HTMLProgressElement;
  #rightEl: HTMLElement;
  #percentEl: HTMLElement;
  #speedEl: HTMLElement;
  #bytesEl: HTMLElement;

  #snapshot: DownloadsSnapshot = { activeJobId: null, jobs: [] };
  #drawerOpen = false;

  constructor() {
    super();
    const shadow = this.attachShadow({ mode: "open", delegatesFocus: true });
    applyStylesheet(shadow, STATUS_BAR_STYLES);
    shadow.append(STATUS_BAR_TEMPLATE.content.cloneNode(true));

    this.#triggerBtn = shadow.querySelector('[data-role="trigger"]') as HTMLButtonElement;
    this.#leftEl = shadow.querySelector('[data-role="left"]') as HTMLElement;
    this.#dotEl = shadow.querySelector('[data-role="dot"]') as HTMLElement;
    this.#titleEl = shadow.querySelector('[data-role="title"]') as HTMLElement;
    this.#statusEl = shadow.querySelector('[data-role="status"]') as HTMLElement;
    this.#progressWrap = shadow.querySelector('[data-role="progress-wrap"]') as HTMLElement;
    this.#progressEl = shadow.querySelector('[data-role="progress"]') as HTMLProgressElement;
    this.#rightEl = shadow.querySelector('[data-role="right"]') as HTMLElement;
    this.#percentEl = shadow.querySelector('[data-role="percent"]') as HTMLElement;
    this.#speedEl = shadow.querySelector('[data-role="speed"]') as HTMLElement;
    this.#bytesEl = shadow.querySelector('[data-role="bytes"]') as HTMLElement;

    this.#triggerBtn.addEventListener("click", () => {
      this.dispatchEvent(
        new CustomEvent("semaver:toggle-drawer", {
          bubbles: true,
          composed: true,
        }),
      );
    });
  }

  connectedCallback(): void {
    this.#render();
  }

  set snapshot(value: DownloadsSnapshot) {
    this.#snapshot = value;
    this.#render();
  }

  get snapshot(): DownloadsSnapshot {
    return this.#snapshot;
  }

  set drawerOpen(open: boolean) {
    this.#drawerOpen = open;
    this.#triggerBtn.setAttribute("aria-expanded", open ? "true" : "false");
  }

  get drawerOpen(): boolean {
    return this.#drawerOpen;
  }

  #render(): void {
    const active = selectActiveJob(this.#snapshot);

    if (!active) {
      this.#dotEl.classList.remove("is-active");
      this.#dotEl.hidden = true;
      this.#titleEl.textContent = "";
      this.#titleEl.hidden = true;

      const totalJobs = this.#snapshot.jobs.length;
      if (totalJobs > 0) {
        const completed = this.#snapshot.jobs.filter((j) => j.status === "completed").length;
        const failed = this.#snapshot.jobs.filter((j) => j.status === "failed").length;
        const parts: string[] = [];
        if (completed > 0) parts.push(`${completed} completed`);
        if (failed > 0) parts.push(`${failed} failed`);
        if (parts.length === 0) parts.push(`${totalJobs} recent`);
        this.#statusEl.textContent = parts.join(" · ");
        this.#statusEl.hidden = false;
        this.#leftEl.hidden = false;
      } else {
        this.#statusEl.textContent = "";
        this.#statusEl.hidden = true;
        this.#leftEl.hidden = true;
      }

      this.#progressWrap.hidden = false;
      this.#progressEl.max = 100;
      this.#progressEl.value = 0;

      this.#rightEl.hidden = true;
      this.#percentEl.hidden = true;
      this.#speedEl.hidden = true;
      this.#bytesEl.hidden = true;
      return;
    }

    this.#leftEl.hidden = false;
    this.#dotEl.hidden = false;
    this.#dotEl.classList.add("is-active");
    this.#titleEl.hidden = false;
    this.#titleEl.textContent = active.gameTitle;
    this.#statusEl.hidden = false;
    this.#statusEl.textContent = formatStatusLabel(active.status);

    this.#progressWrap.hidden = false;
    this.#progressEl.max = 100;
    if (active.status === "verifying" && active.bytesCompleted === 0) {
      this.#progressEl.removeAttribute("value");
    } else {
      this.#progressEl.value = Math.min(100, Math.max(0, active.percent));
    }

    this.#rightEl.hidden = false;
    this.#percentEl.hidden = false;
    this.#percentEl.textContent = formatPercent(active.percent);

    this.#speedEl.hidden = false;
    this.#speedEl.textContent = formatSpeed(active.speedBytesPerSec);

    this.#bytesEl.hidden = false;
    this.#bytesEl.textContent = `${formatBytes(active.bytesCompleted)} / ${formatBytes(active.bytesTotal)}`;
  }
}

export function registerStatusBar(): void {
  if (typeof customElements !== "undefined" && !customElements.get(SEMAVER_STATUS_BAR_TAG)) {
    customElements.define(SEMAVER_STATUS_BAR_TAG, SemaverStatusBar);
  }
}
