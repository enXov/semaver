import {
  registerDownloadCard,
  SEMAVER_CARD_TAG,
  type SemaverDownloadCard,
} from "./components/download-card.js";
import { SEMAVER_OVERLAY_TAG } from "./components/app-overlay.js";
import type { SteamAppMetadata } from "./types.js";

const APP_ROUTE_RE = /^\/app\/(\d+)(?:\/|$)/;
const STEAM_HOST_RE = /^(?:[a-z0-9-]+\.)*steampowered\.com$/i;

export function isSteamStoreHostname(hostname: string): boolean {
  return STEAM_HOST_RE.test(hostname.trim());
}

export function parseSteamAppRoute(pathname: string): number | null {
  const match = APP_ROUTE_RE.exec(pathname);
  if (!match || !match[1]) {
    return null;
  }
  const appId = Number.parseInt(match[1], 10);
  return Number.isSafeInteger(appId) && appId > 0 ? appId : null;
}

export function extractSteamMetadata(
  doc: Document,
  routeAppId?: number | null,
): SteamAppMetadata | null {
  let appId = routeAppId ?? null;
  if (!appId) {
    const attrId = doc.querySelector("[data-appid]")?.getAttribute("data-appid");
    if (attrId) {
      const parsed = Number.parseInt(attrId, 10);
      if (Number.isSafeInteger(parsed) && parsed > 0) {
        appId = parsed;
      }
    }
  }

  if (!appId || appId <= 0) {
    return null;
  }

  const desktopTitle = doc.querySelector(".apphub_AppName")?.textContent?.trim();
  const mobileTitle = doc.querySelector("#appHubAppName")?.textContent?.trim();
  const ogTitle = doc
    .querySelector('meta[property="og:title"]')
    ?.getAttribute("content")
    ?.replace(/\s+on\s+Steam$/i, "")
    .trim();

  const gameTitle = desktopTitle || mobileTitle || ogTitle || `App ${appId}`;

  const headerImgEl = doc.querySelector<HTMLImageElement>("img.game_header_image_full");
  const headerAttrSrc = headerImgEl?.getAttribute("src")?.trim();
  const headerResolvedSrc = headerImgEl?.src?.trim();
  const ogImage = doc
    .querySelector('meta[property="og:image"]')
    ?.getAttribute("content")
    ?.trim();

  const headerImageUrl = headerAttrSrc || headerResolvedSrc || ogImage || null;

  return {
    appId,
    gameTitle,
    headerImageUrl,
  };
}

export function cleanupSteamPurchaseCards(doc: Document): void {
  doc.querySelectorAll(`${SEMAVER_CARD_TAG}, [data-semaver-card="true"]`).forEach((card) => {
    card.remove();
  });
}

function findFirstPurchaseCardTarget(doc: Document): HTMLElement | null {
  const scope: ParentNode = doc.querySelector("#game_area_purchase") ?? doc;
  const selectors = [
    ".game_area_purchase_game_wrapper:not(.dynamic_bundle_description)",
    ".game_area_purchase_game_wrapper",
    ".game_area_purchase_game",
  ];

  for (const selector of selectors) {
    const candidates = scope.querySelectorAll<HTMLElement>(selector);
    for (let i = 0; i < candidates.length; i += 1) {
      const el = candidates[i];
      if (
        el &&
        !el.hasAttribute("data-semaver-card") &&
        el.closest(`[data-semaver-card="true"], ${SEMAVER_CARD_TAG}`) === null
      ) {
        return el;
      }
    }
  }

  return null;
}

