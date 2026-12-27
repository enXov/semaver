const sheetCache = new Map<string, CSSStyleSheet>();

export function applyStylesheet(shadowRoot: ShadowRoot, cssText: string): void {
  const canUseAdopted =
    typeof CSSStyleSheet !== "undefined" &&
    "adoptedStyleSheets" in shadowRoot &&
    typeof CSSStyleSheet.prototype.replaceSync === "function";

  if (canUseAdopted) {
    let sheet = sheetCache.get(cssText);
    if (!sheet) {
      sheet = new CSSStyleSheet();
      sheet.replaceSync(cssText);
      sheetCache.set(cssText, sheet);
    }
    shadowRoot.adoptedStyleSheets = [sheet];
    return;
  }

  let styleEl = shadowRoot.querySelector<HTMLStyleElement>("style[data-semaver-style]");
  if (!styleEl) {
    styleEl = document.createElement("style");
    styleEl.setAttribute("data-semaver-style", "true");
    shadowRoot.prepend(styleEl);
  }
  if (styleEl.textContent !== cssText) {
    styleEl.textContent = cssText;
  }
}

const SHARED_BASE_CSS = `
:host {
  display: block;
  box-sizing: border-box;
  font-family: "Motiva Sans", Arial, Helvetica, sans-serif;
  color: #c6d4df;
  line-height: 1.4;
}

:host([hidden]),
[hidden] {
  display: none !important;
}

*,
*::before,
*::after {
  box-sizing: border-box;
}

button,
input {
  font: inherit;
  color: inherit;
}

.visually-hidden:where(:not(:focus-within, :active)) {
  position: absolute !important;
  clip-path: inset(50%) !important;
  overflow: hidden !important;
  width: 1px !important;
  height: 1px !important;
  margin: -1px !important;
  padding: 0 !important;
  border: 0 !important;
  white-space: nowrap !important;
}
`;

const PROGRESS_CSS = `
progress.sv-progress {
  appearance: none;
  border: 0 solid;
  overflow: clip;
  display: block;
  inline-size: 100%;
  block-size: 8px;
  border-radius: 1e5px;
  background: var(--progress-bar-track, rgba(0, 0, 0, 0.45));
  box-shadow: inset 0 1px 2px rgb(0 0 0 / 0.35);
  container-type: inline-size;
  --progress-bar-radius: 1e5px;
  --progress-bar-fill: linear-gradient(90deg, #1a9fff 0%, #67c1f5 100%);
  --progress-bar-indeterminate-size: 30%;
  --progress-bar-indeterminate-animation-duration: 1.5s;
}

@media (prefers-reduced-motion: reduce) {
  progress.sv-progress {
    --progress-bar-indeterminate-animation-duration: 10s;
  }
}

progress.sv-progress:indeterminate {
  --progress-bar-animation: var(
    --progress-bar-indeterminate-animation,
    progress-bar-indeterminate var(--progress-bar-indeterminate-animation-duration) infinite linear
  );
}

progress.sv-progress::-webkit-progress-bar {
  background: transparent;
}

progress.sv-progress::-webkit-progress-value {
  background: var(--progress-bar-fill);
  border-radius: var(--progress-bar-radius);
  transition: inline-size 0.2s ease;
  animation: var(--progress-bar-animation, revert-rule);
}

progress.sv-progress::-moz-progress-bar {
  background: var(--progress-bar-fill);
  border-radius: var(--progress-bar-radius);
  transition: inline-size 0.2s ease;
  animation: var(--progress-bar-animation, revert-rule);
}

@keyframes progress-bar-indeterminate {
  from,
  to {
    inline-size: var(--progress-bar-indeterminate-size);
    margin-right: auto;
  }
  from {
    translate: -100%;
  }
  to {
    translate: 100cqi;
  }
}
`;

