# Acorn release updater checklist

Stable Acorn builds read **one** GitHub manifest:

`https://github.com/kvnpyy/acorn-releases/releases/latest/download/latest.json`

The in-app updater (Tauri `plugin-updater` + `updater2`) compares the feed `version` to the app `version` baked into the build, verifies minisign signatures with the pubkey in `tauri.conf.json`, and downloads the platform artifact (`darwin-aarch64` → `.app.tar.gz`, Windows → NSIS `.exe`).

## Before you tag `kvnpyy/acorn-releases`

1. Build and sign the **Windows** NSIS installer (`acorn_windows.yaml` workflow artifact). Keep the installer and sibling `.exe.sig`.
2. On the Mac, build the stable app, sign + notarize the DMG, and produce the **`.app.tar.gz` updater archive** plus `.app.tar.gz.sig` (Tauri bundle output under `target/release/bundle/macos`).
3. Generate the manifest (default tag is `v<version>`, matching GitHub release tags):

```bash
node apps/desktop/src-tauri/scripts/write-acorn-latest-json.mjs \
  --version <version> \
  --tag v<version> \
  --repo kvnpyy/acorn-releases \
  --notes "Acorn <version>" \
  --windows-artifact /path/to/Acorn_<version>_x64-setup.exe
```

Never pass `--allow-missing-windows` unless you intentionally ship a Mac-only feed (Windows clients would then fail signature/download).

4. Upload to the **same** GitHub release (`v<version>` on `kvnpyy/acorn-releases`):

   - DMG, `.app.tar.gz`, `.app.tar.gz.sig`
   - Windows `.exe`, `.exe.sig`
   - `latest.json` (exact name; required for `/releases/latest/download/latest.json`)

5. Validate the published feed:

```bash
node apps/desktop/src-tauri/scripts/validate-acorn-updater-feed.mjs \
  --version <version> \
  --check-legacy-mirror
```

Exit code `0` means the canonical feed and artifacts look correct. Exit code `2` means the legacy `kvnpyy/anarlog` mirror lags (see below).

## Legacy `kvnpyy/anarlog` mirror

Acorn `0.1.1` was the only stable build that pointed at `kvnpyy/anarlog` for updates. That repo stopped at **`0.1.18`**, so any install still using that endpoint cannot see `0.1.19+` until it reaches **`0.1.18`** (which switches to `acorn-releases`) or the user installs manually.

To unblock those users **without editing old releases**, publish a **new** release on `kvnpyy/anarlog` whose `latest.json` matches the current canonical feed (copy from `acorn-releases` `latest.json` for the current version, including Windows platform entries and artifact URLs on `acorn-releases`).

## Pre-Acorn / Anarlog `1.4.x`

Desktop builds that still call the old CrabNebula / `desktop2.hyprnote.com` update URL cannot reach the GitHub feed. Those apps also report semver `1.4.x`, which is **greater than** `0.1.x`, so they would ignore the Acorn feed even if it were reachable. Those users need a one-time manual install from [the Acorn download page](https://anarlog.so/download).

## Common failure modes

| Symptom | Typical cause |
| --- | --- |
| Stuck on `0.1.18` while newer Acorn builds exist | App still checks frozen `kvnpyy/anarlog` `/latest` |
| Windows never updates | `latest.json` on the latest release missing `windows-x86_64-nsis` / `.exe.sig` |
| No update offered on very old Anarlog | `1.4.x` app version > `0.1.x` feed version |
| Update check errors in logs | `latest.json` missing on the newest GitHub release, or artifact URLs 404 (wrong `--tag`) |