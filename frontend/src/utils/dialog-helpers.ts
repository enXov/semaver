export function supportsDialogClosedBy(): boolean {
  return (
    typeof HTMLDialogElement !== "undefined" &&
    "closedBy" in HTMLDialogElement.prototype
  );
}

export function openModalDialog(dialog: HTMLDialogElement): void {
  if (dialog.open) {
    return;
  }
  if (typeof dialog.showModal === "function") {
    dialog.showModal();
  } else {
    // Fallback only for incomplete test DOM environments such as jsdom if showModal is absent
    dialog.setAttribute("open", "");
  }
}

export function closeModalDialog(dialog: HTMLDialogElement, returnValue = ""): void {
  if (!dialog.open && !dialog.hasAttribute("open")) {
    return;
  }
  if (typeof dialog.close === "function") {
    dialog.close(returnValue);
  } else {
    dialog.returnValue = returnValue;
    dialog.removeAttribute("open");
    dialog.dispatchEvent(new Event("close"));
  }
}

export function attachLightDismissFallback(dialog: HTMLDialogElement): () => void {
  if (supportsDialogClosedBy()) {
    return () => {};
  }

  const isOutside = (event: PointerEvent | MouseEvent): boolean => {
    const rect = dialog.getBoundingClientRect();
    return (
      event.clientX < rect.left ||
      event.clientX > rect.right ||
      event.clientY < rect.top ||
      event.clientY > rect.bottom
    );
  };

  let pressedOutside = false;

  const onPointerDown = (event: PointerEvent): void => {
    if (event.target !== dialog) {
      pressedOutside = false;
      return;
    }
    pressedOutside = isOutside(event);
  };

  const onPointerUp = (event: PointerEvent): void => {
    if (pressedOutside && event.target === dialog && isOutside(event)) {
      closeModalDialog(dialog);
    }
    pressedOutside = false;
  };

  dialog.addEventListener("pointerdown", onPointerDown);
  dialog.addEventListener("pointerup", onPointerUp);

  return () => {
    dialog.removeEventListener("pointerdown", onPointerDown);
    dialog.removeEventListener("pointerup", onPointerUp);
  };
}

export function supportsUserInvalid(): boolean {
  try {
    return typeof CSS !== "undefined" && typeof CSS.supports === "function" && CSS.supports("selector(:user-invalid)");
  } catch {
    return false;
  }
}

function linkErrorId(el: HTMLElement, shown: boolean, shadowRoot: ShadowRoot): void {
  const errorId = el.dataset.error;
  if (!errorId) {
    return;
  }
  const errorEl = shadowRoot.getElementById(errorId);
  if (errorEl) {
    errorEl.classList.toggle("is-visible", shown);
  }
  const existing = (el.getAttribute("aria-describedby") ?? "")
    .split(/\s+/)
    .filter((id) => id.length > 0 && id !== errorId);
  if (shown) {
    existing.push(errorId);
  }
  if (existing.length > 0) {
    el.setAttribute("aria-describedby", existing.join(" "));
  } else {
    el.removeAttribute("aria-describedby");
  }
}

export interface ValidationSyncController {
  syncField(el: HTMLInputElement, announce?: boolean): void;
  resetField(el: HTMLInputElement): void;
  markSubmitted(root: ShadowRoot | HTMLElement): HTMLInputElement | null;
  destroy(): void;
}

