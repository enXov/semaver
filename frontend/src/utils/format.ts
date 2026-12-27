const BYTE_UNITS = ["B", "KB", "MB", "GB", "TB", "PB"] as const;

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return "0 B";
  }
  let value = bytes;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < BYTE_UNITS.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  const decimals = unitIndex === 0 ? 0 : value >= 100 ? 1 : 2;
  return `${value.toFixed(decimals)} ${BYTE_UNITS[unitIndex] ?? "B"}`;
}

export function formatSpeed(bytesPerSec: number): string {
  if (!Number.isFinite(bytesPerSec) || bytesPerSec <= 0) {
    return "0.00 MB/s";
  }
  const mbPerSec = bytesPerSec / (1024 * 1024);
  if (mbPerSec >= 0.01) {
    return `${mbPerSec.toFixed(2)} MB/s`;
  }
  const kbPerSec = bytesPerSec / 1024;
  return `${kbPerSec.toFixed(1)} KB/s`;
}

export function formatPercent(percent: number): string {
  if (!Number.isFinite(percent) || percent <= 0) {
    return "0.0%";
  }
  const clamped = Math.min(100, Math.max(0, percent));
  return `${clamped.toFixed(1)}%`;
}

export function formatStatusLabel(status: string): string {
  switch (status) {
    case "queued":
      return "Queued";
    case "verifying":
      return "Verifying";
    case "downloading":
      return "Downloading";
    case "completed":
      return "Completed";
    case "failed":
      return "Failed";
    case "cancelled":
      return "Cancelled";
    default:
      return status;
  }
}

export function formatErrorMessage(err: unknown): string {
  if (err instanceof Error) {
    return err.message;
  }
  if (typeof err === "string") {
    return err;
  }
  try {
    return JSON.stringify(err);
  } catch {
    return "An unexpected error occurred.";
  }
}

const WINDOWS_RESERVED_RE = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i;
const FORBIDDEN_FOLDER_CHARS = new Set(["<", ">", ":", '"', "/", "\\", "|", "?", "*"]);

export function sanitizeGameFolderName(gameTitle: string, appId: number): string {
  let out = "";
  for (let i = 0; i < gameTitle.length; i += 1) {
    const ch = gameTitle[i] ?? "";
    const code = gameTitle.charCodeAt(i);
    if (code < 32 || FORBIDDEN_FOLDER_CHARS.has(ch)) {
      out += " ";
    } else {
      out += ch;
    }
  }
  const cleaned = out.replace(/\s+/g, " ").replace(/^[\s.]+|[\s.]+$/g, "");

  if (!cleaned || cleaned === "." || cleaned === "..") {
    return `App ${appId}`;
  }
  if (WINDOWS_RESERVED_RE.test(cleaned)) {
    return `${cleaned}_${appId}`;
  }
  return cleaned;
}
