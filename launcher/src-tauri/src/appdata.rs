use std::fs::{self, File};
use std::io::{self, Cursor, Read, Write};
use std::path::{Component, Path, PathBuf};
use std::time::Duration;

use reqwest::blocking::Client;
use serde::Deserialize;
use zip::ZipArchive;

const GITHUB_RELEASES_LATEST: &str = "https://api.github.com/repos/Valkrith/Luma/releases/latest";
const MAX_DOWNLOAD_BYTES: u64 = 256 * 1024 * 1024;

#[derive(Deserialize)]
struct ReleasePayload {
    #[serde(default)]
    assets: Vec<ReleaseAsset>,
}

#[derive(Deserialize)]
struct ReleaseAsset {
    name: String,
    browser_download_url: String,
}

/// Returns `%LOCALAPPDATA%\Luma` on Windows (or `$XDG_CACHE_HOME/Luma` / `~/.cache/Luma` elsewhere).
pub fn luma_appdata_dir() -> Option<PathBuf> {
    std::env::var_os("LOCALAPPDATA")
        .filter(|v| !v.is_empty())
        .map(|v| PathBuf::from(v).join("Luma"))
        .or_else(|| {
            std::env::var_os("XDG_CACHE_HOME")
                .filter(|v| !v.is_empty())
                .map(|v| PathBuf::from(v).join("Luma"))
        })
        .or_else(|| {
            std::env::var_os("HOME")
                .filter(|v| !v.is_empty())
                .map(|v| PathBuf::from(v).join(".cache").join("Luma"))
        })
}

fn is_luma_core_exe(name_lower: &str) -> bool {
    matches!(name_lower, "luma.exe" | "larp.exe" | "vodka.exe")
        || (name_lower.ends_with(".exe") && name_lower.starts_with("luma-v"))
}

fn has_core_in(dir: &Path) -> bool {
    if dir.join("luma.exe").is_file() || dir.join("larp.exe").is_file() {
        return true;
    }
    fs::read_dir(dir).into_iter().flatten().flatten().any(|e| {
        let n = e.file_name().to_string_lossy().to_ascii_lowercase();
        is_luma_core_exe(&n)
    })
}

/// True only when `dir` looks like an extracted `luma-win64` bundle — never true
/// for a generic `Downloads` or `Desktop` folder that only has `launcher.exe`.
fn is_luma_bundle_dir(dir: &Path) -> bool {
    if !dir.is_dir() {
        return false;
    }
    let name_lower = dir
        .file_name()
        .and_then(|n| n.to_str())
        .map(|n| n.to_ascii_lowercase())
        .unwrap_or_default();
    if matches!(name_lower.as_str(), "downloads" | "desktop" | "documents" | "temp" | "tmp") {
        return false;
    }
    has_core_in(dir) || dir.join("shader-replace").is_dir()
}

fn ensure_dirs(target: &Path) -> io::Result<()> {
    for sub in ["", "data", "cache", "cache/shaders", "mods", "saves", "shader-replace"] {
        fs::create_dir_all(if sub.is_empty() {
            target.to_path_buf()
        } else {
            target.join(sub)
        })?;
    }
    Ok(())
}

fn copy_dir_recursive(src: &Path, dst: &Path) -> io::Result<usize> {
    fs::create_dir_all(dst)?;
    let mut copied = 0usize;
    for entry in fs::read_dir(src)? {
        let entry = entry?;
        let ty = entry.file_type()?;
        let from = entry.path();
        let to = dst.join(entry.file_name());
        if ty.is_dir() {
            copied += copy_dir_recursive(&from, &to)?;
        } else if ty.is_file() {
            fs::copy(&from, &to)?;
            copied += 1;
        }
    }
    Ok(copied)
}

fn safe_relative_path(raw: &str) -> Option<PathBuf> {
    let normalized = raw.replace('\\', "/");
    let trimmed = normalized.trim_start_matches("./");
    if trimmed.is_empty() || trimmed.ends_with('/') {
        return None;
    }
    let mut clean = PathBuf::new();
    for comp in Path::new(trimmed).components() {
        match comp {
            Component::Normal(part) => clean.push(part),
            _ => return None,
        }
    }
    (!clean.as_os_str().is_empty()).then_some(clean)
}

