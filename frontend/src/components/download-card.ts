import { applyStylesheet, DOWNLOAD_CARD_STYLES } from "../styles.js";
import type { SteamAppMetadata } from "../types.js";

const CARD_TEMPLATE = document.createElement("template");
CARD_TEMPLATE.innerHTML = `
  <div class="card-outer">
    <div class="purchase-card" part="card">
      <div class="card-header">
        <div class="title-group">
          <h2 class="card-title" data-role="title"></h2>
        </div>
        <span class="platform-glyph" aria-hidden="true" title="Semaver">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor">
            <path d="M12 2a10 10 0 1 0 10 10A10 10 0 0 0 12 2Zm1 5v6.59l2.3-2.3 1.4 1.42L12 17.41l-4.7-4.7 1.4-1.42 2.3 2.3V7Z"/>
          </svg>
        </span>
      </div>
      <div class="cta-anchor">
        <div class="cta-pill">
          <button type="button" class="cta-button" part="button" data-role="download-btn">
            Download
          </button>
        </div>
      </div>
    </div>
  </div>
`;

export const SEMAVER_CARD_TAG = "semaver-download-card";

export class SemaverDownloadCard extends HTMLElement {
  static observedAttributes = ["app-id", "game-title", "header-image-url"];

  #titleEl: HTMLElement;
  #buttonEl: HTMLButtonElement;
  #metadata: SteamAppMetadata = {
    appId: 0,
    gameTitle: "Game",
    headerImageUrl: null,
  };

  constructor() {
    super();
    const shadow = this.attachShadow({ mode: "open", delegatesFocus: true });
    applyStylesheet(shadow, DOWNLOAD_CARD_STYLES);
    shadow.append(CARD_TEMPLATE.content.cloneNode(true));

    this.#titleEl = shadow.querySelector('[data-role="title"]') as HTMLElement;
    this.#buttonEl = shadow.querySelector('[data-role="download-btn"]') as HTMLButtonElement;

    this.#buttonEl.addEventListener("click", () => {
      this.dispatchEvent(
        new CustomEvent<SteamAppMetadata>("semaver:open-download", {
          bubbles: true,
          composed: true,
          detail: { ...this.#metadata },
        }),
      );
    });
  }

  connectedCallback(): void {
    this.#syncFromAttributes();
    this.#render();
  }

  attributeChangedCallback(_name: string, oldVal: string | null, newVal: string | null): void {
    if (oldVal === newVal) {
      return;
    }
    this.#syncFromAttributes();
    this.#render();
  }

  get metadata(): SteamAppMetadata {
    return { ...this.#metadata };
  }

  set metadata(value: SteamAppMetadata) {
    this.#metadata = {
      appId: value.appId,
      gameTitle: value.gameTitle,
      headerImageUrl: value.headerImageUrl,
    };
    this.setAttribute("app-id", String(value.appId));
    this.setAttribute("data-app-id", String(value.appId));
    this.setAttribute("game-title", value.gameTitle);
    if (value.headerImageUrl) {
      this.setAttribute("header-image-url", value.headerImageUrl);
    } else {
      this.removeAttribute("header-image-url");
    }
    this.#render();
  }

  #syncFromAttributes(): void {
    const rawId = this.getAttribute("app-id") ?? this.getAttribute("data-app-id") ?? "0";
    const parsedId = Number.parseInt(rawId, 10);
    const title = this.getAttribute("game-title") ?? "";
    const header = this.getAttribute("header-image-url");

    this.#metadata = {
      appId: Number.isFinite(parsedId) && parsedId > 0 ? parsedId : this.#metadata.appId,
      gameTitle: title.trim() || this.#metadata.gameTitle || "Game",
      headerImageUrl: header !== null ? header : this.#metadata.headerImageUrl,
    };
  }

  #render(): void {
    const title = this.#metadata.gameTitle || "Game";
    this.#titleEl.textContent = `Download ${title}`;
    this.#buttonEl.setAttribute("aria-label", `Download ${title}`);
  }
}

export function registerDownloadCard(): void {
  if (typeof customElements !== "undefined" && !customElements.get(SEMAVER_CARD_TAG)) {
    customElements.define(SEMAVER_CARD_TAG, SemaverDownloadCard);
  }
}
