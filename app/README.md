# Mirlo application

Tauri 2 desktop shell with static local pages and injected player extensions.
See [architecture](../docs/architecture.md) and [contributing](../CONTRIBUTING.md).

## Layout

```text
app/
  ui/                       Local Settings and connection-recovery pages
  src-tauri/
    src/lib.rs              Windows, commands, hotkeys, tray, single instance
    src/config.rs           JSON settings and field-patch validation
    src/data_root.rs        Installed/portable data-root resolution
    src/bridge.js           Player bridge and extension host
    src/plugins.rs          Extension sources and Settings metadata
    src/hotkeys.rs          Playback/volume registration and conflict checks
    src/sleep_timer.rs      Session-only timer state
    plugins/                Renderer extensions
    capabilities/           Local/remote command permissions
  portable/                 Instructions shipped in the portable ZIP
```

## Build and run

Run from the repository root. Requirements:

- Windows: Rust stable/MSVC, C++ Build Tools and WebView2.
- Linux: Rust stable, C/C++ build tools, `pkg-config`,
  `libwebkit2gtk-4.1-dev`, `libayatana-appindicator3-dev`, `librsvg2-dev`,
  `libxdo-dev`, `libssl-dev`, `patchelf` and playback codecs.
  See [Linux requirements](../docs/user/install.md#linux-requirements).
- Node.js is used for JavaScript tests, not by the shipped application.

```powershell
$env:CARGO_TARGET_DIR = "$env:TEMP\mirlo-target"
cargo run --manifest-path app/src-tauri/Cargo.toml
```

This uses debug builds. Use `--release` for distribution or performance checks.
Keep build outputs outside the source tree and synced folders.

### Fast development loop

Build once, using a separate test profile.

```powershell
$env:CARGO_TARGET_DIR = "$env:TEMP\mirlo-target"
$env:MIRLO_DEV_SRC = "$PWD\app\src-tauri"
$env:MIRLO_DATA_DIR = "$env:TEMP\mirlo-dev-profile"
cargo build --manifest-path app/src-tauri/Cargo.toml
& "$env:CARGO_TARGET_DIR\debug\mirlo.exe"
```

For subsequent bridge or extension changes, quit Mirlo from the tray and
rerun **only the last line** in the same shell. Running `cargo run` again
can rebuild the embedded fallback sources. Close any other Mirlo instance
before testing a separate profile. The renderer tests also run directly
with `node --test tools/tests/*.test.mjs` and require no native compilation.

| Change | Apply it |
| --- | --- |
| `plugins/*.js` or `src/bridge.js`, with `MIRLO_DEV_SRC` set | Quit and reopen the app; no Rust rebuild |
| Extension configuration in Settings | Reload player for most changes. Running EQ updates live. Global shortcuts and language require restart |
| `app/ui/*` | Debug rebuild and reopen; assets are embedded |
| Rust, capabilities, manifest or dependencies | Debug rebuild and reopen |

**Reload player does not load edited source files.** The initialization script
is captured when the native window is created. The override covers only
bridge/plugins, not Settings assets. Quit from the tray to exit completely.

Unset the override when checking embedded sources or packaging:

```powershell
Remove-Item Env:MIRLO_DEV_SRC -ErrorAction SilentlyContinue
```

Linux uses the same variables. Run `"$CARGO_TARGET_DIR/debug/mirlo"`
directly after the initial debug build with `MIRLO_DEV_SRC` exported.

## Configuration and extensions

Defaults live in `src/config.rs` and each extension's `defaults` object.
`src/plugins.rs::manifest()` describes editable Settings fields. User overrides
are stored under `config.json` → `plugins` and take precedence over defaults.
See [Settings](../docs/user/settings.md) for enabled defaults and application rules.

Additional JSON options include:

- `media_shortcuts.play_pause` / `next` / `previous`: playback accelerators;
  empty disables an action. Settings exposes these fields.
- `equalizer.filters` accepts an array of `{type, frequency, Q, gain}` in
  addition to the graphic bands, preamp and bass booster in Settings.
- `precise-volume.globalShortcuts.volumeUp` / `volumeDown`: Tauri accelerator
  strings; empty disables the binding, restart applies changes.
- `discord_client_id`: optional public application-ID override;
  empty uses Mirlo's built-in ID.

Shortcut saves validate syntax/duplicates and probe OS availability without
replacing the running bindings. Another application can claim a combination
after the check. Renderer extension saves merge only changed fields under the
configuration lock; volume persistence does not resend shortcut preferences.

Edit configuration by hand only while the app is fully closed.

## Inspection

`MIRLO_DEBUG_PORT=9222` enables the Windows WebView2 CDP endpoint; it is off by
default. Use a separate `MIRLO_DATA_DIR` for test profiles. Do not publish logs
or captures without checking for account details, playback metadata and paths.

For Windows memory comparisons, start Mirlo with an isolated profile, set
up the scenario and attach the sampler. Repeat with `Hidden` and `Paused`.
The scenario labels the measurements and leaves playback under your control.

```powershell
./tools/measure-memory.ps1 -ProcessName mirlo -Scenario Visible -SampleMinutes 5,30,60 -PassThru
```

## Checks

```powershell
$env:CARGO_TARGET_DIR = "$env:TEMP\mirlo-target"
cargo fmt --manifest-path app/src-tauri/Cargo.toml --check
cargo clippy --manifest-path app/src-tauri/Cargo.toml --all-targets -- -D warnings
cargo test --manifest-path app/src-tauri/Cargo.toml --lib
node --test tools/tests/*.test.mjs
./tools/tests/measure-memory.test.ps1
```

Linux packaging and integration checks use `xvfb` and `xauth` for a virtual
display. The offline audio test also uses `python3-gi` and
`gir1.2-webkit2-4.1` with the system Python interpreter on Ubuntu.

```sh
python3 tools/tests/test_linux_packaging.py
python3 tools/tests/appimage-candidate/test_wrapper.py
python3 -B tools/tests/test_updater_manifest.py
WEBKIT_DISABLE_DMABUF_RENDERER=1 xvfb-run -a /usr/bin/python3 -B tools/tests/test_web_audio.py
WEBKIT_DISABLE_DMABUF_RENDERER=1 xvfb-run -a /usr/bin/python3 -B tools/tests/test_webkit_settings.py
WEBKIT_DISABLE_DMABUF_RENDERER=1 xvfb-run -a /usr/bin/python3 -B tools/tests/test_webkit_player.py
xvfb-run -a cargo test --manifest-path app/src-tauri/Cargo.toml --lib -- --ignored --exact updates::tests::gtk_update_requires_explicit_confirmation
```
