// @vitest-environment jsdom
// @vitest-environment-options { "url": "https://store.steampowered.com/app/480/Spacewar/" }
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SEMAVER_CARD_TAG, type SemaverDownloadCard } from "../src/components/download-card.js";
import { mountSemaver } from "../src/index.js";
import {
  cleanupSteamPurchaseCards,
  extractSteamMetadata,
  isSteamStoreHostname,
  observeSteamDom,
  parseSteamAppRoute,
  syncSteamPurchaseCard,
} from "../src/steam-dom.js";
import {
  DOWNLOADS_DRAWER_STYLES,
  DOWNLOAD_CARD_STYLES,
  DOWNLOAD_MODAL_STYLES,
  STATUS_BAR_STYLES,
} from "../src/styles.js";
import type { SteamAppMetadata } from "../src/types.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const desktopFixture = readFileSync(
  path.join(__dirname, "fixtures", "desktop-app-480.html"),
  "utf8",
);
const mobileFixture = readFileSync(
  path.join(__dirname, "fixtures", "mobile-app-480.html"),
  "utf8",
);

function loadFixtureHtml(html: string, url = "https://store.steampowered.com/app/480/Spacewar/"): void {
  document.documentElement.innerHTML = html;
  window.history.replaceState(null, "", url);
}

