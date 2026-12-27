import { getIpc, toByteArray } from "../ipc.js";
import { applyStylesheet, DOWNLOAD_MODAL_STYLES } from "../styles.js";
import type {
  DownloadJobSnapshot,
  ManifestEntry,
  PickedManifestItem,
  PlatformInfo,
  SteamAppMetadata,
} from "../types.js";
import {
  attachLightDismissFallback,
  closeModalDialog,
  createValidationSyncController,
  openModalDialog,
  type ValidationSyncController,
} from "../utils/dialog-helpers.js";
import { formatBytes, formatErrorMessage, sanitizeGameFolderName } from "../utils/format.js";
import { isValidMaxDownloads, validateDepotKeyLocal } from "../utils/validation.js";

const MODAL_TEMPLATE = document.createElement("template");
MODAL_TEMPLATE.innerHTML = `
  <dialog class="sv-modal" closedby="any" aria-labelledby="sv-modal-title">
    <div class="modal-header">
      <div class="header-game">
        <img class="header-thumb" data-role="header-img" alt="" hidden>
        <div class="header-text">
          <h1 id="sv-modal-title" class="modal-title" data-role="title">Download</h1>
        </div>
      </div>
      <button type="button" class="close-btn" data-role="close-btn" aria-label="Close download modal">&times;</button>
    </div>

    <div class="step-indicator" aria-label="Steps">
      <span class="step-pill is-active" data-role="step-pill-1">1. Add .manifest Files</span>
      <span class="step-pill" data-role="step-pill-2">2. Depot Keys &amp; Options</span>
    </div>

    <div class="modal-body" data-role="body">
      <div class="error-banner" data-role="error-banner" hidden></div>

      <section data-role="step-1">
        <div class="dropzone" data-role="dropzone">
          <p class="dropzone-title">Drag &amp; drop .manifest files here</p>
          <button type="button" class="btn btn-primary" data-role="select-files-btn" autofocus>
            Select .manifest Files
          </button>
          <input
            type="file"
            class="file-input-hidden"
            data-role="file-input"
            multiple
            aria-label="Select manifest files"
          >
        </div>

        <ul class="manifest-list" data-role="manifest-list"></ul>
        <p class="empty-hint" data-role="empty-manifests">No manifests added yet.</p>
      </section>

      <form data-role="step-2" novalidate hidden>
        <ul class="depot-key-list" data-role="depot-key-list"></ul>

        <div class="options-panel">
          <div class="key-field">
            <label class="field-label" for="sv-output-dir">Output directory</label>
            <span class="field-hint" data-role="output-dir-hint">Game files will be downloaded into a subfolder named after the game.</span>
            <div class="dir-row">
              <input
                id="sv-output-dir"
                type="text"
                class="input"
                data-role="output-dir"
                required
                pattern=".*\\S.*"
                data-error="sv-output-dir-error"
                aria-invalid="false"
              >
              <button type="button" class="btn btn-secondary" data-role="browse-dir-btn" hidden>
                Browse...
              </button>
              <span class="platform-badge" data-role="android-dir-badge" hidden>
                App Downloads storage
              </span>
            </div>
            <div id="sv-output-dir-error" class="field-error">
              <span role="img" aria-label="Error">❌</span> Output directory is required.
            </div>
          </div>

          <div class="max-dl-row">
            <div>
              <label class="field-label" for="sv-max-downloads">Max concurrent downloads</label>
              <div class="field-hint">Optional chunk concurrency limit (1-32, default 8).</div>
            </div>
            <input
              id="sv-max-downloads"
              type="number"
              class="input"
              data-role="max-downloads"
              min="1"
              max="32"
              step="1"
              value="8"
              data-error="sv-max-dl-error"
              aria-invalid="false"
            >
          </div>
          <div id="sv-max-dl-error" class="field-error">
            <span role="img" aria-label="Error">❌</span> Enter a whole number between 1 and 32.
          </div>
        </div>
      </form>
    </div>

    <div class="modal-footer">
      <button type="button" class="btn btn-secondary" data-role="back-btn" hidden>
        &larr; Back to Manifests
      </button>
      <div class="footer-actions">
        <button type="button" class="btn btn-primary" data-role="next-btn" disabled>
          Next: Enter Depot Keys
        </button>
        <button type="button" class="btn btn-download" data-role="submit-btn" hidden disabled>
          Download
        </button>
      </div>
    </div>
  </dialog>
`;