/// If every file inside the zip sits under a single top-level folder (e.g. `luma-win64/...`),
/// return that folder name so we extract directly into `%LOCALAPPDATA%\Luma\`.
fn common_top_dir(paths: &[PathBuf]) -> Option<std::ffi::OsString> {
    let mut common: Option<std::ffi::OsString> = None;
    for path in paths {
        let mut comps = path.components();
        let first = comps.next()?;
        if comps.next().is_none() {
            // There is a file right at the root of the zip.
            return None;
        }
        let name = first.as_os_str().to_os_string();
        match &common {
            None => common = Some(name),
            Some(existing) if existing == &name => {}
            Some(_) => return None,
        }
    }
    common
}

fn extract_entire_zip(bytes: &[u8], target: &Path) -> Result<usize, String> {
    let mut archive = ZipArchive::new(Cursor::new(bytes))
        .map_err(|e| format!("Invalid luma-win64.zip archive: {e}"))?;

    let mut rel_paths = Vec::new();
    for i in 0..archive.len() {
        if let Ok(entry) = archive.by_index_raw(i)
            && !entry.is_dir()
            && let Some(rel) = safe_relative_path(entry.name())
        {
            rel_paths.push(rel);
        }
    }
    let strip_prefix = common_top_dir(&rel_paths);

    let mut extracted = 0usize;
    for i in 0..archive.len() {
        let mut entry = archive
            .by_index(i)
            .map_err(|e| format!("Reading zip entry failed: {e}"))?;
        if entry.is_dir() {
            continue;
        }
        let Some(mut rel) = safe_relative_path(entry.name()) else {
            continue;
        };
        if let Some(ref prefix) = strip_prefix {
            rel = rel.strip_prefix(prefix).unwrap_or(&rel).to_path_buf();
        }
        if rel.as_os_str().is_empty() {
            continue;
        }
        let dest = target.join(&rel);
        if let Some(parent) = dest.parent() {
            let _ = fs::create_dir_all(parent);
        }
        if let Ok(mut out) = File::create(&dest) {
            let _ = io::copy(&mut entry, &mut out);
            let _ = out.flush();
            extracted += 1;
        }
    }
    Ok(extracted)
}

fn github_client() -> Result<Client, String> {
    Client::builder()
        .connect_timeout(Duration::from_secs(15))
        .timeout(Duration::from_secs(180))
        .user_agent(format!("Luma-Launcher/{}", env!("CARGO_PKG_VERSION")))
        .build()
        .map_err(|e| format!("Failed to create HTTP client: {e}"))
}