export const DOWNLOAD_CARD_STYLES = `
${SHARED_BASE_CSS}

.card-outer {
  display: block;
  padding-block-end: 28px;
  container-type: inline-size;
  contain: layout style;
}

.purchase-card {
  position: relative;
  background: linear-gradient(135deg, rgba(42, 63, 90, 0.94) 0%, rgba(28, 43, 60, 0.96) 100%);
  border-radius: 4px;
  border-top: 1px solid rgba(255, 255, 255, 0.08);
  padding: 16px 16px 28px 16px;
  box-shadow: 0 2px 6px rgba(0, 0, 0, 0.35);
}

.card-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.title-group {
  min-width: 0;
}

.card-title {
  margin: 0;
  color: #ffffff;
  font-size: 21px;
  font-weight: 400;
  line-height: 1.25;
  word-break: break-word;
}

.platform-glyph {
  flex-shrink: 0;
  color: #ffffff;
  opacity: 0.85;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.cta-anchor {
  position: absolute;
  right: 16px;
  bottom: -15px;
  z-index: 2;
}

.cta-pill {
  display: inline-flex;
  align-items: stretch;
  background: #000000;
  padding: 2px;
  border-radius: 2px;
  box-shadow: 0 2px 6px rgba(0, 0, 0, 0.5);
}

.cta-button {
  cursor: pointer;
  border: 0;
  border-radius: 2px;
  padding: 0 18px;
  min-height: 30px;
  font-size: 14px;
  font-weight: 500;
  color: #d2efa9;
  background: linear-gradient(to right, #75b022 0%, #588a1b 100%);
  text-shadow: 1px 1px 0 rgba(0, 0, 0, 0.35);
  transition: filter 0.15s ease, color 0.15s ease;
}

.cta-button:hover {
  color: #ffffff;
  background: linear-gradient(to right, #8ed629 0%, #6aa621 100%);
}

.cta-button:focus-visible {
  outline: 2px solid #67c1f5;
  outline-offset: 2px;
}

@container (max-width: 440px) {
  .card-outer {
    padding-block-end: 16px;
  }
  .purchase-card {
    padding: 14px;
  }
  .card-title {
    font-size: 18px;
  }
  .cta-anchor {
    position: static;
    margin-top: 14px;
    display: flex;
    justify-content: flex-end;
  }
}
`;

