use std::collections::HashMap;
use std::path::{Path, PathBuf};

use steam_depot_downloader_mod::DepotManifest;

use crate::types::{
    KeyValidationResult, ParsedManifestSummary, PickedManifestItem, StartDownloadInput,
};

pub const DEFAULT_MAX_DOWNLOADS: usize = 8;
pub const MIN_MAX_DOWNLOADS: usize = 1;
pub const MAX_MAX_DOWNLOADS: usize = 32;
pub const MAX_MANIFEST_FILE_BYTES: u64 = 64 * 1024 * 1024;

fn is_windows_reserved_name(name: &str) -> bool {
    let upper = name.to_ascii_uppercase();
    let stem = upper.split('.').next().unwrap_or(&upper);
    matches!(
        stem,
        "CON"
            | "PRN"
            | "AUX"
            | "NUL"
            | "COM1"
            | "COM2"
            | "COM3"
            | "COM4"
            | "COM5"
            | "COM6"
            | "COM7"
            | "COM8"
            | "COM9"
            | "LPT1"
            | "LPT2"
            | "LPT3"
            | "LPT4"
            | "LPT5"
            | "LPT6"
            | "LPT7"
            | "LPT8"
            | "LPT9"
    )
}

#[must_use]
pub fn sanitize_game_folder_name(game_title: &str, app_id: u32) -> String {
    let mut cleaned = String::with_capacity(game_title.len());
    let mut prev_space = false;

    for ch in game_title.chars() {
        let forbidden = ch.is_control()
            || matches!(ch, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*');
        if forbidden || ch.is_whitespace() {
            if !prev_space && !cleaned.is_empty() {
                cleaned.push(' ');
                prev_space = true;
            }
        } else {
            cleaned.push(ch);
            prev_space = false;
        }
    }

    let trimmed = cleaned.trim_matches(|c: char| c.is_whitespace() || c == '.');
    if trimmed.is_empty() || trimmed == "." || trimmed == ".." {
        return format!("App {app_id}");
    }

    if is_windows_reserved_name(trimmed) {
        return format!("{trimmed}_{app_id}");
    }

    trimmed.to_owned()
}

#[must_use]
pub fn resolve_game_output_dir(base_dir: &str, game_title: &str, app_id: u32) -> PathBuf {
    let base = PathBuf::from(base_dir.trim());
    let folder_name = sanitize_game_folder_name(game_title, app_id);

    let already_in_game_folder = base
        .file_name()
        .and_then(|n| n.to_str())
        .is_some_and(|existing| existing.eq_ignore_ascii_case(&folder_name));

    if already_in_game_folder {
        base
    } else {
        base.join(folder_name)
    }
}

pub fn read_and_parse_manifest_path(path: &Path) -> PickedManifestItem {
    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .map(str::to_owned)
        .unwrap_or_else(|| path.to_string_lossy().into_owned());

    let metadata = match std::fs::metadata(path) {
        Ok(meta) => meta,
        Err(err) => {
            return PickedManifestItem {
                file_name,
                bytes: Vec::new(),
                summary: None,
                error: Some(format!("Failed to inspect file: {err}")),
            };
        }
    };

    if !metadata.is_file() {
        return PickedManifestItem {
            file_name,
            bytes: Vec::new(),
            summary: None,
            error: Some("Dropped item is not a regular file.".to_owned()),
        };
    }

    if metadata.len() > MAX_MANIFEST_FILE_BYTES {
        return PickedManifestItem {
            file_name,
            bytes: Vec::new(),
            summary: None,
            error: Some("File exceeds maximum manifest size (64 MiB).".to_owned()),
        };
    }

    let bytes = match std::fs::read(path) {
        Ok(data) => data,
        Err(err) => {
            return PickedManifestItem {
                file_name,
                bytes: Vec::new(),
                summary: None,
                error: Some(format!("Failed to read file: {err}")),
            };
        }
    };

    match parse_manifest_bytes(&file_name, &bytes) {
        Ok(summary) => PickedManifestItem {
            file_name,
            bytes,
            summary: Some(summary),
            error: None,
        },
        Err(err) => PickedManifestItem {
            file_name,
            bytes: Vec::new(),
            summary: None,
            error: Some(err),
        },
    }
}

pub fn parse_manifest_bytes(file_name: &str, bytes: &[u8]) -> Result<ParsedManifestSummary, String> {
    if bytes.is_empty() {
        return Err(format!("Manifest '{file_name}' is empty."));
    }

    let manifest = DepotManifest::from_bytes(bytes)
        .map_err(|err| format!("Failed to parse manifest '{file_name}': {err}"))?;

    let files_count = manifest
        .files()
        .iter()
        .filter(|file| !file.is_directory())
        .count();

    Ok(ParsedManifestSummary {
        file_name: file_name.to_owned(),
        depot_id: manifest.depot_id(),
        manifest_gid: manifest.manifest_gid().to_string(),
        creation_unix: manifest.creation_unix(),
        filenames_encrypted: manifest.filenames_encrypted(),
        files_count,
        total_size_uncompressed: manifest.total_size_uncompressed(),
        total_size_compressed: manifest.total_size_compressed(),
    })
}

pub fn validate_depot_key_str(key: &str) -> KeyValidationResult {
    let trimmed = key.trim();
    if trimmed.len() != 64 {
        return KeyValidationResult {
            valid: false,
            normalized: None,
            error: Some(format!(
                "Depot key must be exactly 64 hex characters (got {}).",
                trimmed.len()
            )),
        };
    }

    if !trimmed.chars().all(|c| c.is_ascii_hexdigit()) {
        return KeyValidationResult {
            valid: false,
            normalized: None,
            error: Some("Depot key must contain only hexadecimal characters (0-9, a-f).".to_owned()),
        };
    }

    KeyValidationResult {
        valid: true,
        normalized: Some(trimmed.to_ascii_lowercase()),
        error: None,
    }
}

#[derive(Debug, Clone)]
pub struct ValidatedDepot {
    pub summary: ParsedManifestSummary,
    pub manifest_bytes: Vec<u8>,
    pub normalized_key: String,
}

#[derive(Debug, Clone)]
pub struct ValidatedStartInput {
    pub app_id: u32,
    pub game_title: String,
    pub header_image_url: Option<String>,
    pub output_dir: String,
    pub max_downloads: usize,
    pub depots: Vec<ValidatedDepot>,
}

pub fn validate_start_download_input(
    input: &StartDownloadInput,
) -> Result<ValidatedStartInput, String> {
    if input.app_id == 0 {
        return Err("App ID must be greater than zero.".to_owned());
    }

    let output_dir = input.output_dir.trim();
    if output_dir.is_empty() {
        return Err("Output directory must not be empty.".to_owned());
    }

    if input.depots.is_empty() {
        return Err("At least one depot manifest and key must be provided.".to_owned());
    }

    let max_downloads = input
        .max_downloads
        .unwrap_or(DEFAULT_MAX_DOWNLOADS)
        .clamp(MIN_MAX_DOWNLOADS, MAX_MAX_DOWNLOADS);

    let mut seen_depots: HashMap<u32, String> = HashMap::with_capacity(input.depots.len());
    let mut validated_depots = Vec::with_capacity(input.depots.len());

    for depot in &input.depots {
        let summary = parse_manifest_bytes(&depot.file_name, &depot.manifest_bytes)?;
        if let Some(existing_file) = seen_depots.insert(summary.depot_id, depot.file_name.clone()) {
            return Err(format!(
                "Duplicate depot ID {} in '{}' and '{}'.",
                summary.depot_id, existing_file, depot.file_name
            ));
        }

        let key_check = validate_depot_key_str(&depot.depot_key);
        let normalized_key = key_check.normalized.ok_or_else(|| {
            format!(
                "Invalid depot key for depot {} ('{}'): {}",
                summary.depot_id,
                depot.file_name,
                key_check
                    .error
                    .unwrap_or_else(|| "invalid 64-hex key".to_owned())
            )
        })?;

        validated_depots.push(ValidatedDepot {
            summary,
            manifest_bytes: depot.manifest_bytes.clone(),
            normalized_key,
        });
    }

    let game_title = {
        let trimmed = input.game_title.trim();
        if trimmed.is_empty() {
            format!("App {}", input.app_id)
        } else {
            trimmed.to_owned()
        }
    };

    let resolved_output_dir = resolve_game_output_dir(output_dir, &game_title, input.app_id)
        .to_string_lossy()
        .into_owned();

    Ok(ValidatedStartInput {
        app_id: input.app_id,
        game_title,
        header_image_url: input
            .header_image_url
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned),
        output_dir: resolved_output_dir,
        max_downloads,
        depots: validated_depots,
    })
}

