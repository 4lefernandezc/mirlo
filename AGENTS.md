# Mirlo — repository guide

## Current implementation

Mirlo is a Tauri 2 desktop wrapper of the official YouTube Music player.
Windows uses WebView2; Linux uses WebKitGTK. Twenty renderer extensions add
appearance, playback and audio controls. See [architecture](docs/architecture.md)
and [user documentation](docs/user/settings.md).

Current source version: **0.1.17** (Windows and Linux).

Version 0.1.17 additions and safeguards:

- Only a missing config starts a new guide. The Settings button waits for
  focus, visibility and layout, then reports `guide-shown` once. Keep all
  setup fields and the optional tour in local Settings. Reattach active
  toolbar controls through navigation and existing discovery only. Skip
  and Escape discard changes. Apply a single validated patch on save.
- Settings → Appearance → Accessibility controls local text scale, contrast
  and reduced motion. Older archives preserve these fields. Never import
  first-run state or the update deferral deadline from a settings snapshot.
- `inspect_extensions`, `show_guide` and `update_action` are local only.
  Inspect on demand using fixed scripts. Return only known extension IDs
  and states. Failure counters live for one process and survive recovery.
  Invalidate late inspections on close or mode change. Keep both safe mode
  controls synchronized with the tray.
- Manual update checks bypass the 24-hour startup deferral and supersede
  the delayed check for that launch. Show progress only in local Settings.
  Keep confirmation and updater signature checks.
  Match `app/ui/release-notes.json` to the source version and include both
  languages in draft updater metadata. Require the full draft inventory
  before and after updating the manifest. Never rewrite signed artifacts.

Version 0.1.16 additions and safeguards:

- The command palette uses the local Settings window at `#commands`.
  Keep `palette_action` local, whitelist player operations and never
  forward keystrokes or local results to the remote page. Send a search
  to YouTube Music only on explicit selection. The native player-only
  Ctrl+K default yields to existing bindings. Settings uses Ctrl+K
  outside shortcut capture.
- Quick library lookup runs on demand. Keep history out of blank searches
  and discreet sessions. A song title beside a command is display-only.
  Recheck the current track before edits from the palette or Now playing.
  Keep local favorites independent of the official Like action.

- My library is served from local Settings and the tray. Keep
  `manage_library` local. Store only canonical YouTube Music references,
  bounded metadata, collections and optional listens in `music-library.json`.
  Saved favorites and Listen later are independent of YouTube Music likes.
  Reopen references through `open_music_link`. Exclude library data from
  every settings snapshot and keep automatic history off by default.
- Count progress from existing media events only. Discreet sessions,
  ads, seeks and stalls must never add listening time. Keep recording
  independent of session restoration. Cap history at 5,000 entries and
  respect 7/30/90-day or unlimited time retention. Never recreate a
  deleted listen while its track is still playing.

- Settings → General offers selective preference restore from JSON,
  16 named profiles and the last ten manual or automatic backups.
  Keep `manage_settings` and `manage_storage` local to Settings. Validate
  snapshots and recheck the preview under the config lock before saving.
  Preserve excluded data and back up the previous settings before applying.