export const DOWNLOAD_MODAL_STYLES = `
${SHARED_BASE_CSS}

dialog.sv-modal {
  margin: auto;
  padding: 0;
  border: 1px solid rgba(103, 193, 245, 0.25);
  border-radius: 6px;
  background: #1b2838;
  color: #c6d4df;
  inline-size: min(680px, calc(100dvw - 24px));
  max-block-size: min(88dvh, 760px);
  box-shadow: 0 20px 60px rgba(0, 0, 0, 0.72);
}

dialog.sv-modal[open] {
  display: flex;
  flex-direction: column;
}

dialog.sv-modal:modal {
  overscroll-behavior: contain;
}

dialog.sv-modal::backdrop {
  background: rgba(11, 16, 23, 0.82);
  overflow: hidden;
  overscroll-behavior: contain;
}

.modal-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 16px 20px;
  background: linear-gradient(90deg, #171a21 0%, #213044 100%);
  border-bottom: 1px solid rgba(255, 255, 255, 0.08);
}

.header-game {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
}

.header-thumb {
  inline-size: 84px;
  block-size: 39px;
  object-fit: cover;
  border-radius: 3px;
  border: 1px solid rgba(255, 255, 255, 0.12);
  flex-shrink: 0;
}

.header-text {
  min-width: 0;
}

.modal-title {
  margin: 0;
  color: #ffffff;
  font-size: 18px;
  font-weight: 600;
  line-height: 1.25;
}

.close-btn {
  flex-shrink: 0;
  cursor: pointer;
  border: 1px solid rgba(255, 255, 255, 0.16);
  background: rgba(255, 255, 255, 0.06);
  color: #c6d4df;
  border-radius: 4px;
  inline-size: 32px;
  block-size: 32px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 18px;
  line-height: 1;
}

.close-btn:hover {
  background: rgba(255, 255, 255, 0.14);
  color: #ffffff;
}

.close-btn:focus-visible,
.btn:focus-visible,
.input:focus-visible {
  outline: 2px solid #67c1f5;
  outline-offset: 2px;
}

.step-indicator {
  display: flex;
  gap: 8px;
  padding: 12px 20px 0;
  font-size: 12px;
}

.step-pill {
  padding: 4px 10px;
  border-radius: 3px;
  background: rgba(0, 0, 0, 0.25);
  color: #8f98a0;
  border: 1px solid rgba(255, 255, 255, 0.06);
}

.step-pill.is-active {
  background: rgba(26, 159, 255, 0.18);
  color: #67c1f5;
  border-color: rgba(103, 193, 245, 0.45);
  font-weight: 600;
}

.modal-body {
  padding: 16px 20px;
  overflow-y: auto;
  scrollbar-gutter: stable;
  flex: 1 1 auto;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.dropzone {
  border: 2px dashed rgba(103, 193, 245, 0.45);
  border-radius: 6px;
  background: rgba(16, 24, 34, 0.65);
  padding: 22px 16px;
  text-align: center;
  transition: border-color 0.15s ease, background 0.15s ease;
}

.dropzone.is-dragover {
  border-color: #a4d007;
  background: rgba(117, 176, 34, 0.14);
}

.dropzone-title {
  margin: 0 0 14px;
  color: #ffffff;
  font-size: 15px;
  font-weight: 500;
}

.file-input-hidden {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
}

.error-banner {
  background: rgba(201, 59, 59, 0.16);
  border: 1px solid rgba(229, 83, 83, 0.55);
  border-radius: 4px;
  padding: 10px 12px;
  color: #ffb4b4;
  font-size: 13px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.manifest-list,
.depot-key-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.manifest-row,
.depot-key-row {
  background: rgba(22, 32, 45, 0.9);
  border: 1px solid rgba(255, 255, 255, 0.09);
  border-radius: 4px;
  padding: 12px;
}

.manifest-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.manifest-info,
.depot-meta {
  min-width: 0;
}

.manifest-name {
  color: #ffffff;
  font-weight: 600;
  font-size: 13px;
  word-break: break-all;
}

.manifest-sub {
  margin-top: 3px;
  font-size: 12px;
  color: #8f98a0;
}

.depot-key-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1.3fr);
  gap: 12px;
  align-items: start;
}

@media (max-width: 600px) {
  .depot-key-row {
    grid-template-columns: 1fr;
  }
}

.key-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.key-label-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 12px;
}

.field-label {
  color: #c6d4df;
  font-weight: 500;
}

.field-hint {
  font-size: 11px;
  color: #8f98a0;
}

.char-counter {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11px;
  color: #8f98a0;
}

.char-counter.is-valid {
  color: #a4d007;
}

.input {
  width: 100%;
  padding: 8px 10px;
  border-radius: 3px;
  border: 1px solid rgba(255, 255, 255, 0.16);
  background: #101822;
  color: #ffffff;
  font-size: 13px;
}

.input-mono {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px;
}

.input:is(:user-invalid, .user-invalid-fallback) {
  border-color: #e55353;
  background: rgba(201, 59, 59, 0.12);
}

.input:is(:user-valid, .user-valid-fallback) {
  border-color: #75b022;
}

.field-error {
  display: none;
  color: #ffb4b4;
  font-size: 12px;
  margin-top: 2px;
}

.input:is(:user-invalid, .user-invalid-fallback) + .field-error {
  display: block;
}

.dir-row:has(.input:is(:user-invalid, .user-invalid-fallback)) + .field-error,
.max-dl-row:has(.input:is(:user-invalid, .user-invalid-fallback)) + .field-error {
  display: block;
}

.dir-row + .field-error.is-visible {
  display: block;
}

.max-dl-row + .field-error.is-visible {
  display: block;
}

.field-error.is-visible {
  display: block;
}

.options-panel {
  background: rgba(16, 24, 34, 0.72);
  border: 1px solid rgba(255, 255, 255, 0.08);
  border-radius: 4px;
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.dir-row {
  display: flex;
  gap: 8px;
  align-items: center;
}

.dir-row .input {
  flex: 1 1 auto;
}

.platform-badge {
  display: inline-flex;
  align-items: center;
  padding: 6px 10px;
  border-radius: 3px;
  background: rgba(103, 193, 245, 0.14);
  color: #67c1f5;
  font-size: 12px;
  white-space: nowrap;
}

.max-dl-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.max-dl-row .input {
  width: 96px;
}

.modal-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 14px 20px;
  background: #171a21;
  border-top: 1px solid rgba(255, 255, 255, 0.08);
}

.footer-actions {
  display: flex;
  gap: 10px;
  margin-left: auto;
}

.btn {
  cursor: pointer;
  border: 1px solid transparent;
  border-radius: 3px;
  padding: 8px 14px;
  font-size: 13px;
  font-weight: 500;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
}

.btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.btn-secondary {
  background: rgba(255, 255, 255, 0.08);
  border-color: rgba(255, 255, 255, 0.14);
  color: #c6d4df;
}

.btn-secondary:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.15);
  color: #ffffff;
}

.btn-danger {
  background: rgba(201, 59, 59, 0.16);
  border-color: rgba(229, 83, 83, 0.4);
  color: #ffb4b4;
  padding: 5px 10px;
  font-size: 12px;
}

.btn-danger:hover:not(:disabled) {
  background: rgba(201, 59, 59, 0.28);
}

.btn-primary {
  background: linear-gradient(90deg, #1a9fff 0%, #0f76d6 100%);
  color: #ffffff;
}

.btn-primary:hover:not(:disabled) {
  filter: brightness(1.1);
}

.btn-download {
  background: linear-gradient(to right, #75b022 0%, #588a1b 100%);
  color: #d2efa9;
  font-weight: 600;
}

.btn-download:hover:not(:disabled) {
  background: linear-gradient(to right, #8ed629 0%, #6aa621 100%);
  color: #ffffff;
}

.empty-hint {
  margin: 0;
  font-size: 13px;
  color: #8f98a0;
  text-align: center;
}
`;

