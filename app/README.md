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
    src/settings_archive.rs Settings exchange, profiles and restore points
    src/library.rs          Saved music references and opt-in history
    src/storage.rs          On-demand local inventory and cleanup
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
without signing in. It disables update checks, global hotkeys, notifications,
Discord, restoration and remote debugging. By default, the benchmark runs
the embedded scripts with playback stopped. Leave the test window alone.

```powershell
./tools/benchmark-idle.ps1 -Rounds 2
./tools/benchmark-idle.ps1 -BaselinePath "$env:TEMP\mirlo-baseline.exe" -Rounds 2 -Extended
```

The default executable is `$env:TEMP\mirlo-target\debug\mirlo.exe`.
`-ExePath` overrides it. Supply an existing comparison binary with
`-BaselinePath` to alternate run order. A run takes about 85 seconds per
binary. `-Extended` adds 65 seconds. A standard idle run must enter savings
and leave it when the benchmark restores the same window via a second launch.

- `-DisableSavings` runs the same executable without the 30-second idle policy.
- `LowMemoryTargetRequested` records a successful request for a lower
  target during the run. `ControllerRestored` records a hide and restore
  of the WebView. Both should stay false during playback. These fields
  depend on log entries that may be missing in older comparison builds.
- `-Breakdown` prints per-process memory, CPU and page-fault deltas. Page
  faults include pages that Windows can recover without a disk read.
- `-RendererPath ./app/src-tauri` runs edited bridge and extension sources
  with the existing binary, using the fast development loop.
- `-Playback` tests a muted video element with three minutes of silent PCM
  generated locally. It uses a temporary copy of the current renderer and
  substitutes the test element in the active-video selector. It leaves the
  service's media elements untouched. Lyrics are on demand and the automatic
  pause extension is disabled in this profile. The test checks media time
  with the window visible and hidden and fails on pauses or idle entry.
  For comparisons, supply the previous build's matching `app/src-tauri` tree
  with `-BaselineRendererPath` and its executable with `-BaselinePath`.

```powershell
./tools/benchmark-idle.ps1 -Playback -Breakdown
./tools/benchmark-idle.ps1 -Playback -BaselinePath "$env:TEMP\mirlo-baseline.exe" -BaselineRendererPath "$env:TEMP\mirlo-baseline-src"
./tools/benchmark-idle.ps1 -DisableSavings -Extended
```

- `BridgeMs` measures time to the first bridge-ready log entry. The home
  page may still be loading.
- `VisibleMiB` and `HiddenMiB` sum private working sets across the app and
  its descendants 25 seconds after bridge startup (or after the first
  second of synthetic playback) and 55 seconds after hiding. Extended runs
  also sample after 120 seconds in the tray.
- CPU values are percentages of one logical core during seconds 15–25
  visible and 40–55 hidden. Extended runs add seconds 90–120 hidden.
  `Hidden40To120CpuPercent` weights the 40–55, 55–90 and 90–120 second
  intervals by duration. Extended runs also check that WebView2 returns
  to its normal memory target before restore on supported runtimes.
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

In ordinary idle, Mirlo requests a lower WebView2 memory target for 15
seconds after the 30-second grace period. When Windows signals low memory
on idle entry the request can last up to 50 seconds. These times limit the
request. WebView2 determines which memory to release and when to reuse it.

The following Windows debug runs used `-Extended`, the same renderer,
fresh signed-out profiles and the official home page with playback stopped.
Memory is the private working set of the whole process tree. CPU is a
percentage of one logical core. Times start when the window goes to the tray.

| Policy | MiB at 55 s | MiB at 90 s | MiB at 120 s | CPU 40–120 s | CPU 90–120 s |
| --- | ---: | ---: | ---: | ---: | ---: |
| Pressure only (`22a0fc6`) | 291.3 | 291.4 | 290.0 | 1.31% | 0.47% |
| 15 seconds, run 1 | 167.6 | 183.0 | 181.4 | 1.17% | 0.31% |
| 15 seconds, run 2 | 161.4 | 175.3 | 220.3 | 1.78% | 1.67% |

Both runs released memory and restored the normal target before the
window returned. CPU costs varied, including a peak in the first sample.
These observations do not establish a CPU improvement or a fixed RAM limit.
The low-memory branch is covered by simulated pressure in the Rust tests.

#### Earlier measurements with pressure-only trimming

The comparisons used Windows debug builds and a new signed-out profile
for each run. Both builds loaded the official home page. The idle comparison
used `-Extended`. The playback comparison used `-Playback` and matching
renderer sources. The second playback pair added `-Extended -Breakdown`
and reversed the run order. Memory is the private working set of the whole
process tree. CPU percentages refer to one logical core.