- Storage scans run on demand. Clear HTTP cache through the engine API only.
  Keep cookies, web profiles and invalid-config backups out of cleanup.
  Windows tests can exercise profiles and cache with an isolated debug
  executable. See [checks](app/README.md#checks).

Version 0.1.15 additions and performance changes:

- The visual editor in `app/ui/theme-editor.js` previews typed theme
  fields locally. JSON exchange excludes CSS and cleanup switches.
  `user-theme` emits static CSS and keeps all visual changes opt-in.
  Keep native album colors and the existing video controls independent.
- The lyrics panel offers manual LRCLib search, a per-track selection,
  temporary UTF-8 LRC/TXT import and fullscreen with a window fallback.
  Retain only track and provider IDs for up to 256 manual choices in the
  player origin. Discreet sessions allow files without LRCLib or choice
  storage. Invalidate pending selections on track, panel and mode changes.
- `activity.rs` delivers optional desktop lock, sleep and Windows output
  events. The bridge resumes only its own pause on the same active media
  once all holds have cleared. Linux output monitoring uses devicechange.
- Extended session data and section recovery are opt-in. Keep the previous
  launch snapshot independent of ongoing saves. Only local Settings can
  request `restore_session`. Respect discreet mode, ads and input cancellation.
- A-B points belong to one active media element and track. Clear on change,
  ad, reload or end-of-track timer. Use media events without polling.
- `startup.rs` handles opt-in Windows Run and Linux XDG login entries,
  hidden launches and allowlisted YouTube Music links. Link input from
  local Settings or the command line takes precedence over restoration.
- `desktop.rs` shares tray and shortcut actions. Keep key assignments
  native. Player-only bindings use window accelerators and never probe
  system-wide availability. Keep volume assignments in Precise volume.
- The native tray offers quick settings for background savings, discreet
  sessions and 15/30/60-minute timers. Full Settings remains a local WebView.
- `background.rs` tracks playback and window state. After 30 seconds hidden
  or minimized without playback, it pauses renderer discovery and lyrics
  requests. On Windows, request a lower WebView2 target once per idle
  period for up to 15 seconds, or 50 if Windows signals low memory at entry.
  Reset the target without restarting discovery or scheduling more checks.
  Playback, showing the window and disabling savings restore normal operation.
  Only hide the WebView2 controller after this grace period. Hiding it while
  playing can pause media. A focus event from a hidden child is not a restore.
- Extension bodies run on first activation. Preserve the Settings manifest
  defaults and the single restricted startup configuration read. Keep the
  official player running and its media event listeners available in the tray.
- See [Windows measurements](app/README.md#windows-measurements) for the
  isolated profile benchmark. Use `-Playback` for the silent local media
  fixture and `-Breakdown` for per-process CPU and page fault deltas.
- The lyrics cache holds at most six searches and 262,144 code units of text.
  Closing the overlay drops line elements. The bridge shares active media
  event listeners and defers offscreen catalog and queue thumbnails.

Version 0.1.14 additions:

- Tray media controls, optional title and timer cancellation. Restoration can
  be off, paused or preserve the saved state. Automatic pause has independent
  startup and between-track choices. Timers accept 1–1440 minutes, a ten-minute
  extension and an optional 30-second fade on the shared audio input.
- Live five-band EQ, preamp, bypass and 16 local profiles. Lyrics support
  on-demand queries, 12–36 px text and local 250 ms adjustments per song.
- Settings supports key capture, individual defaults, restart after saving,
  language selection, inactivity behavior, extension reset and local diagnostics.
- Session-only discreet mode suppresses Discord, notifications, LRCLib,
  SponsorBlock and resume writes. The official service manages its own history.
  Recovery via `--safe-mode`, tray or Settings skips all extension code and CSS.
- The player uses `get_player_config` and narrow validated writes. General
  settings, key bindings, profile names, reload and restart stay local.
  AppImage sandbox fallback has visible warnings. Release checks compare both
  updater entries to the final draft files and signature sidecars.

Version 0.1.14 fixes:

- Startup restore checks the target before seeking or changing playback.
  Trusted input, shell media actions and disabling resume cancel it. Control
  reports and ads cannot overwrite the last resumable track.
- Document-level media listeners follow the active video. The audio graph
  switches sources, runs EQ filters in series and releases the silence
  analyser on stop. SponsorBlock discards stale segment responses.
- Refreshing configuration does not reinstall event wrappers or timers.
- Settings report pending shortcut restarts across window lifetimes, hide
  Windows-only integrations on Linux and enforce 1–100% volume steps.
- Invalid configuration files are backed up before replacement. The tray,
  connection recovery and key player controls follow the Settings language.
- Quality and caption menus support keyboard navigation. Bulk rating actions
  ask for confirmation and only target eligible loaded tracks.
- Linux update prompts use GTK. Only a packaged AppImage with an existing
  image target can self-update on Linux, after explicit confirmation.

Version 0.1.13 introduced:

- System-language Settings: Spanish variants → `es`, English fallback.
  Windows uses the UI language, not regional formatting; Linux uses environment
  preferences.
- Five categories, search, enabled-only filtering and reload/restart guidance.
- Queued per-field settings patches, merged under a shared configuration lock.
  Failed persistence leaves memory unchanged and restores the control.
- Native session-only 15/30/60-minute or end-of-current-track sleep timer.
  It works with Settings closed/player hidden, includes suspension in timed
  deadlines and cancels end-of-track mode on track changes.
- Playback shortcut editor: `media_shortcuts` defaults preserve existing
  bindings; empty strings disable actions. Syntax, duplicate aliases and OS
  availability are checked on changed shortcut saves. Running bindings are
  retained until app restart. Volume shortcuts remain in precise-volume config.
  Playback bindings are editable only through local Settings patches.
- Renderer extension writes merge field patches; automatic volume persistence
  saves only `savedVolume`, preserving shortcut edits.

The `MIRLO_DEV_SRC` renderer override is also available; its source edits apply
on restart. Current verification limits are listed in
[architecture](docs/architecture.md#current-limits).

## Repository rules

- Do not push, publish, tag remotely, post external comments or change GitHub
  settings without explicit authorization.
- Do not spend money, create accounts/services or change legal, licensing,
  branding or naming terms without explicit authorization.
- Do not modify/delete personal files outside the repository.
- Never commit credentials, build artifacts, personal names/emails or local
  filesystem paths. Use environment variables or `<user>` placeholders.
  Functional GitHub URLs are allowed. Use the configured repo-local noreply
  commit identity.
- Preserve user changes. Keep documentation text-only and review any media
  for privacy before adding it.
- Playback stays in the official player: no stream extraction, downloads or
  DRM bypass. Ad blocking defaults off. No mini-player.
- Keep milestones documented in this file and `CHANGELOG.md`; commit locally
  with Conventional Commit messages. Document only implemented functionality
  and factual limits, not conversations, proposals or internal investigations.

## Layout

```text
app/ui/                      Embedded Settings and recovery pages
app/ui/command-palette.js    Local commands, quick search and navigation
app/ui/experience.js         Setup, accessibility, updates and extension health
app/src-tauri/src/experience.rs  Guide replay and restricted on-demand checks
app/src-tauri/src/lib.rs      Shell, commands, tray, windows and hotkeys
app/src-tauri/src/bridge.js   Player bridge and extension host
app/src-tauri/src/activity.rs    Lock, sleep and default output signals
app/src-tauri/src/background.rs  Background policy, timer and tray worker
app/src-tauri/src/startup.rs  Login and link validation
app/src-tauri/src/desktop.rs  Native actions and clipboard
app/src-tauri/src/quick_settings.rs  Native tray preferences and timer presets
app/src-tauri/src/config.rs   Configuration defaults, patches and persistence
app/src-tauri/src/preferences.rs  Extension field validation
app/src-tauri/src/settings_archive.rs  Settings exchange, profiles and recovery
app/src-tauri/src/library.rs  Music references, collections and listening history
app/src-tauri/src/storage.rs  Local storage inventory and cleanup
app/src-tauri/src/session.rs  Session modes, diagnostics, tray and lyric timing
app/src-tauri/src/plugins.rs  Extension registry and Settings manifest
app/src-tauri/src/hotkeys.rs  Playback/volume bindings and availability checks
app/src-tauri/plugins/        Twenty renderer extensions
app/src-tauri/capabilities/   Local/remote command permissions
docs/user/                   Installation, settings, themes, FAQ and scope
docs/architecture.md          Implemented components and boundaries
docs/release.md               Packaging and updater behavior
docs/linux-sources.md         Corresponding sources and rebuilding
tools/tests/                 Renderer, Rust-adjacent and packaging test helpers
tools/linux/                 Linux packaging scripts
poc/webview2-probe/           Standalone WebView2 executable
```

## Development

Build artifacts must stay outside OneDrive/source directories:

```powershell
$env:CARGO_TARGET_DIR = "$env:TEMP\mirlo-target"
$env:MIRLO_DEV_SRC = "$PWD\app\src-tauri"
$env:MIRLO_DATA_DIR = "$env:TEMP\mirlo-dev-profile"
cargo build --manifest-path app/src-tauri/Cargo.toml
& "$env:CARGO_TARGET_DIR\debug\mirlo.exe"
```

- Use debug builds for edits, not release builds.
- With `MIRLO_DEV_SRC`, bridge/plugin edits need a full app restart, **not**
  Reload player; the initialization script is captured at window creation.
- After the first debug build, quit from the tray and rerun
  `& "$env:CARGO_TARGET_DIR\debug\mirlo.exe"` directly for renderer edits.
  Invoking Cargo again can rebuild the embedded fallback scripts.
- `app/ui/*`, Rust and ACL changes need a debug rebuild.
- Reload player applies extension configuration, not edited disk sources.
- Unset `MIRLO_DEV_SRC` for embedded-source checks and release packaging.
- Use isolated `MIRLO_DATA_DIR` profiles for runtime tests. Never enable every
  extension in a personal profile; silence skipping and SponsorBlock can
  change normal track transitions.

Checks before commit:

```powershell
$env:CARGO_TARGET_DIR = "$env:TEMP\mirlo-target"
cargo fmt --manifest-path app/src-tauri/Cargo.toml --check
cargo clippy --manifest-path app/src-tauri/Cargo.toml --all-targets -- -D warnings
cargo test --manifest-path app/src-tauri/Cargo.toml --lib
node --test tools/tests/*.test.mjs
./tools/tests/measure-memory.test.ps1
```

Linux packaging:

```sh
python3 tools/tests/test_linux_packaging.py
python3 tools/tests/appimage-candidate/test_wrapper.py
python3 -B tools/tests/test_updater_manifest.py
```

With Mirlo closed, `./tools/tests/desktop.test.ps1` on Windows reuses
the debug executable and a temporary profile for hidden login, restore and
a local shortcut. Add `-SmartPause` for local silent audio, history with
restoration disabled, simulated lock and power messages and repeated
A-B seeks. It does not change the
system login entry, lock the desktop or suspend the computer.

The [application checks](app/README.md#checks) also cover GTK update
confirmation and WebKitGTK audio, Settings and renderer tests under a virtual display.

## Integration constraints

- Commands need registration in both the invoke handler and `build.rs`, plus
  the correct capability. Settings locale/runtime/patch/timer commands are local-only.
- New extension code needs registration, manifest metadata, matching defaults,
  attribution where applicable and tests. Keep upstream copyright headers.
- Build player UI through DOM APIs (Trusted Types). Do not use bare
  `yt-icon-button` elements; use the existing plain-button pattern.
- Use `__MIRLO_PLUGINS__.activeVideo()` and `onVideoEvent(type, handler)` for
  active media. The latter returns a disposer. YouTube Music can keep
  preloaded videos and replace the active element during navigation.
- Media `timeupdate` does not bubble; lyrics uses document capture listeners.
- Navigate restored tracks through the official router, not `loadVideoById`,
  to keep the interface and audio aligned. Real user input aborts restoration.
- Use the host `audio()` accessor; a one-shot audio-ready event can be missed.
- Additional WebView2 windows share the player's profile/browser arguments.
  Runtime creation runs off the event-loop thread and explicitly navigates
  after build.
- WebView2 focus/maximize/minimize checks use native Windows state where tao
  state can lag. Closing Settings must not exit the app.
- Avoid blocking Discord pipe reads; peek complete frames before reading.
- Route shell diagnostics through the file logger, not new println calls.
- Linux AppImage fallback deliberately loses renderer isolation when sandbox
  setup is unavailable. Preserve the warning and normal sandboxed path.
- Never alter final bundles after signing. Keep corresponding Linux sources
  and licenses alongside distributed binaries.

Build details: [app/README.md](app/README.md). Security boundary and platform
limits: [architecture](docs/architecture.md).