export const STATUS_BAR_STYLES = `
${SHARED_BASE_CSS}
${PROGRESS_CSS}

.bar-wrapper {
  position: fixed;
  bottom: 0;
  inset-inline: 0;
  z-index: 2147483640;
  background: #171a21;
  border-top: 1px solid rgba(103, 193, 245, 0.22);
  box-shadow: 0 -4px 16px rgba(0, 0, 0, 0.48);
  padding-bottom: env(safe-area-inset-bottom, 0px);
  contain: layout style;
}

.bar-trigger {
  width: 100%;
  border: 0;
  background: transparent;
  padding: 8px 16px;
  min-height: 44px;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 14px;
  cursor: pointer;
  text-align: left;
}

.bar-trigger:hover {
  background: rgba(255, 255, 255, 0.04);
}

.bar-trigger:focus-visible {
  outline: 2px solid #67c1f5;
  outline-offset: -2px;
}

.bar-left {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  flex: 0 1 auto;
  max-inline-size: 320px;
}

.bar-dot {
  inline-size: 8px;
  block-size: 8px;
  border-radius: 50%;
  background: #8f98a0;
  flex-shrink: 0;
}

.bar-dot.is-active {
  background: #1a9fff;
  box-shadow: 0 0 8px rgba(26, 159, 255, 0.7);
}

.bar-title {
  color: #ffffff;
  font-size: 13px;
  font-weight: 600;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.bar-status {
  color: #67c1f5;
  font-size: 12px;
  white-space: nowrap;
}

.bar-center {
  flex: 0 1 360px;
  inline-size: min(360px, 70dvw);
  display: flex;
  align-items: center;
  gap: 10px;
}

.bar-center progress.sv-progress {
  background: rgba(255, 255, 255, 0.08);
  border: 1px solid rgba(103, 193, 245, 0.16);
}

.bar-trigger:hover .bar-center progress.sv-progress {
  border-color: rgba(103, 193, 245, 0.36);
}

.bar-right {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-shrink: 0;
  font-size: 12px;
  color: #c6d4df;
}

.bar-metric {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px;
  color: #c6d4df;
  white-space: nowrap;
}

@media (max-width: 720px) {
  .bar-trigger {
    flex-wrap: wrap;
    gap: 8px;
    padding: 8px 12px;
  }
  .bar-center {
    flex: 1 1 220px;
    inline-size: min(360px, 85dvw);
  }
  .bar-bytes {
    display: none;
  }
}
`;

