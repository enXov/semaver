# Semaver

> **Proof-of-Concept / Showcase Notice**
>
> **Semaver** is a one-off proof-of-concept and showcase project built with Tauri v2 and [`steam-depot-downloader-mod`](https://crates.io/crates/steam-depot-downloader-mod).
> **This project will not receive ongoing maintenance, bug fixes, or new features.**
> If you find it useful as a starting point, feel free to **fork** it and take it in your own direction—or if you don't want to continue this codebase directly, feel free to take the core idea and add it to your own project.

---

## Overview & Scope

Semaver opens the Steam Store directly inside a single Tauri v2 WebView (`https://store.steampowered.com`) and injects an isolated Shadow DOM interface onto `/app/<app_id>/...` game pages:

- Inserts a matching Steam-themed **Download** card directly above the Steam Store purchase card.
- Provides a two-step Shadow DOM modal to load one or more local `.manifest` files and enter their corresponding 64-character hex depot keys.
- Downloads and verifies depot content into a game-named subfolder via [`steam-depot-downloader-mod`](https://crates.io/crates/steam-depot-downloader-mod) (`0.3` from crates.io).
- Displays a Steam-client-style fixed bottom download status bar and an expandable Downloads drawer with progress, speed (MB/s), cancellation, verification/retry, and folder opening on desktop.

### Scope Boundaries

- Only user-supplied local `.manifest` files and manually entered 64-hex depot keys are supported.
- No `.lua` script parsing, no Steam account login, no external key/manifest scraping, and no DRM bypass or modification.

## Cross-Platform Support

Semaver is built with **Tauri v2** to run cross-platform across **Linux, Windows, macOS, and Android** from a single codebase.

### Why Android?

In many countries, home broadband connections still suffer from **strict ISP data caps, slow or unreliable lines, or frequent power outages**. Because of that, people often rely on their phones—using unlimited/cheaper mobile data plans, off-peak mobile packages, public Wi-Fi, or battery power—to download large game files and later transfer them to a PC. Supporting **Android** alongside desktop lets users run the exact same local manifest + depot key download workflow directly on their phone without needing a desktop computer powered on or hooked up to a metered home modem.

---

## Screenshots

![Steam Store Download Card](screenshots/1.png)

| Step 1 — Add `.manifest` Files | Step 2 — Depot Keys & Options |
| :---: | :---: |
| ![Add manifest files modal](screenshots/2.png) | ![Depot keys and options modal](screenshots/3.png) |

![Active Downloads Drawer](screenshots/4.png)

---

## Building from Source

### Common Prerequisites

- **Node.js** (20+) & **npm**
- **Rust** (`1.89+` recommended, edition 2021/2024)
- **Tauri v2 CLI** (installed locally via `npm install`)

First, install frontend dependencies and build the injectable script bundle:

```bash
npm install
npm run build
```

---

### Linux

Install Tauri v2 system dependencies (example for Debian/Ubuntu; see Tauri docs for Fedora/Arch):

```bash
sudo apt update
sudo apt install -y \
  libwebkit2gtk-4.1-dev \
  build-essential \
  curl \
  wget \
  file \
  libxdo-dev \
  libssl-dev \
  libayatana-appindicator3-dev \
  librsvg2-dev
```

Run in dev mode or build a bundle:

```bash
npx tauri dev
npx tauri build
```

---

### Windows

1. Install **Visual Studio C++ Build Tools** (Desktop development with C++).
2. Ensure **WebView2** Runtime is installed (pre-installed on Windows 10/11).
3. Run:

```powershell
npm install
npx tauri dev
npx tauri build
```

---

### macOS

1. Install Xcode Command Line Tools (`xcode-select --install`).
2. Run:

```bash
npm install
npx tauri dev
npx tauri build
```

---

### Android

1. Install **Android Studio** / **Android SDK** (API 24+ min, target SDK 34+) and **NDK**, and set `ANDROID_HOME` and `NDK_HOME`.
2. Add Rust Android targets:

```bash
rustup target add aarch64-linux-android armv7-linux-androideabi x86_64-linux-android i686-linux-android
```

3. Initialize and build the Android project with Tauri v2:

```bash
npm install
npx tauri android init
npx tauri android dev
npx tauri android build
```

> **Note:** On Android, downloads are saved to the app's external Downloads directory (`getExternalFilesDir(DIRECTORY_DOWNLOADS)/Semaver/<Game Name>` via Tauri's `download_dir` path resolver), and desktop-only folder picker / "Open Folder" controls are hidden automatically.

---

## Development Checks

```bash
npm run typecheck
npm run lint
npm test
npm run build
cargo test --manifest-path src-tauri/Cargo.toml
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
```

---

## License

Licensed under the **GNU General Public License v2.0 (`GPL-2.0-only`)**. See [`LICENSE`](LICENSE) for the full license text.