fn download_bytes(client: &Client, url: &str) -> Result<Vec<u8>, String> {
    let resp = client
        .get(url)
        .header("Accept", "application/octet-stream, application/vnd.github+json")
        .header("X-GitHub-Api-Version", "2022-11-28")
        .send()
        .map_err(|e| format!("Download failed for {url}: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("GitHub returned HTTP {} for {url}", resp.status()));
    }
    let mut buf = Vec::new();
    resp.take(MAX_DOWNLOAD_BYTES + 1)
        .read_to_end(&mut buf)
        .map_err(|e| format!("Reading response failed: {e}"))?;
    if buf.len() as u64 > MAX_DOWNLOAD_BYTES {
        return Err("Downloaded archive exceeded size limit.".into());
    }
    Ok(buf)
}

fn download_win64_zip_from_github(target: &Path) -> Result<usize, String> {
    let client = github_client()?;
    let rel_bytes = download_bytes(&client, GITHUB_RELEASES_LATEST)?;
    let release: ReleasePayload = serde_json::from_slice(&rel_bytes)
        .map_err(|e| format!("Could not parse GitHub release metadata: {e}"))?;

    let asset = release
        .assets
        .iter()
        .find(|a| a.name.eq_ignore_ascii_case("luma-win64.zip"))
        .or_else(|| {
            release.assets.iter().find(|a| {
                let n = a.name.to_ascii_lowercase();
                n.ends_with(".zip") && (n.contains("win64") || n.contains("luma"))
            })
        })
        .ok_or_else(|| "No luma-win64.zip found in the latest GitHub Release.".to_owned())?;

    let zip_bytes = download_bytes(&client, &asset.browser_download_url)?;
    extract_entire_zip(&zip_bytes, target)
}

#[cfg(windows)]
fn copy_bundle_elevated(src: &Path, dst: &Path, copy_src: bool) -> Result<(), String> {
    use std::process::Command;
    let dst_s = dst.to_string_lossy().replace('\'', "''");
    let mut inner = format!(
        "New-Item -ItemType Directory -Force -Path '{dst_s}','{dst_s}\\data','{dst_s}\\cache\\shaders','{dst_s}\\mods','{dst_s}\\saves','{dst_s}\\shader-replace' | Out-Null"
    );
    if copy_src {
        let src_s = src.to_string_lossy().replace('\'', "''");
        inner.push_str(&format!(
            "; Copy-Item -Path '{src_s}\\*' -Destination '{dst_s}' -Recurse -Force -ErrorAction SilentlyContinue"
        ));
    }
    let escaped = inner.replace('\'', "''");
    let status = Command::new("powershell")
        .args([
            "-NoProfile",
            "-Command",
            &format!(
                "Start-Process powershell -Verb RunAs -Wait -ArgumentList '-NoProfile','-Command','{escaped}'"
            ),
        ])
        .status()
        .map_err(|e| format!("Failed to request administrator elevation: {e}"))?;
    if !status.success() {
        return Err("Administrator copy did not complete successfully.".into());
    }
    Ok(())
}

#[cfg(not(windows))]
fn copy_bundle_elevated(_src: &Path, _dst: &Path, _copy_src: bool) -> Result<(), String> {
    Err("Elevated copy is only supported on Windows.".into())
}

fn setup_appdata_blocking() -> Result<String, String> {
    let target = luma_appdata_dir()
        .ok_or_else(|| "Could not resolve LOCALAPPDATA directory.".to_owned())?;
    let current_exe = std::env::current_exe().ok();
    let exe_dir = current_exe
        .as_ref()
        .and_then(|p| p.parent().map(Path::to_path_buf))
        .unwrap_or_default();

    let copy_local_bundle = exe_dir != target && is_luma_bundle_dir(&exe_dir);

    let direct_res = (|| -> io::Result<usize> {
        ensure_dirs(&target)?;
        if copy_local_bundle {
            copy_dir_recursive(&exe_dir, &target)
        } else {
            // Only copy the launcher exe itself if we were launched outside a luma-win64 folder.
            if let Some(ref exe) = current_exe
                && let Some(name) = exe.file_name()
                && exe != &target.join(name)
            {
                let _ = fs::copy(exe, target.join(name));
            }
            Ok(1)
        }
    })();

    let mut total_copied = match direct_res {
        Ok(n) => n,
        Err(err) if err.kind() == io::ErrorKind::PermissionDenied => {
            copy_bundle_elevated(&exe_dir, &target, copy_local_bundle)?;
            0
        }
        Err(err) => return Err(format!("Failed to set up {}: {err}", target.display())),
    };

    // If core files aren't in `%LOCALAPPDATA%\Luma\` yet (e.g. user ran only the launcher exe),
    // download the full `luma-win64.zip` from GitHub Releases and extract everything inside it.
    if !has_core_in(&target) {
        match download_win64_zip_from_github(&target) {
            Ok(n) => total_copied += n,
            Err(msg) => {
                return Ok(format!(
                    "{} (folders ready; {msg})",
                    target.display()
                ));
            }
        }
    }

    Ok(format!(
        "{} (ready — synced {total_copied} file(s))",
        target.display()
    ))
}

#[tauri::command]
pub async fn add_luma_appdata_folder() -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(setup_appdata_blocking)
        .await
        .map_err(|e| format!("Setup task failed: {e}"))?
}

#[tauri::command]
pub fn luma_appdata_status() -> serde_json::Value {
    let dir = luma_appdata_dir();
    let exists = dir.as_ref().is_some_and(|d| d.is_dir());
    let has_core = dir.as_ref().is_some_and(|d| has_core_in(d));
    serde_json::json!({
        "path": dir.map(|d| d.to_string_lossy().into_owned()).unwrap_or_default(),
        "exists": exists,
        "hasCore": has_core,
    })
}