export const DOWNLOADS_DRAWER_STYLES = `
${SHARED_BASE_CSS}
${PROGRESS_CSS}

dialog.sv-drawer {
  margin: auto auto 0 auto;
  padding: 0;
  border: 1px solid rgba(103, 193, 245, 0.28);
  border-bottom: 0;
  border-radius: 8px 8px 0 0;
  background: #1b2838;
  color: #c6d4df;
  inline-size: min(860px, 100dvw);
  max-block-size: min(76dvh, 680px);
  box-shadow: 0 -10px 40px rgba(0, 0, 0, 0.72);
}

dialog.sv-drawer[open] {
  display: flex;
  flex-direction: column;
}

dialog.sv-drawer:modal {
  overscroll-behavior: contain;
}

dialog.sv-drawer::backdrop {
  background: rgba(11, 16, 23, 0.65);
  overflow: hidden;
  overscroll-behavior: contain;
}

.drawer-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 14px 18px;
  background: #171a21;
  border-bottom: 1px solid rgba(255, 255, 255, 0.08);
}

.drawer-title-group {
  display: flex;
  align-items: baseline;
  gap: 10px;
}

.drawer-title {
  margin: 0;
  color: #ffffff;
  font-size: 17px;
  font-weight: 600;
}

.drawer-summary {
  font-size: 12px;
  color: #67c1f5;
}

.close-btn {
  cursor: pointer;
  border: 1px solid rgba(255, 255, 255, 0.16);
  background: rgba(255, 255, 255, 0.06);
  color: #c6d4df;
  border-radius: 4px;
  inline-size: 32px;
  block-size: 32px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 18px;
}

.close-btn:hover {
  background: rgba(255, 255, 255, 0.14);
  color: #ffffff;
}

.close-btn:focus-visible,
.action-btn:focus-visible {
  outline: 2px solid #67c1f5;
  outline-offset: 2px;
}

.drawer-body {
  padding: 14px 18px calc(18px + env(safe-area-inset-bottom, 0px));
  overflow-y: auto;
  scrollbar-gutter: stable;
  flex: 1 1 auto;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.empty-state {
  text-align: center;
  padding: 32px 16px;
  color: #8f98a0;
  font-size: 14px;
}

.job-card {
  background: rgba(22, 32, 45, 0.92);
  border: 1px solid rgba(255, 255, 255, 0.09);
  border-radius: 5px;
  padding: 14px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.job-top {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.job-title {
  margin: 0;
  color: #ffffff;
  font-size: 15px;
  font-weight: 600;
}

.job-meta {
  font-size: 12px;
  color: #8f98a0;
  margin-top: 2px;
  word-break: break-all;
}

.status-pill {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  border-radius: 3px;
  font-size: 11px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.04em;
}

.status-queued {
  background: rgba(143, 152, 160, 0.2);
  color: #c6d4df;
}

.status-verifying,
.status-downloading {
  background: rgba(26, 159, 255, 0.2);
  color: #67c1f5;
}

.status-completed {
  background: rgba(117, 176, 34, 0.22);
  color: #a4d007;
}

.status-failed {
  background: rgba(201, 59, 59, 0.22);
  color: #ffb4b4;
}

.status-cancelled {
  background: rgba(224, 159, 62, 0.2);
  color: #f4c06d;
}

.job-progress-row {
  display: flex;
  align-items: center;
  gap: 10px;
}

.job-metrics {
  display: flex;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  font-size: 12px;
  color: #c6d4df;
}

.job-error {
  color: #ffb4b4;
  background: rgba(201, 59, 59, 0.14);
  border: 1px solid rgba(229, 83, 83, 0.4);
  border-radius: 4px;
  padding: 6px 10px;
  font-size: 12px;
}

.job-actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  justify-content: flex-end;
}

.action-btn {
  cursor: pointer;
  border: 1px solid rgba(255, 255, 255, 0.16);
  border-radius: 3px;
  padding: 5px 11px;
  font-size: 12px;
  font-weight: 500;
  background: rgba(255, 255, 255, 0.08);
  color: #ffffff;
}

.action-btn:hover {
  background: rgba(255, 255, 255, 0.16);
}

.action-btn-danger {
  border-color: rgba(229, 83, 83, 0.45);
  background: rgba(201, 59, 59, 0.18);
  color: #ffb4b4;
}

.action-btn-primary {
  border-color: rgba(103, 193, 245, 0.45);
  background: rgba(26, 159, 255, 0.18);
  color: #67c1f5;
}
`;