export function createValidationSyncController(shadowRoot: ShadowRoot): ValidationSyncController {
  const announcer = document.createElement("div");
  announcer.setAttribute("aria-live", "polite");
  announcer.className = "visually-hidden";
  shadowRoot.append(announcer);

  const dirtyState = new WeakMap<HTMLInputElement, { hasInteracted: boolean; hasBlurred: boolean }>();
  const flagged = new WeakSet<HTMLInputElement>();
  const announced = new WeakSet<HTMLInputElement>();
  let announceTimer: ReturnType<typeof setTimeout> | undefined;
  let announcedField: HTMLInputElement | null = null;
  const nativeUserInvalid = supportsUserInvalid();

  const spokenText = (node: HTMLElement): string => {
    const copy = node.cloneNode(true) as HTMLElement;
    copy.querySelectorAll('[aria-hidden="true"]').forEach((n) => n.remove());
    copy.querySelectorAll('[role="img"][aria-label]').forEach((n) => {
      n.replaceWith(`${n.getAttribute("aria-label") ?? "Error"}: `);
    });
    return (copy.textContent ?? "").replace(/\s+/g, " ").trim();
  };

  const announceError = (el: HTMLInputElement): void => {
    const errorId = el.dataset.error;
    if (!errorId) {
      return;
    }
    const errorEl = shadowRoot.getElementById(errorId);
    if (!errorEl) {
      return;
    }
    const labelText = el.getAttribute("aria-label") ?? "";
    const prefix = labelText ? `${labelText}: ` : "";
    if (announceTimer !== undefined) {
      clearTimeout(announceTimer);
    }
    announcer.textContent = "";
    announcedField = el;
    announceTimer = setTimeout(() => {
      announcer.textContent = `${prefix}${spokenText(errorEl)}`;
    }, 500);
  };

  const isFieldUserInvalid = (el: HTMLInputElement): boolean => {
    if (nativeUserInvalid) {
      try {
        if (el.matches(":user-invalid")) {
          return true;
        }
      } catch {
        // Fallback below if selector evaluation fails in jsdom
      }
    }
    const state = dirtyState.get(el);
    return Boolean(state?.hasInteracted && state?.hasBlurred && !el.validity.valid);
  };

  const syncField = (el: HTMLInputElement, announce = false): void => {
    const invalid = isFieldUserInvalid(el);
    const state = dirtyState.get(el);
    const showValid = Boolean(state?.hasInteracted && state?.hasBlurred && el.validity.valid);

    if (!nativeUserInvalid || invalid || showValid) {
      el.classList.toggle("user-invalid-fallback", invalid);
      el.classList.toggle("user-valid-fallback", showValid);
    }

    if (invalid) {
      if (announce && !announced.has(el)) {
        announceError(el);
        announced.add(el);
      }
      el.setAttribute("aria-invalid", "true");
      linkErrorId(el, true, shadowRoot);
      flagged.add(el);
    } else if (flagged.has(el) || el.getAttribute("aria-invalid") !== "true") {
      el.setAttribute("aria-invalid", "false");
      linkErrorId(el, false, shadowRoot);
      flagged.delete(el);
      announced.delete(el);
      if (announcedField === el) {
        if (announceTimer !== undefined) {
          clearTimeout(announceTimer);
        }
        announcer.textContent = "";
      }
    }
  };

  const resetField = (el: HTMLInputElement): void => {
    dirtyState.delete(el);
    flagged.delete(el);
    announced.delete(el);
    el.classList.remove("user-invalid-fallback", "user-valid-fallback");
    el.setAttribute("aria-invalid", "false");
    linkErrorId(el, false, shadowRoot);
  };

  const onBlur = (event: Event): void => {
    const target = event.target;
    if (!(target instanceof HTMLInputElement)) {
      return;
    }
    const state = dirtyState.get(target) ?? { hasInteracted: false, hasBlurred: false };
    state.hasBlurred = true;
    dirtyState.set(target, state);
    if (state.hasInteracted) {
      syncField(target, true);
    }
  };

  const onInput = (event: Event): void => {
    const target = event.target;
    if (!(target instanceof HTMLInputElement)) {
      return;
    }
    const state = dirtyState.get(target) ?? { hasInteracted: false, hasBlurred: false };
    state.hasInteracted = true;
    dirtyState.set(target, state);
    if (state.hasBlurred || target.getAttribute("aria-invalid") === "true") {
      syncField(target, false);
    }
  };

  const onInvalid = (event: Event): void => {
    const target = event.target;
    if (!(target instanceof HTMLInputElement)) {
      return;
    }
    dirtyState.set(target, { hasInteracted: true, hasBlurred: true });
    announced.add(target);
    syncField(target, false);
  };

  shadowRoot.addEventListener("blur", onBlur, true);
  shadowRoot.addEventListener("input", onInput);
  shadowRoot.addEventListener("invalid", onInvalid, true);

  return {
    syncField,
    resetField,
    markSubmitted(root: ShadowRoot | HTMLElement): HTMLInputElement | null {
      let firstInvalid: HTMLInputElement | null = null;
      const inputs = root.querySelectorAll<HTMLInputElement>("input[data-error]");
      inputs.forEach((input) => {
        if (!input.validity.valid) {
          dirtyState.set(input, { hasInteracted: true, hasBlurred: true });
          announced.add(input);
          syncField(input, false);
          if (!firstInvalid) {
            firstInvalid = input;
          }
        } else {
          syncField(input, false);
        }
      });
      return firstInvalid;
    },
    destroy(): void {
      if (announceTimer !== undefined) {
        clearTimeout(announceTimer);
      }
      shadowRoot.removeEventListener("blur", onBlur, true);
      shadowRoot.removeEventListener("input", onInput);
      shadowRoot.removeEventListener("invalid", onInvalid, true);
      announcer.remove();
    },
  };
}