#[cfg(test)]
pub(crate) mod tests {
    use std::io::Write;

    use super::*;
    use crate::types::DepotDownloadInput;

    pub(crate) const SYNTHETIC_DEPOT_KEY: &str =
        "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";

    fn encode_varint(mut v: u64, out: &mut Vec<u8>) {
        loop {
            let mut byte = (v & 0x7F) as u8;
            v >>= 7;
            if v != 0 {
                byte |= 0x80;
            }
            out.push(byte);
            if v == 0 {
                break;
            }
        }
    }

    fn push_varint_field(field: u32, val: u64, out: &mut Vec<u8>) {
        encode_varint(u64::from(field) << 3, out);
        encode_varint(val, out);
    }

    fn push_bytes_field(field: u32, data: &[u8], out: &mut Vec<u8>) {
        encode_varint((u64::from(field) << 3) | 2, out);
        encode_varint(data.len() as u64, out);
        out.extend_from_slice(data);
    }

    fn push_fixed32_field(field: u32, val: u32, out: &mut Vec<u8>) {
        encode_varint((u64::from(field) << 3) | 5, out);
        out.extend_from_slice(&val.to_le_bytes());
    }

    pub(crate) fn synthetic_manifest_bytes(depot_id: u32, manifest_gid: u64) -> Vec<u8> {
        let mut chunk = Vec::new();
        push_bytes_field(1, &[0x33; 20], &mut chunk);
        push_fixed32_field(2, 0x1234_5678, &mut chunk);
        push_varint_field(3, 0, &mut chunk);
        push_varint_field(4, 1024, &mut chunk);
        push_varint_field(5, 512, &mut chunk);

        let mut file_mapping = Vec::new();
        push_bytes_field(1, b"game.bin", &mut file_mapping);
        push_varint_field(2, 1024, &mut file_mapping);
        push_varint_field(3, 0, &mut file_mapping);
        push_bytes_field(4, &[0x11; 20], &mut file_mapping);
        push_bytes_field(5, &[0x22; 20], &mut file_mapping);
        push_bytes_field(6, &chunk, &mut file_mapping);

        let mut payload = Vec::new();
        push_bytes_field(1, &file_mapping, &mut payload);

        let mut metadata = Vec::new();
        push_varint_field(1, u64::from(depot_id), &mut metadata);
        push_varint_field(2, manifest_gid, &mut metadata);
        push_varint_field(3, 1_700_000_000, &mut metadata);
        push_varint_field(4, 0, &mut metadata);
        push_varint_field(5, 1024, &mut metadata);
        push_varint_field(6, 512, &mut metadata);
        push_varint_field(7, 1, &mut metadata);
        push_varint_field(8, 0, &mut metadata);
        push_varint_field(9, 0, &mut metadata);

        let mut out = Vec::new();
        out.extend_from_slice(&0x71F6_17D0_u32.to_le_bytes());
        out.extend_from_slice(&(payload.len() as u32).to_le_bytes());
        out.extend_from_slice(&payload);
        out.extend_from_slice(&0x1F48_12BE_u32.to_le_bytes());
        out.extend_from_slice(&(metadata.len() as u32).to_le_bytes());
        out.extend_from_slice(&metadata);
        out.extend_from_slice(&0x1B81_B817_u32.to_le_bytes());
        out.extend_from_slice(&0_u32.to_le_bytes());
        out.extend_from_slice(&0x32C4_15AB_u32.to_le_bytes());
        out
    }