function extractPathname(locationInput: string): string {
  if (locationInput.startsWith("/")) {
    return locationInput.split(/[?#]/, 1)[0] ?? "/";
  }
  try {
    return new URL(locationInput, "https://store.steampowered.com").pathname;
  } catch {
    return locationInput;
  }
}

export function syncSteamPurchaseCard(
  doc: Document,
  locationHrefOrPathname: string,
  onOpenDownload: (metadata: SteamAppMetadata) => void,
): boolean {
  const pathname = extractPathname(locationHrefOrPathname);
  const appId = parseSteamAppRoute(pathname);
  if (!appId) {
    cleanupSteamPurchaseCards(doc);
    return false;
  }

  const metadata = extractSteamMetadata(doc, appId);
  if (!metadata) {
    return false;
  }

  const firstTarget = findFirstPurchaseCardTarget(doc);
  if (!firstTarget || !firstTarget.parentNode) {
    return false;
  }

  registerDownloadCard();

  const existingCard = doc.querySelector<SemaverDownloadCard>(
    `${SEMAVER_CARD_TAG}[data-app-id="${metadata.appId}"]`,
  );

  doc
    .querySelectorAll<SemaverDownloadCard>(`${SEMAVER_CARD_TAG}, [data-semaver-card="true"]`)
    .forEach((card) => {
      if (card !== existingCard) {
        card.remove();
      }
    });

  if (existingCard) {
    if (existingCard.nextElementSibling !== firstTarget) {
      firstTarget.parentNode.insertBefore(existingCard, firstTarget);
    }
    const current = existingCard.metadata;
    if (
      current.gameTitle !== metadata.gameTitle ||
      current.headerImageUrl !== metadata.headerImageUrl
    ) {
      existingCard.metadata = metadata;
    }
    return true;
  }

  const card = doc.createElement(SEMAVER_CARD_TAG) as SemaverDownloadCard;
  card.setAttribute("data-semaver-card", "true");
  card.metadata = metadata;
  card.addEventListener("semaver:open-download", (event) => {
    const detail = (event as CustomEvent<SteamAppMetadata>).detail ?? metadata;
    onOpenDownload(detail);
  });

  firstTarget.parentNode.insertBefore(card, firstTarget);
  return true;
}

function isSemaverNode(node: Node | null): boolean {
  if (!node || !(node instanceof Element)) {
    return false;
  }
  const tag = node.tagName.toLowerCase();
  if (tag === SEMAVER_CARD_TAG || tag === SEMAVER_OVERLAY_TAG) {
    return true;
  }
  return node.closest(`${SEMAVER_CARD_TAG}, ${SEMAVER_OVERLAY_TAG}`) !== null;
}

function allNodesAreSemaver(nodes: NodeList): boolean {
  for (let i = 0; i < nodes.length; i += 1) {
    if (!isSemaverNode(nodes[i] ?? null)) {
      return false;
    }
  }
  return true;
}

function mutationAffectsPurchaseArea(mutation: MutationRecord): boolean {
  const target = mutation.target;
  if (!(target instanceof Element)) {
    return false;
  }
  if (target.id === "game_area_purchase" || target.closest("#game_area_purchase") !== null) {
    return true;
  }
  for (let i = 0; i < mutation.removedNodes.length; i += 1) {
    const node = mutation.removedNodes[i];
    if (node instanceof Element) {
      const tag = node.tagName.toLowerCase();
      if (tag === SEMAVER_CARD_TAG || node.id === "game_area_purchase") {
        return true;
      }
    }
  }
  return false;
}

export interface ObserveSteamDomOptions {
  doc?: Document;
  win?: Window;
  onOpenDownload: (metadata: SteamAppMetadata) => void;
}

const MUTATION_THROTTLE_MS = 120;

export function observeSteamDom(options: ObserveSteamDomOptions): () => void {
  const doc = options.doc ?? document;
  const win = options.win ?? window;
  let stopped = false;
  let microtaskScheduled = false;
  let timerId: ReturnType<typeof setTimeout> | null = null;
  let lastMutationSyncAt = 0;
  let mountedAppId: number | null = null;
  let mountedCard: SemaverDownloadCard | null = null;

  const runSync = (): void => {
    microtaskScheduled = false;
    if (timerId !== null) {
      clearTimeout(timerId);
      timerId = null;
    }
    if (stopped) {
      return;
    }
    const pathname = win.location.pathname;
    const appId = parseSteamAppRoute(pathname);
    if (!appId) {
      if (mountedCard || mountedAppId !== null) {
        cleanupSteamPurchaseCards(doc);
        mountedCard = null;
        mountedAppId = null;
      }
      return;
    }

    const injected = syncSteamPurchaseCard(doc, pathname, options.onOpenDownload);
    if (injected) {
      mountedAppId = appId;
      mountedCard = doc.querySelector<SemaverDownloadCard>(
        `${SEMAVER_CARD_TAG}[data-app-id="${appId}"]`,
      );
    } else {
      mountedCard = null;
      mountedAppId = null;
    }
  };

  const scheduleImmediateSync = (): void => {
    if (stopped || microtaskScheduled) {
      return;
    }
    microtaskScheduled = true;
    queueMicrotask(runSync);
  };

  const scheduleThrottledSync = (): void => {
    if (stopped || microtaskScheduled) {
      return;
    }
    const now = Date.now();
    if (now - lastMutationSyncAt >= MUTATION_THROTTLE_MS) {
      lastMutationSyncAt = now;
      scheduleImmediateSync();
      return;
    }
    if (timerId === null) {
      timerId = setTimeout(() => {
        timerId = null;
        lastMutationSyncAt = Date.now();
        runSync();
      }, MUTATION_THROTTLE_MS);
    }
  };

  runSync();

  const observeTarget = doc.body ?? doc.documentElement;
  let observer: MutationObserver | null = null;
  if (observeTarget && typeof MutationObserver !== "undefined") {
    observer = new MutationObserver((mutations) => {
      if (stopped) {
        return;
      }

      const appId = parseSteamAppRoute(win.location.pathname);
      if (!appId) {
        if (mountedCard || mountedAppId !== null) {
          scheduleImmediateSync();
        }
        return;
      }

      const cardHealthy =
        mountedAppId === appId && mountedCard !== null && mountedCard.isConnected;

      let relevant = false;
      for (let i = 0; i < mutations.length; i += 1) {
        const mutation = mutations[i];
        if (!mutation) {
          continue;
        }
        if (isSemaverNode(mutation.target)) {
          continue;
        }
        if (
          mutation.addedNodes.length > 0 &&
          mutation.removedNodes.length === 0 &&
          allNodesAreSemaver(mutation.addedNodes)
        ) {
          continue;
        }
        if (
          mutation.removedNodes.length > 0 &&
          mutation.addedNodes.length === 0 &&
          allNodesAreSemaver(mutation.removedNodes)
        ) {
          continue;
        }
        if (cardHealthy && !mutationAffectsPurchaseArea(mutation)) {
          continue;
        }
        relevant = true;
        break;
      }

      if (relevant) {
        scheduleThrottledSync();
      }
    });
    observer.observe(observeTarget, { childList: true, subtree: true });
  }

  const onPopState = (): void => scheduleImmediateSync();
  win.addEventListener("popstate", onPopState);
  win.addEventListener("hashchange", onPopState);

  const origPushState = win.history.pushState.bind(win.history);
  const origReplaceState = win.history.replaceState.bind(win.history);

  win.history.pushState = function (
    data: unknown,
    unused: string,
    url?: string | URL | null,
  ): void {
    origPushState(data, unused, url);
    scheduleImmediateSync();
  };

  win.history.replaceState = function (
    data: unknown,
    unused: string,
    url?: string | URL | null,
  ): void {
    origReplaceState(data, unused, url);
    scheduleImmediateSync();
  };

  return () => {
    stopped = true;
    if (timerId !== null) {
      clearTimeout(timerId);
      timerId = null;
    }
    observer?.disconnect();
    win.removeEventListener("popstate", onPopState);
    win.removeEventListener("hashchange", onPopState);
    win.history.pushState = origPushState;
    win.history.replaceState = origReplaceState;
  };
}
