import type { KeyValidationResult } from "../types.js";

const HEX_64_RE = /^[0-9a-fA-F]{64}$/;

export function normalizeDepotKeyInput(raw: string): string {
  return raw.trim();
}

export function validateDepotKeyLocal(raw: string): KeyValidationResult {
  const trimmed = normalizeDepotKeyInput(raw);
  if (trimmed.length === 0) {
    return {
      valid: false,
      normalized: null,
      error: "Depot key is required (64 hexadecimal characters).",
    };
  }
  if (trimmed.length !== 64) {
    return {
      valid: false,
      normalized: null,
      error: `Depot key must be exactly 64 hex characters (currently ${trimmed.length}/64).`,
    };
  }
  if (!HEX_64_RE.test(trimmed)) {
    return {
      valid: false,
      normalized: null,
      error: "Depot key must contain only hexadecimal characters (0-9, a-f).",
    };
  }
  return {
    valid: true,
    normalized: trimmed.toLowerCase(),
    error: null,
  };
}

export function isValidMaxDownloads(value: string): { valid: boolean; parsed: number | null; error: string | null } {
  const trimmed = value.trim();
  if (trimmed === "") {
    return { valid: true, parsed: null, error: null };
  }
  if (!/^\d+$/.test(trimmed)) {
    return { valid: false, parsed: null, error: "Max concurrent downloads must be a whole number (1-32)." };
  }
  const num = Number(trimmed);
  if (!Number.isInteger(num) || num < 1 || num > 32) {
    return { valid: false, parsed: null, error: "Max concurrent downloads must be between 1 and 32." };
  }
  return { valid: true, parsed: num, error: null };
}