    #[test]
    fn parses_synthetic_manifest_fixture() {
        let bytes = synthetic_manifest_bytes(481, 3_183_503_801_510_301_321);
        let summary = parse_manifest_bytes("depot_481.manifest", &bytes).expect("parse");

        assert_eq!(summary.depot_id, 481);
        assert_eq!(summary.manifest_gid, "3183503801510301321");
        assert!(!summary.filenames_encrypted);
        assert_eq!(summary.files_count, 1);
        assert_eq!(summary.total_size_uncompressed, 1024);
    }

    #[test]
    fn rejects_empty_and_corrupt_manifests() {
        let empty_err = parse_manifest_bytes("empty.manifest", b"").unwrap_err();
        assert!(empty_err.contains("empty"));

        let bad_err = parse_manifest_bytes("bad.manifest", b"not a steam manifest").unwrap_err();
        assert!(bad_err.contains("bad.manifest"));
    }

    #[test]
    fn validates_hex_key_and_rejects_invalid_keys() {
        let with_whitespace = format!("  {}\n\r\t", SYNTHETIC_DEPOT_KEY.to_ascii_uppercase());

        let ok = validate_depot_key_str(&with_whitespace);
        assert!(ok.valid);
        assert_eq!(ok.normalized.as_deref(), Some(SYNTHETIC_DEPOT_KEY));
        assert!(ok.error.is_none());

        let short = validate_depot_key_str("abcd");
        assert!(!short.valid);
        assert!(short.normalized.is_none());
        assert!(short.error.as_deref().unwrap_or_default().contains("64"));

        let non_hex = validate_depot_key_str(&format!("{}z", "a".repeat(63)));
        assert!(!non_hex.valid);
        assert!(non_hex.normalized.is_none());
        assert!(non_hex
            .error
            .as_deref()
            .unwrap_or_default()
            .contains("hexadecimal"));
    }

