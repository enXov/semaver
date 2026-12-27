import {
  registerAppOverlay,
  SEMAVER_OVERLAY_TAG,
  type SemaverAppOverlay,
} from "./components/app-overlay.js";
import { isSteamStoreHostname, observeSteamDom } from "./steam-dom.js";

declare global {
  interface Window {
    __SEMAVER_MOUNTED__?: boolean;
  }
}

export function mountSemaver(win: Window = window, doc: Document = document): (() => void) | null {
  if (win.top !== win.self) {
    return null;
  }
  if (!isSteamStoreHostname(win.location.hostname)) {
    return null;
  }
  if (win.__SEMAVER_MOUNTED__) {
    return null;
  }
  win.__SEMAVER_MOUNTED__ = true;

  registerAppOverlay();

  let overlay = doc.querySelector<SemaverAppOverlay>(SEMAVER_OVERLAY_TAG);
  if (!overlay) {
    overlay = doc.createElement(SEMAVER_OVERLAY_TAG) as SemaverAppOverlay;
    const mountTarget = doc.body ?? doc.documentElement;
    mountTarget.append(overlay);
  }

  const stopObserver = observeSteamDom({
    doc,
    win,
    onOpenDownload: (metadata) => {
      overlay?.openModal(metadata);
    },
  });

  return () => {
    stopObserver();
    overlay?.remove();
    delete win.__SEMAVER_MOUNTED__;
  };
}

export function bootstrapSemaver(): void {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return;
  }
  if (window.top !== window.self) {
    return;
  }
  if (!isSteamStoreHostname(window.location.hostname)) {
    return;
  }

  if (document.readyState === "loading") {
    document.addEventListener(
      "DOMContentLoaded",
      () => {
        mountSemaver(window, document);
      },
      { once: true },
    );
  } else {
    mountSemaver(window, document);
  }
}

bootstrapSemaver();
