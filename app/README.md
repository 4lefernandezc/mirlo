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

## Windows measurements

From the repository root, use PowerShell 7.4 or later and a debug build.
Exit Mirlo in the tray first. The benchmark starts the executable directly
with a new temporary profile for each run. It loads the official home page
without signing in or starting playback. It disables update checks, global
hotkeys, notifications and Discord. It clears `MIRLO_DEV_SRC` and
`MIRLO_DEBUG_PORT` for child processes. Leave the test window alone.

```powershell
./tools/benchmark-idle.ps1 -Rounds 2
./tools/benchmark-idle.ps1 -BaselinePath "$env:TEMP\mirlo-baseline.exe" -Rounds 2 -Extended
```

The default executable is `$env:TEMP\mirlo-target\debug\mirlo.exe`.
`-ExePath` overrides it. Supply an existing comparison binary with
`-BaselinePath` to alternate run order. A run takes about 85 seconds per
binary. `-Extended` adds 65 seconds. Each current build must enter savings
and leave it when the benchmark restores the same window via a second launch.

- `BridgeMs` measures time to the first bridge-ready log entry. The home
  page may still be loading.
- `VisibleMiB` and `HiddenMiB` sum private working sets across the app and
  its descendants 25 seconds after bridge startup and 55 seconds after
  hiding. Extended runs also sample after 120 seconds in the tray.
- CPU values are percentages of one logical core during seconds 15–25
  visible and 40–55 hidden. Extended runs add seconds 90–120 hidden.
  Only processes present at both ends of an interval count toward CPU.
  Browser version, page content and system load affect the results.

For other scenarios, start Mirlo with an isolated profile, set
up the scenario and attach the sampler. Repeat with `Hidden` and `Paused`.
The scenario labels the measurements and leaves playback under your control.
Use `-ProcessId` to attach to a single instance or `-SampleSeconds` to supply
a schedule in seconds. The first sample has no CPU value. Sampling stops
if a measured root process ID is reused.

```powershell
./tools/measure-memory.ps1 -ProcessName mirlo -Scenario Visible -SampleMinutes 5,30,60 -PassThru
```

### Windows idle measurements

One paired `-Extended` run compared debug builds of 0.1.14 (`171a8e0`) and
the version with background savings enabled. Both loaded the official home
page in fresh profiles on the same Windows machine, with playback stopped.

| Scenario | 0.1.14 private MiB | Savings enabled private MiB | 0.1.14 CPU | Savings enabled CPU |
| --- | ---: | ---: | ---: | ---: |
| Visible at 25 s | 399.2 | 398.3 | 1.88% | 1.25% |
| In tray at 55 s | 276.4 | 163.7 | 1.04% | 1.98% |
| In tray at 120 s | 272.8 | 64.6 | 0.78% | 2.03% |

The hidden window used less resident memory and more CPU in this run.
Percentages refer to one logical core. These measurements cover a signed-out,
idle Windows session only. They do not establish performance during playback,
battery life, startup speed or Linux memory use.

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
