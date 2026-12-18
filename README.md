# Luma v0.0.5 — New Changes

A summary of only the changes in **v0.0.5** compared to v0.0.4 (your custom UI from **v0.0.2** remains intact).

## 1. Full copy of the `luma-win64` package to `%LOCALAPPDATA%\Luma\`
File: `launcher/src-tauri/src/appdata.rs`

- **If the launcher is located inside the unzipped `luma-win64` folder:** clicking **`add Luma folder "appdata"`** will copy **everything** from the bundle (executables, DLLs, `shader-replace/`, documentation, and subfolders) to `%LOCALAPPDATA%\Luma\`. It also creates the following directories: `data`, `cache`, `cache\shaders`, `mods`, `saves`, and `shader-replace`.
- **Protection for `Downloads` / `Desktop` folders:** The application will only copy the full local folder if it detects that it is indeed a Luma package (checking for the presence of `luma.exe`, `larp.exe`, `Luma-v*.exe`, or a `shader-replace/` folder). It will never copy generic folders such as `Downloads`, `Desktop`, `Documents`, or `Temp`.
- **If the user launched a standalone `launcher.exe` (without the core files present):** The application will copy only the launcher to `%LOCALAPPDATA%\Luma\` and automatically download `luma-win64.zip` from the latest release in the `Valkrith/Luma` repository. It then extracts **all its contents** directly into `%LOCALAPPDATA%\Luma\` (if the ZIP file contains an extra root folder, such as `luma-win64/`, it is automatically removed).
- **Asynchronous execution and UAC:** The process runs in the background (`spawn_blocking`) and will request UAC elevation if Windows denies the necessary permissions. ## 2. Build support for SHA-256 repositories
File: `scripts/build-release.ps1`

- The commit validation regex has been updated from `^[0-9a-f]{40}$` to `^[0-9a-f]{40,64}$` to support both SHA-1 and **SHA-256** repositories (such as `Valkrith/Luma`) without requiring manual edits to the script.

## 3. Version `0.0.5` synchronization
Files updated to ensure that `--locked` builds complete without errors:

- `apps/larp/Cargo.toml`
- `launcher/src-tauri/Cargo.toml`
- `launcher/src-tauri/tauri.conf.json`
- `launcher/package.json`
- `Cargo.lock` (`larp`)
- `launcher/src-tauri/Cargo.lock` (`larp-launcher`)
- `CHANGELOG.md`

## Reminder for GitHub Releases
To ensure that automatic downloads and the auto-updater function correctly for new users, please upload **`luma-win64.zip`** (containing `luma.exe`, `luma-launcher.exe`, the `shader-replace/` directory, DLLs, and documentation) to the release tagged **`v0.0.5`**.