| Scenario | `222d14b` MiB | `22a0fc6` MiB | `222d14b` CPU | `22a0fc6` CPU |
| --- | ---: | ---: | ---: | ---: |
| Stopped, visible at 25 s | 387.5 | 398.8 | 0.78% | 1.87% |
| Stopped, tray at 55 s | 175.5 | 285.2 | 0.73% | 5.21% |
| Stopped, tray at 120 s | 71.1 | 282.5 | 0.94% | 0.36% |
| Local PCM, visible at 25 s | 379.2 | 410.1 | 3.43% | 3.44% |
| Local PCM, tray at 55 s | 301.3 | 302.3 | 7.09% | 8.86% |
| Extended PCM, visible at 25 s | 408.7 | 409.8 | 3.59% | 4.54% |
| Extended PCM, tray at 55 s | 291.7 | 288.1 | 7.50% | 2.92% |
| Extended PCM, tray at 120 s | 292.2 | 290.1 | 3.02% | 2.66% |

The pressure-only policy kept more memory resident with playback stopped. CPU
was lower at two minutes in the tray and higher in the earlier interval.
In a separate `-Extended -Breakdown` run, WebView2 accounted for the 3.75%
CPU at 55 seconds with no low-memory request. At 120 seconds the total
was 0.10% CPU and 283.4 MiB. The native process used 5.0 MiB at both samples.

These runs do not establish a reduction in total memory with the window
visible or during playback. Synthetic playback checks media progress
without account data, streaming, video decoding or real track transitions.

An earlier paired `-Extended` run compared 0.1.14 (`171a8e0`) with the first
background policy (`222d14b`). That policy requested a lower WebView2
memory target on every idle transition.

| Scenario | 0.1.14 MiB | `222d14b` MiB | 0.1.14 CPU | `222d14b` CPU |
| --- | ---: | ---: | ---: | ---: |
| Visible at 25 s | 399.2 | 398.3 | 1.88% | 1.25% |
| In tray at 55 s | 276.4 | 163.7 | 1.04% | 1.98% |
| In tray at 120 s | 272.8 | 64.6 | 0.78% | 2.03% |

### Lyrics cache check

`node --test tools/tests/lyrics.test.mjs` includes a queue of 30 synthetic
searches with ten 8,192-character results each. All 300 results reach the
caller. The cache retains 245,760 text characters from the last three searches,
down from 2,457,600 with the previous 30-entry cache. The 90% reduction
applies only to retained text in this fixture. It excludes the active panel,
JavaScript object overhead and the WebView process.

## Checks

```powershell
$env:CARGO_TARGET_DIR = "$env:TEMP\mirlo-target"
cargo fmt --manifest-path app/src-tauri/Cargo.toml --check
cargo clippy --manifest-path app/src-tauri/Cargo.toml --all-targets -- -D warnings
cargo test --manifest-path app/src-tauri/Cargo.toml --lib
node --test tools/tests/*.test.mjs
./tools/tests/measure-memory.test.ps1
```

With Mirlo closed, `./tools/tests/desktop.test.ps1 -SmartPause` runs the
Windows debug executable with a temporary profile and a silent media
fixture. It checks that the first-run guide waits for the window to be
restored and that listening history records progress independently
of session restoration, then exercises overlapping pause signals, A-B
seeks and a player-only shortcut.

On Windows with Mirlo closed, run `./tools/tests/settings-profile.test.ps1`
after a debug build. It uses Node 24 and WebView2's local debug port with
a temporary profile. It opens the palette through a test-only F9 player
binding with global shortcuts disabled, searches the local history, checks
Ctrl+K in Settings and dispatches repeat. It checks setup cancellation,
contrast, update deferral, extension status, backup, restore, cache,
log cleanup and recovery mode. It also exercises local favorites, collection
membership, history deletion and reloading saved links with a synthetic
listen. To test alongside an installed instance,
build a separate debug identity once in PowerShell:

```powershell
$env:CARGO_TARGET_DIR = "$env:TEMP\mirlo-target"
$env:TAURI_CONFIG = '{"identifier":"com.mirlo.app.settings-test"}'
try {
    cargo build --manifest-path app/src-tauri/Cargo.toml
    if ($LASTEXITCODE) { throw 'Test build failed' }
    Copy-Item "$env:CARGO_TARGET_DIR\debug\mirlo.exe" "$env:CARGO_TARGET_DIR\debug\mirlo-settings-test.exe"
} finally {
    Remove-Item Env:TAURI_CONFIG
}
cargo build --manifest-path app/src-tauri/Cargo.toml
./tools/tests/settings-profile.test.ps1 -IsolatedBuild
```

Rerun the final command alone for renderer-only iterations. Rebuild the
test executable after changes to embedded Settings, Rust or capabilities.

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