export const SEMAVER_MODAL_TAG = "semaver-download-modal";

export class SemaverDownloadModal extends HTMLElement {
  #dialog: HTMLDialogElement;
  #headerImg: HTMLImageElement;
  #titleEl: HTMLElement;
  #closeBtn: HTMLButtonElement;
  #stepPill1: HTMLElement;
  #stepPill2: HTMLElement;
  #errorBanner: HTMLElement;
  #step1Section: HTMLElement;
  #step2Form: HTMLFormElement;
  #dropzone: HTMLElement;
  #selectFilesBtn: HTMLButtonElement;
  #fileInput: HTMLInputElement;
  #manifestList: HTMLUListElement;
  #emptyManifests: HTMLElement;
  #depotKeyList: HTMLUListElement;
  #outputDirInput: HTMLInputElement;
  #outputDirHint: HTMLElement;
  #browseDirBtn: HTMLButtonElement;
  #androidDirBadge: HTMLElement;
  #maxDownloadsInput: HTMLInputElement;
  #backBtn: HTMLButtonElement;
  #nextBtn: HTMLButtonElement;
  #submitBtn: HTMLButtonElement;

  #cleanupLightDismiss: (() => void) | null = null;
  #validationSync: ValidationSyncController;

  #metadata: SteamAppMetadata = {
    appId: 0,
    gameTitle: "Game",
    headerImageUrl: null,
  };
  #platformInfo: PlatformInfo = {
    platform: "linux",
    defaultDownloadDir: "",
    canPickDir: true,
    canPickFiles: true,
    canOpenDir: true,
  };
  #step: 1 | 2 = 1;
  #entries: ManifestEntry[] = [];
  #errors: string[] = [];
  #submitting = false;
  #entryCounter = 0;

  constructor() {
    super();
    const shadow = this.attachShadow({ mode: "open" });
    applyStylesheet(shadow, DOWNLOAD_MODAL_STYLES);
    shadow.append(MODAL_TEMPLATE.content.cloneNode(true));

    this.#dialog = shadow.querySelector("dialog.sv-modal") as HTMLDialogElement;
    this.#headerImg = shadow.querySelector('[data-role="header-img"]') as HTMLImageElement;
    this.#titleEl = shadow.querySelector('[data-role="title"]') as HTMLElement;
    this.#closeBtn = shadow.querySelector('[data-role="close-btn"]') as HTMLButtonElement;
    this.#stepPill1 = shadow.querySelector('[data-role="step-pill-1"]') as HTMLElement;
    this.#stepPill2 = shadow.querySelector('[data-role="step-pill-2"]') as HTMLElement;
    this.#errorBanner = shadow.querySelector('[data-role="error-banner"]') as HTMLElement;
    this.#step1Section = shadow.querySelector('[data-role="step-1"]') as HTMLElement;
    this.#step2Form = shadow.querySelector('[data-role="step-2"]') as HTMLFormElement;
    this.#dropzone = shadow.querySelector('[data-role="dropzone"]') as HTMLElement;
    this.#selectFilesBtn = shadow.querySelector('[data-role="select-files-btn"]') as HTMLButtonElement;
    this.#fileInput = shadow.querySelector('[data-role="file-input"]') as HTMLInputElement;
    this.#manifestList = shadow.querySelector('[data-role="manifest-list"]') as HTMLUListElement;
    this.#emptyManifests = shadow.querySelector('[data-role="empty-manifests"]') as HTMLElement;
    this.#depotKeyList = shadow.querySelector('[data-role="depot-key-list"]') as HTMLUListElement;
    this.#outputDirInput = shadow.querySelector('[data-role="output-dir"]') as HTMLInputElement;
    this.#outputDirHint = shadow.querySelector('[data-role="output-dir-hint"]') as HTMLElement;
    this.#browseDirBtn = shadow.querySelector('[data-role="browse-dir-btn"]') as HTMLButtonElement;
    this.#androidDirBadge = shadow.querySelector('[data-role="android-dir-badge"]') as HTMLElement;
    this.#maxDownloadsInput = shadow.querySelector('[data-role="max-downloads"]') as HTMLInputElement;
    this.#backBtn = shadow.querySelector('[data-role="back-btn"]') as HTMLButtonElement;
    this.#nextBtn = shadow.querySelector('[data-role="next-btn"]') as HTMLButtonElement;
    this.#submitBtn = shadow.querySelector('[data-role="submit-btn"]') as HTMLButtonElement;

    this.#validationSync = createValidationSyncController(shadow);
    this.#wireEvents();
  }

  connectedCallback(): void {
    this.#cleanupLightDismiss?.();
    this.#cleanupLightDismiss = attachLightDismissFallback(this.#dialog);
  }

  disconnectedCallback(): void {
    this.#cleanupLightDismiss?.();
    this.#cleanupLightDismiss = null;
    this.#validationSync.destroy();
  }

  set platformInfo(info: PlatformInfo) {
    this.#platformInfo = info;
    if (!this.#outputDirInput.value.trim()) {
      this.#outputDirInput.value = info.defaultDownloadDir;
    }
    this.#syncPlatformControls();
    this.#updateActionStates();
  }

  get isOpen(): boolean {
    return this.#dialog.open || this.#dialog.hasAttribute("open");
  }

  get currentStep(): 1 | 2 {
    return this.#step;
  }

  get manifestEntries(): readonly ManifestEntry[] {
    return this.#entries;
  }

  open(metadata: SteamAppMetadata, platformInfo?: PlatformInfo): void {
    this.#metadata = { ...metadata };
    if (platformInfo) {
      this.#platformInfo = platformInfo;
    }
    this.#step = 1;
    this.#entries = [];
    this.#errors = [];
    this.#submitting = false;
    this.#fileInput.value = "";
    this.#dropzone.classList.remove("is-dragover");
    this.#outputDirInput.value = this.#platformInfo.defaultDownloadDir;
    this.#outputDirInput.setCustomValidity("");
    this.#maxDownloadsInput.value = "8";
    this.#maxDownloadsInput.setCustomValidity("");
    this.#validationSync.resetField(this.#outputDirInput);
    this.#validationSync.resetField(this.#maxDownloadsInput);

    this.#renderHeader();
    this.#syncPlatformControls();
    this.#renderErrors();
    this.#renderManifestList();
    this.#renderStep2Rows();
    this.#renderStepVisibility();
    this.#updateActionStates();

    openModalDialog(this.#dialog);
  }

  close(): void {
    this.#dropzone.classList.remove("is-dragover");
    closeModalDialog(this.#dialog);
  }

  setNativeDragOver(dragging: boolean): void {
    if (!this.isOpen || this.#step !== 1) {
      this.#dropzone.classList.remove("is-dragover");
      return;
    }
    this.#dropzone.classList.toggle("is-dragover", dragging);
  }

  addPickedManifests(items: PickedManifestItem[]): void {
    if (items.length === 0) {
      return;
    }

    const batchErrors: string[] = [];

    for (const item of items) {
      if (item.error || !item.summary) {
        batchErrors.push(`"${item.fileName}": ${item.error ?? "Invalid manifest payload."}`);
        continue;
      }

      const existing = this.#entries.find(
        (entry) => entry.summary.depotId === item.summary?.depotId,
      );
      if (existing) {
        batchErrors.push(
          `Duplicate Depot ID ${item.summary.depotId} in "${item.fileName}" (already added from "${existing.summary.fileName}").`,
        );
        continue;
      }

      this.#entryCounter += 1;
      this.#entries.push({
        id: `manifest-${this.#entryCounter}`,
        summary: item.summary,
        bytes: new Uint8Array(item.bytes),
        depotKey: "",
      });
    }

    this.#errors = batchErrors;
    this.#renderErrors();
    this.#renderManifestList();
    this.#renderStep2Rows();
    this.#updateActionStates();
  }

  async addFiles(files: FileList | File[]): Promise<void> {
    const fileArray = Array.from(files);
    if (fileArray.length === 0) {
      return;
    }

    const batchErrors: string[] = [];

    for (const file of fileArray) {
      try {
        const buffer = await file.arrayBuffer();
        const bytes = new Uint8Array(buffer);
        const summary = await getIpc().parseManifest(file.name, bytes);

        const existing = this.#entries.find(
          (entry) => entry.summary.depotId === summary.depotId,
        );
        if (existing) {
          batchErrors.push(
            `Duplicate Depot ID ${summary.depotId} in "${file.name}" (already added from "${existing.summary.fileName}").`,
          );
          continue;
        }

        this.#entryCounter += 1;
        this.#entries.push({
          id: `manifest-${this.#entryCounter}`,
          summary,
          bytes,
          depotKey: "",
        });
      } catch (err) {
        batchErrors.push(`"${file.name}": ${formatErrorMessage(err)}`);
      }
    }

    this.#errors = batchErrors;
    this.#renderErrors();
    this.#renderManifestList();
    this.#renderStep2Rows();
    this.#updateActionStates();
  }

  #wireEvents(): void {
    this.#dialog.addEventListener("close", () => {
      this.#dialog.returnValue = "";
      this.#submitting = false;
      this.#dropzone.classList.remove("is-dragover");
      this.dispatchEvent(new CustomEvent("semaver:modal-closed", { bubbles: true, composed: true }));
    });

    this.#closeBtn.addEventListener("click", () => this.close());

    this.#selectFilesBtn.addEventListener("click", () => {
      const ipc = getIpc();
      if (this.#platformInfo.canPickFiles && typeof ipc.pickManifestFiles === "function") {
        void this.#handlePickManifestFiles();
      } else {
        this.#fileInput.click();
      }
    });

    this.#fileInput.addEventListener("change", () => {
      if (this.#fileInput.files && this.#fileInput.files.length > 0) {
        void this.addFiles(this.#fileInput.files);
      }
      this.#fileInput.value = "";
    });

    this.#dropzone.addEventListener("dragover", (event) => {
      event.preventDefault();
      this.#dropzone.classList.add("is-dragover");
    });

    this.#dropzone.addEventListener("dragleave", () => {
      this.#dropzone.classList.remove("is-dragover");
    });

    this.#dropzone.addEventListener("drop", (event) => {
      event.preventDefault();
      this.#dropzone.classList.remove("is-dragover");
      const files = event.dataTransfer?.files;
      if (files && files.length > 0) {
        void this.addFiles(files);
      }
    });

    this.#nextBtn.addEventListener("click", () => {
      if (this.#entries.length === 0) {
        return;
      }
      this.#errors = [];
      this.#step = 2;
      this.#dropzone.classList.remove("is-dragover");
      this.#renderErrors();
      this.#renderStep2Rows();
      this.#renderStepVisibility();
      this.#updateActionStates();
      const firstInput = this.#depotKeyList.querySelector<HTMLInputElement>("input");
      firstInput?.focus();
    });

    this.#backBtn.addEventListener("click", () => {
      this.#errors = [];
      this.#step = 1;
      this.#renderErrors();
      this.#renderStepVisibility();
      this.#updateActionStates();
    });

    this.#outputDirInput.addEventListener("input", () => {
      this.#syncOutputDirValidity();
      this.#updateActionStates();
    });

    this.#maxDownloadsInput.addEventListener("input", () => {
      this.#syncMaxDownloadsValidity();
      this.#updateActionStates();
    });

    this.#browseDirBtn.addEventListener("click", () => {
      void this.#handleBrowseDir();
    });

    this.#submitBtn.addEventListener("click", () => {
      void this.#handleSubmit();
    });

    this.#step2Form.addEventListener("submit", (event) => {
      event.preventDefault();
      void this.#handleSubmit();
    });
  }

  async #handlePickManifestFiles(): Promise<void> {
    if (this.#submitting) {
      return;
    }
    const picker = getIpc().pickManifestFiles;
    if (!picker) {
      this.#fileInput.click();
      return;
    }
    try {
      const items = await picker();
      if (items.length > 0) {
        this.addPickedManifests(items);
      }
    } catch (err) {
      this.#errors = [`Failed to select manifest files: ${formatErrorMessage(err)}`];
      this.#renderErrors();
    }
  }

  async #handleBrowseDir(): Promise<void> {
    if (!this.#platformInfo.canPickDir || this.#submitting) {
      return;
    }
    try {
      const picked = await getIpc().pickDownloadDir(this.#outputDirInput.value.trim() || null);
      if (picked) {
        this.#outputDirInput.value = picked;
        this.#syncOutputDirValidity();
        this.#validationSync.syncField(this.#outputDirInput, false);
        this.#updateActionStates();
      }
    } catch (err) {
      this.#errors = [`Failed to pick folder: ${formatErrorMessage(err)}`];
      this.#renderErrors();
    }
  }

  async #handleSubmit(): Promise<void> {
    if (this.#submitting) {
      return;
    }

    this.#syncOutputDirValidity();
    this.#syncMaxDownloadsValidity();
    const firstInvalid = this.#validationSync.markSubmitted(this.#step2Form);
    if (!this.#isStep2Valid()) {
      firstInvalid?.focus();
      this.#updateActionStates();
      return;
    }

    const maxDl = isValidMaxDownloads(this.#maxDownloadsInput.value);
    if (!maxDl.valid) {
      this.#errors = [maxDl.error ?? "Invalid max concurrent downloads."];
      this.#renderErrors();
      return;
    }

    this.#submitting = true;
    this.#errors = [];
    this.#renderErrors();
    this.#updateActionStates();

    try {
      const job = await getIpc().startDownload({
        appId: this.#metadata.appId,
        gameTitle: this.#metadata.gameTitle,
        headerImageUrl: this.#metadata.headerImageUrl,
        outputDir: this.#outputDirInput.value.trim(),
        maxDownloads: maxDl.parsed,
        depots: this.#entries.map((entry) => ({
          fileName: entry.summary.fileName,
          manifestBytes: toByteArray(entry.bytes),
          depotKey: entry.depotKey.trim().toLowerCase(),
        })),
      });

      this.dispatchEvent(
        new CustomEvent<DownloadJobSnapshot>("semaver:download-started", {
          bubbles: true,
          composed: true,
          detail: job,
        }),
      );
      this.close();
    } catch (err) {
      this.#errors = [formatErrorMessage(err)];
      this.#renderErrors();
    } finally {
      this.#submitting = false;
      this.#updateActionStates();
    }
  }

  #renderHeader(): void {
    this.#titleEl.textContent = `Download ${this.#metadata.gameTitle}`;
    const folderName = sanitizeGameFolderName(this.#metadata.gameTitle, this.#metadata.appId);
    this.#outputDirHint.textContent = `Files will be downloaded into a "${folderName}" folder inside this directory.`;

    if (this.#metadata.headerImageUrl) {
      this.#headerImg.src = this.#metadata.headerImageUrl;
      this.#headerImg.alt = `${this.#metadata.gameTitle} header`;
      this.#headerImg.hidden = false;
    } else {
      this.#headerImg.removeAttribute("src");
      this.#headerImg.hidden = true;
    }
  }

  #syncPlatformControls(): void {
    this.#browseDirBtn.hidden = !this.#platformInfo.canPickDir;
    this.#androidDirBadge.hidden = this.#platformInfo.canPickDir;
  }

  #renderErrors(): void {
    this.#errorBanner.replaceChildren();
    if (this.#errors.length === 0) {
      this.#errorBanner.hidden = true;
      return;
    }

    for (const message of this.#errors) {
      const line = document.createElement("div");
      const icon = document.createElement("span");
      icon.setAttribute("role", "img");
      icon.setAttribute("aria-label", "Error");
      icon.textContent = "❌ ";
      const text = document.createElement("span");
      text.textContent = message;
      line.append(icon, text);
      this.#errorBanner.append(line);
    }
    this.#errorBanner.hidden = false;
  }

  #renderManifestList(): void {
    this.#manifestList.replaceChildren();
    this.#emptyManifests.hidden = this.#entries.length > 0;

    for (const entry of this.#entries) {
      const li = document.createElement("li");
      li.className = "manifest-row";
      li.dataset.entryId = entry.id;

      const info = document.createElement("div");
      info.className = "manifest-info";

      const title = document.createElement("div");
      title.className = "manifest-name";
      title.textContent = entry.summary.fileName;

      const sub = document.createElement("div");
      sub.className = "manifest-sub";
      sub.textContent = `${entry.summary.filesCount} files · ${formatBytes(entry.summary.totalSizeUncompressed)}`;

      info.append(title, sub);

      const removeBtn = document.createElement("button");
      removeBtn.type = "button";
      removeBtn.className = "btn btn-danger";
      removeBtn.textContent = "Remove";
      removeBtn.setAttribute("aria-label", `Remove ${entry.summary.fileName}`);
      removeBtn.addEventListener("click", () => {
        this.#entries = this.#entries.filter((item) => item.id !== entry.id);
        this.#errors = [];
        this.#renderErrors();
        this.#renderManifestList();
        this.#renderStep2Rows();
        this.#updateActionStates();
      });

      li.append(info, removeBtn);
      this.#manifestList.append(li);
    }
  }

  #renderStep2Rows(): void {
    this.#depotKeyList.replaceChildren();

    for (const entry of this.#entries) {
      const li = document.createElement("li");
      li.className = "depot-key-row";
      li.dataset.depotId = String(entry.summary.depotId);

      const meta = document.createElement("div");
      meta.className = "depot-meta";

      const metaTitle = document.createElement("div");
      metaTitle.className = "manifest-name";
      metaTitle.textContent = entry.summary.fileName;

      const metaSub = document.createElement("div");
      metaSub.className = "manifest-sub";
      metaSub.textContent = `${entry.summary.filesCount} files · ${formatBytes(entry.summary.totalSizeUncompressed)}`;

      meta.append(metaTitle, metaSub);

      const field = document.createElement("div");
      field.className = "key-field";

      const inputId = `sv-key-${entry.summary.depotId}`;
      const errorId = `sv-key-err-${entry.summary.depotId}`;
      const hintId = `sv-key-hint-${entry.summary.depotId}`;

      const labelRow = document.createElement("div");
      labelRow.className = "key-label-row";

      const label = document.createElement("label");
      label.className = "field-label";
      label.htmlFor = inputId;
      label.textContent = `Depot ${entry.summary.depotId} Key`;

      const counter = document.createElement("span");
      counter.className = "char-counter";
      counter.textContent = `${entry.depotKey.trim().length}/64`;

      labelRow.append(label, counter);

      const hint = document.createElement("span");
      hint.id = hintId;
      hint.className = "field-hint";
      hint.textContent = "64 hexadecimal characters (0-9, a-f)";

      const input = document.createElement("input");
      input.id = inputId;
      input.type = "text";
      input.className = "input input-mono";
      input.required = true;
      input.minLength = 64;
      input.maxLength = 64;
      input.pattern = "[0-9a-fA-F]{64}";
      input.autocomplete = "off";
      input.spellcheck = false;
      input.placeholder = "64-character hex depot key";
      input.value = entry.depotKey;
      input.setAttribute("aria-label", `Depot ${entry.summary.depotId} Key`);
      input.setAttribute("aria-describedby", hintId);
      input.setAttribute("aria-invalid", "false");
      input.dataset.error = errorId;

      const errorDiv = document.createElement("div");
      errorDiv.id = errorId;
      errorDiv.className = "field-error";
      const errIcon = document.createElement("span");
      errIcon.setAttribute("role", "img");
      errIcon.setAttribute("aria-label", "Error");
      errIcon.textContent = "❌ ";
      const errText = document.createElement("span");
      errText.textContent = "Enter a valid 64-character hexadecimal depot key.";
      errorDiv.append(errIcon, errText);

      const syncCounter = (): void => {
        const trimmed = input.value.trim();
        if (trimmed !== input.value) {
          input.value = trimmed;
        }
        entry.depotKey = trimmed;
        const result = validateDepotKeyLocal(trimmed);
        counter.textContent = `${trimmed.length}/64`;
        counter.classList.toggle("is-valid", result.valid);
        if (!result.valid && result.error) {
          errText.textContent = result.error;
        } else {
          errText.textContent = "Enter a valid 64-character hexadecimal depot key.";
        }
      };

      syncCounter();

      input.addEventListener("input", () => {
        syncCounter();
        this.#updateActionStates();
      });

      input.addEventListener("blur", () => {
        syncCounter();
        this.#updateActionStates();
      });

      field.append(labelRow, hint, input, errorDiv);
      li.append(meta, field);
      this.#depotKeyList.append(li);
    }
  }

  #renderStepVisibility(): void {
    const isStep1 = this.#step === 1;
    this.#step1Section.hidden = !isStep1;
    this.#step2Form.hidden = isStep1;
    this.#stepPill1.classList.toggle("is-active", isStep1);
    this.#stepPill2.classList.toggle("is-active", !isStep1);
    this.#backBtn.hidden = isStep1;
    this.#nextBtn.hidden = !isStep1;
    this.#submitBtn.hidden = isStep1;
  }

  #syncOutputDirValidity(): void {
    const val = this.#outputDirInput.value;
    if (val.length > 0 && val.trim().length === 0) {
      this.#outputDirInput.setCustomValidity("Output directory cannot be whitespace only.");
    } else {
      this.#outputDirInput.setCustomValidity("");
    }
  }

  #syncMaxDownloadsValidity(): void {
    if (this.#maxDownloadsInput.validity.badInput) {
      this.#maxDownloadsInput.setCustomValidity("");
      return;
    }
    const res = isValidMaxDownloads(this.#maxDownloadsInput.value);
    this.#maxDownloadsInput.setCustomValidity(res.valid ? "" : (res.error ?? "Invalid value."));
  }

  #isStep2Valid(): boolean {
    if (this.#entries.length === 0) {
      return false;
    }
    const allKeysValid = this.#entries.every(
      (entry) => validateDepotKeyLocal(entry.depotKey).valid,
    );
    const hasOutputDir = this.#outputDirInput.value.trim().length > 0;
    const maxDlValid = isValidMaxDownloads(this.#maxDownloadsInput.value).valid;
    return allKeysValid && hasOutputDir && maxDlValid;
  }

  #updateActionStates(): void {
    this.#nextBtn.disabled = this.#entries.length === 0 || this.#submitting;
    this.#submitBtn.disabled = !this.#isStep2Valid() || this.#submitting;
    this.#submitBtn.textContent = this.#submitting ? "Starting..." : "Download";
    this.#backBtn.disabled = this.#submitting;
    this.#selectFilesBtn.disabled = this.#submitting;
    this.#browseDirBtn.disabled = this.#submitting;
  }
}

export function registerDownloadModal(): void {
  if (typeof customElements !== "undefined" && !customElements.get(SEMAVER_MODAL_TAG)) {
    customElements.define(SEMAVER_MODAL_TAG, SemaverDownloadModal);
  }
}