    #[test]
    fn rejects_duplicate_depot_id_in_start_download() {
        let manifest_bytes = synthetic_manifest_bytes(481, 3_183_503_801_510_301_321);
        let key = SYNTHETIC_DEPOT_KEY.to_owned();

        let input = StartDownloadInput {
            app_id: 480,
            game_title: "Spacewar".to_owned(),
            header_image_url: None,
            output_dir: "/tmp/spacewar".to_owned(),
            max_downloads: Some(100),
            depots: vec![
                DepotDownloadInput {
                    file_name: "a.manifest".to_owned(),
                    manifest_bytes: manifest_bytes.clone(),
                    depot_key: key.clone(),
                },
                DepotDownloadInput {
                    file_name: "b.manifest".to_owned(),
                    manifest_bytes,
                    depot_key: key,
                },
            ],
        };

        let err = validate_start_download_input(&input).unwrap_err();
        assert!(err.contains("481"));
        assert!(err.contains("a.manifest"));
        assert!(err.contains("b.manifest"));
    }

    #[test]
    fn clamps_max_downloads_and_normalizes_keys() {
        let manifest_bytes = synthetic_manifest_bytes(481, 3_183_503_801_510_301_321);
        let key = SYNTHETIC_DEPOT_KEY;

        let input = StartDownloadInput {
            app_id: 480,
            game_title: "  Spacewar ".to_owned(),
            header_image_url: Some("  ".to_owned()),
            output_dir: " /tmp/spacewar ".to_owned(),
            max_downloads: Some(99),
            depots: vec![DepotDownloadInput {
                file_name: "depot_481.manifest".to_owned(),
                manifest_bytes,
                depot_key: format!(" {} \n", key.to_ascii_uppercase()),
            }],
        };

        let validated = validate_start_download_input(&input).expect("valid");
        assert_eq!(validated.max_downloads, MAX_MAX_DOWNLOADS);
        assert_eq!(validated.game_title, "Spacewar");
        assert_eq!(validated.header_image_url, None);
        assert_eq!(validated.output_dir, "/tmp/spacewar");
        assert_eq!(validated.depots[0].normalized_key, key);
    }

    #[test]
    fn reads_and_parses_manifest_path_and_rejects_directories() {
        let mut tmp = tempfile::NamedTempFile::new().expect("create temp manifest");
        tmp.write_all(&synthetic_manifest_bytes(481, 3_183_503_801_510_301_321))
            .expect("write temp manifest");
        tmp.flush().expect("flush");

        let ok = read_and_parse_manifest_path(tmp.path());
        assert!(ok.error.is_none());
        assert!(!ok.bytes.is_empty());
        assert_eq!(ok.summary.as_ref().map(|s| s.depot_id), Some(481));

        let dir_item = read_and_parse_manifest_path(Path::new(env!("CARGO_MANIFEST_DIR")));
        assert!(dir_item.summary.is_none());
        assert!(dir_item.bytes.is_empty());
        assert!(dir_item
            .error
            .as_deref()
            .unwrap_or_default()
            .contains("regular file"));
    }

    #[test]
    fn resolves_sanitized_game_subfolder_without_double_nesting() {
        assert_eq!(
            resolve_game_output_dir("/downloads/Semaver", "Palworld", 1623730),
            PathBuf::from("/downloads/Semaver").join("Palworld")
        );
        assert_eq!(
            resolve_game_output_dir("/downloads/Semaver", "Cyberpunk: 2077 / DLC?", 1091500),
            PathBuf::from("/downloads/Semaver").join("Cyberpunk 2077 DLC")
        );
        assert_eq!(
            resolve_game_output_dir("/downloads/Semaver/Palworld", "Palworld", 1623730),
            PathBuf::from("/downloads/Semaver/Palworld")
        );
        assert_eq!(
            sanitize_game_folder_name("CON", 480),
            "CON_480"
        );
        assert_eq!(
            sanitize_game_folder_name("///...", 480),
            "App 480"
        );
    }
}