describe("Steam Store route & DOM integration", () => {
  afterEach(() => {
    delete window.__SEMAVER_MOUNTED__;
    document.body.innerHTML = "";
    document.head.innerHTML = "";
    vi.restoreAllMocks();
  });

  it("parses anchored /app/<id> routes and rejects non-app prefixes", () => {
    expect(parseSteamAppRoute("/app/480")).toBe(480);
    expect(parseSteamAppRoute("/app/480/")).toBe(480);
    expect(parseSteamAppRoute("/app/480/Spacewar/")).toBe(480);
    expect(parseSteamAppRoute("/agecheck/app/480/")).toBeNull();
    expect(parseSteamAppRoute("/news/app/480")).toBeNull();
    expect(parseSteamAppRoute("/")).toBeNull();
    expect(parseSteamAppRoute("/search/")).toBeNull();
  });

  it("validates steampowered.com hostnames strictly", () => {
    expect(isSteamStoreHostname("store.steampowered.com")).toBe(true);
    expect(isSteamStoreHostname("checkout.steampowered.com")).toBe(true);
    expect(isSteamStoreHostname("steampowered.com")).toBe(true);
    expect(isSteamStoreHostname("evil-steampowered.com")).toBe(false);
    expect(isSteamStoreHostname("steamcommunity.com")).toBe(false);
  });

  it("inserts download card directly above desktop purchase card without hiding Buy or Bundle cards", () => {
    loadFixtureHtml(desktopFixture);
    const opened: SteamAppMetadata[] = [];

    const metadata = extractSteamMetadata(document, 480);
    expect(metadata).toEqual({
      appId: 480,
      gameTitle: "Spacewar",
      headerImageUrl:
        "https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/480/header.jpg",
    });

    const replaced = syncSteamPurchaseCard(
      document,
      "/app/480/Spacewar/",
      (meta) => opened.push(meta),
    );
    expect(replaced).toBe(true);

    const card = document.querySelector<SemaverDownloadCard>(SEMAVER_CARD_TAG);
    expect(card).not.toBeNull();
    expect(card?.shadowRoot).not.toBeNull();
    expect(card?.shadowRoot?.mode).toBe("open");

    const titleText = card?.shadowRoot?.querySelector('[data-role="title"]')?.textContent;
    expect(titleText).toBe("Download Spacewar");
    expect(card?.shadowRoot?.textContent).not.toContain("LOCAL MANIFEST");
    expect(card?.shadowRoot?.textContent).not.toContain("LOCAL");
    expect(card?.shadowRoot?.textContent).not.toContain("App 480");

    const purchaseWrapper = document.querySelector<HTMLElement>(
      ".game_area_purchase_game_wrapper:not(.dynamic_bundle_description)",
    );
    expect(card?.nextElementSibling).toBe(purchaseWrapper);
    expect(purchaseWrapper?.hasAttribute("data-semaver-hidden")).toBe(false);
    expect(purchaseWrapper?.style.display).not.toBe("none");

    const bundleWrapper = document.querySelector<HTMLElement>(".dynamic_bundle_description");
    expect(bundleWrapper?.hasAttribute("data-semaver-hidden")).toBe(false);
    expect(bundleWrapper?.style.display).not.toBe("none");

    const btn = card?.shadowRoot?.querySelector<HTMLButtonElement>('[data-role="download-btn"]');
    expect(btn?.textContent?.trim()).toBe("Download");
    btn?.click();
    expect(opened).toHaveLength(1);
    expect(opened[0]?.appId).toBe(480);
  });

  it("inserts download card above mobile purchase card without hiding it and extracts og:image", () => {
    loadFixtureHtml(mobileFixture);
    const opened: SteamAppMetadata[] = [];

    const metadata = extractSteamMetadata(document, 480);
    expect(metadata).toEqual({
      appId: 480,
      gameTitle: "Spacewar",
      headerImageUrl:
        "https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/480/capsule_616x353.jpg",
    });

    const replaced = syncSteamPurchaseCard(document, "/app/480/Spacewar/", (m) =>
      opened.push(m),
    );
    expect(replaced).toBe(true);

    const mobileCard = document.querySelector<HTMLElement>(".game_area_purchase_game");
    expect(mobileCard?.hasAttribute("data-semaver-hidden")).toBe(false);
    expect(mobileCard?.style.display).not.toBe("none");

    const injected = document.querySelector<SemaverDownloadCard>(SEMAVER_CARD_TAG);
    expect(injected).not.toBeNull();
    expect(injected?.nextElementSibling).toBe(mobileCard);
    injected?.shadowRoot
      ?.querySelector<HTMLButtonElement>('[data-role="download-btn"]')
      ?.click();
    expect(opened[0]?.gameTitle).toBe("Spacewar");
  });

  it("removes injected card when navigating away from /app/<id>", () => {
    loadFixtureHtml(desktopFixture);
    syncSteamPurchaseCard(document, "/app/480/Spacewar/", () => {});
    expect(document.querySelector(SEMAVER_CARD_TAG)).not.toBeNull();

    const result = syncSteamPurchaseCard(document, "/search/?term=spacewar", () => {});
    expect(result).toBe(false);
    expect(document.querySelector(SEMAVER_CARD_TAG)).toBeNull();

    const wrapper = document.querySelector<HTMLElement>(
      ".game_area_purchase_game_wrapper:not(.dynamic_bundle_description)",
    );
    expect(wrapper?.style.display).toBe("");
  });

  it("tracks dynamic DOM mutations and SPA history navigation via MutationObserver", async () => {
    document.body.innerHTML = `<div class="apphub_AppName">Spacewar</div>`;
    window.history.replaceState(null, "", "https://store.steampowered.com/app/480/Spacewar/");

    const stop = observeSteamDom({
      doc: document,
      win: window,
      onOpenDownload: () => {},
    });

    expect(document.querySelector(SEMAVER_CARD_TAG)).toBeNull();

    const purchaseArea = document.createElement("div");
    purchaseArea.id = "game_area_purchase";
    purchaseArea.innerHTML = `
      <div class="game_area_purchase_game_wrapper">
        <div class="game_area_purchase_game"><h1>Play Spacewar</h1></div>
      </div>
    `;
    document.body.append(purchaseArea);

    await Promise.resolve();
    await Promise.resolve();

    expect(document.querySelector(SEMAVER_CARD_TAG)).not.toBeNull();

    window.history.pushState(null, "", "https://store.steampowered.com/");
    await Promise.resolve();
    expect(document.querySelector(SEMAVER_CARD_TAG)).toBeNull();

    window.history.pushState(null, "", "https://store.steampowered.com/app/480/Spacewar/");
    await Promise.resolve();
    expect(document.querySelector(SEMAVER_CARD_TAG)).not.toBeNull();

    stop();
    cleanupSteamPurchaseCards(document);
  });

  it("enforces idempotency, top-frame, and Shadow DOM style isolation invariants", () => {
    loadFixtureHtml(desktopFixture);

    const firstCleanup = mountSemaver(window, document);
    expect(firstCleanup).not.toBeNull();
    expect(window.__SEMAVER_MOUNTED__).toBe(true);

    const secondCleanup = mountSemaver(window, document);
    expect(secondCleanup).toBeNull();
    expect(document.querySelectorAll("semaver-app-overlay")).toHaveLength(1);

    // Verify Shadow DOM style isolation: no :host-context() and explicit [hidden] rule
    for (const css of [
      DOWNLOAD_CARD_STYLES,
      DOWNLOAD_MODAL_STYLES,
      STATUS_BAR_STYLES,
      DOWNLOADS_DRAWER_STYLES,
    ]) {
      expect(css).not.toContain(":host-context(");
      expect(css).toContain("[hidden]");
      expect(css).toContain("display: none !important;");
    }
    expect(DOWNLOAD_CARD_STYLES).toContain(".card-outer");
    expect(DOWNLOAD_CARD_STYLES).toContain("padding-block-end: 28px;");

    const card = document.querySelector<SemaverDownloadCard>(SEMAVER_CARD_TAG);
    const btn = card?.shadowRoot?.querySelector<HTMLButtonElement>('[data-role="download-btn"]');
    expect(btn).not.toBeNull();
    // Light DOM style tag does not leak into shadow root children
    expect(card?.shadowRoot?.querySelector("style")?.textContent).not.toContain("background: red");

    firstCleanup?.();
    expect(window.__SEMAVER_MOUNTED__).toBeUndefined();
  });

  it("skips mounting in subframes (window.top !== window.self) and non-Steam hostnames", () => {
    loadFixtureHtml(desktopFixture);

    const fakeIframeWindow = {
      top: {},
      self: {},
      location: { hostname: "store.steampowered.com", pathname: "/app/480/" },
    } as unknown as Window;
    expect(mountSemaver(fakeIframeWindow, document)).toBeNull();

    const nonSteamWindow = {
      top: null as unknown,
      self: null as unknown,
      location: { hostname: "example.com", pathname: "/app/480/" },
    } as unknown as Window;
    (nonSteamWindow as { top: unknown }).top = nonSteamWindow;
    (nonSteamWindow as { self: unknown }).self = nonSteamWindow;
    expect(mountSemaver(nonSteamWindow, document)).toBeNull();
  });

  it("does not recreate existing semaver-download-card on repeated sync calls", () => {
    loadFixtureHtml(desktopFixture);
    syncSteamPurchaseCard(document, "/app/480/Spacewar/", () => {});
    const firstCard = document.querySelector(SEMAVER_CARD_TAG);
    expect(firstCard).not.toBeNull();

    syncSteamPurchaseCard(document, "/app/480/Spacewar/", () => {});
    const secondCard = document.querySelector(SEMAVER_CARD_TAG);
    expect(secondCard).toBe(firstCard);
  });
});
