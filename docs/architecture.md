# Architecture

This describes the current source tree. See the [changelog](../CHANGELOG.md)
for changes since the latest published version.

## Components

```text
Rust/Tauri shell                    Player WebView
  windows, tray, hotkeys     IPC       music.youtube.com
  configuration             <->       injected bridge
  media integrations                  renderer extensions
  updater, logs, timer                official playback/session

Local Settings WebView
  static HTML/CSS/JS          IPC ->   Settings-only commands
```

Windows uses the installed WebView2 runtime. Linux uses WebKitGTK 4.1;
the AppImage includes its engine/multimedia libraries while `.deb` and source
builds use system packages. No Node.js runtime is shipped.

## Shell and persistence

`app/src-tauri/src/lib.rs` creates the main window, shared application state,
tray, global shortcuts and single-instance handler. Closing hides the player
by default; tray Quit exits. Minimize-to-tray is separately configurable.
The tray routes previous, play/pause and next through the same user-intent
handling as keyboard controls. It displays a cancelable timer and, only when
enabled, the current title. The worker caches native labels between changes
and replaces pending labels before updating the menu on the UI thread.
`quick_settings.rs` reuses the configuration writer, discreet-session handler
and timer commands from a native submenu. It refreshes any open local Settings
window without creating a WebView.

The data root resolves in this order:

1. Nonempty `MIRLO_DATA_DIR`.
2. `portable.txt` beside the executable → adjacent `data/`.
3. Windows `%LOCALAPPDATA%\Mirlo`; Linux `$XDG_DATA_HOME/Mirlo` or
   `~/.local/share/Mirlo`.

App-owned files include `config.json`, `playback.json` and `logs/mirlo.log`.
Before replacing an invalid configuration, the writer preserves its original
bytes in a numbered `config.invalid-<n>.json` file or returns a save error.
Windows also stores `window-state.json` and the persistent WebView2 profile
under this root; Linux's web profile is managed by WebKitGTK/Tauri.
Configuration has general fields plus a per-extension `plugins` map.
Defaults fill missing fields and versioned migrations handle existing files.

The local `manage_settings` command projects an allowlist of preferences
into `mirlo-settings-1` snapshots. Exports use a new file in Downloads.
The player never receives the profile library. `settings-library.json`
contains up to 16 named snapshots and ten timestamped backups. Before
committing a restore, the shell validates the snapshot and the merged
shortcuts, recomputes the requested diff under the configuration lock and
rejects stale previews. It writes the recovery snapshot before using the
normal settings commit path. A failed commit attempts to restore the previous
backup list. No unselected categories or excluded fields are replaced.

The local `manage_storage` command runs on demand off the event loop. It
skips links and Windows reparse points. It counts WebView2's default HTTP
cache within the profile or adds WebKitGTK's reported disk cache usage on
Linux. Cleanup uses WebView2's disk-cache flag or the WebKit context cache
API. File cleanup accepts only fixed Mirlo log and temporary names. Clearing
stored lyric versions requests removal of a single player-origin key and
does not read the saved identifiers. Details are in [Settings](user/settings.md#storage).

Settings queues field patches; Rust validates and merges them while holding
the same write lock used by other configuration commands. Persistence succeeds
before replacing in-memory state. Failure restores the edited Settings control.

`media_shortcuts` stores play/pause, next and previous accelerators, with
defaults for existing configurations. `desktop_shortcuts` holds additional
actions and `local_shortcuts` selects window scope per key. `hotkeys.rs`
checks normalized duplicates across all three groups including volume.
Only enabled global keys are probed with the OS. Player-only assignments use
a hidden window menu. Both paths dispatch fixed native action IDs.
Clipboard writes require an explicit shell action and use the current
non-ad playback report. The renderer has no clipboard command.
Running assignments remain unchanged until restart. Settings compares the
configured active bindings against those requested at process launch. The
restart reminder survives player reloads and closing the Settings window.
A competing application can claim a key after a successful check. Startup logs
registration failures without stopping the player. Local Settings supports
manual entry, key capture and restoration of each default. The language
preference (system, Spanish or English) also takes effect on restart.

`preferences.rs` validates extension patches against the manifest and checks
the graphic EQ and profile schema. Unrelated hand-edited fields survive saves.
Reset removes one extension's overrides and any associated lyric offsets.

The shell moves incoming media reports into the player state. It copies
the resume snapshot out of the lock only when a periodic write is due
(every 30 seconds) and flushes the latest resumable state on exit or restart.
The timer sees the current media including ads and ended tracks. The resume
file uses the last valid non-ad track, with an explicit position and pause
state. Control acknowledgements leave both snapshots alone. A new bridge
clears stale timer eligibility until the page reports fresh media.

Restoration uses the official player's router and checks the target before
seeking or changing playback. It stops on trusted user input, shell media
controls, entering a discreet session or disabling resume. Early cancellation
also disarms later retries. The startup policy can force the saved track to
open paused while preserving its position.

## Command palette

The tray and player accelerator open the Settings window at `#commands`
or focus its existing document. This keeps the command index, shortcut
assignments and local music data in the trusted window. The player uses
a local native accelerator for Ctrl+K unless a previous active binding
already uses that combination. Explicit assignments use the normal scope
and collision checks.

The palette creates its dialog on first use. It indexes the rendered
Settings rows and reuses shortcut labels, the native sleep timer and
existing desktop actions. Nonempty input coalesces for 90 ms. The local
`manage_library` quick view returns up to ten distinct references and five
collection names. Blank searches show up to four saved items. History
matches require text and a non-discreet session. A new query, media event,
mode change or dismissal invalidates outstanding results. Current-track
marks recheck identity at commit time.

Only Settings can invoke `palette_action`. It accepts a fixed set of
desktop actions, dismissal and explicit catalog search. The shell builds
the official search URL with one encoded query parameter of up to 200
characters. Both catalog searches and validated saved links cancel
pending session restoration before navigation.

## Local music library

The tray opens the same embedded Settings page at `#library`. Its
`manage_library` command is available only in the local window. The player
reports its existing media state and receives no library data. Settings
requests 25 items per page when opened, filtered or refreshed. Track changes
send an empty notification to an existing Settings window. Search and
collection edits run locally. The existing `open_music_link` command validates
destinations again before navigating the player.

`music-library.json` contains local marks, collections, history preferences
and recent listens. It stores a canonical link, type, title and artist
for each reference. Track URLs retain only the video ID. The shell reads
at most 24 MiB, validates the format and preserves unreadable files.
Manual changes replace the in-memory catalog only after a successful
temporary file write and rename. Neither playback snapshots nor preference
backups contain this catalog. See [My library](user/settings.md#my-library)
for limits and deletion behavior.

Recording starts disabled. Rust measures time between advancing samples
with a monotonic clock, independently of resume. An ad, pause or seek
invalidates the timing sample. A discreet session drops the active listen.
Deleting its row keeps the in-memory play identifier until a track change,
end or reload so later progress cannot recreate it. The shell checks
retention on load, on library access and hourly during player reports.
Automatic saves are throttled to once per minute, with pending changes
flushed at normal exit, restart and discreet-mode transitions. Abrupt
termination can lose the latest unflushed progress.

## Playback events and extended recovery

`activity.rs` receives Windows session and power messages on the player
window and subscribes to WinRT default render device changes. Output IDs
are compared using process-local tokens. The Linux shell subscribes to
login1 sleep and desktop screen saver signals over D-Bus. When enabled,
the Linux bridge reacts to media device changes and compares the first
exposed output. Signal availability varies across desktops and devices.

The bridge associates a smart pause with one video element, source and
track ID. Unlock, wake and reconnection release separate holds. A pending
resume cannot override manual input, replacement media or timer expiry.
A-B points share the identity checks and use active media time updates.

`playback.json` accepts older snapshots. Optional context fields are
bounded at ingestion. Section recovery uses an allowlist that excludes
search strings. The shell retains the startup snapshot separately from the
periodic mirror for the Settings-only `restore_session` command. Manual
recovery forces pause. A generation check prevents an earlier retry loop
from taking over. List positions in watch links are one-based. Queue
options are applied only when supported and after verifying the track.

## Desktop startup

`startup.rs` registers the current executable with `--login` in the current
user's Windows Run key or XDG autostart directory. Linux prefers an existing
AppImage path. Changes are made only when the login preference changes.
A failed config write attempts to restore the preceding registration.
The quiet login guard covers player documents created during the first
minute of startup and releases on trusted input or a shell playback action.

The local `open_music_link` command and command-line arguments use the same
route validator. It rebuilds HTTPS URLs on the exact music.youtube.com
host, excluding credentials and unrelated query parameters. A cold launch
uses the validated URL for the first navigation. A second launch cancels
pending restoration before navigating the existing window.

## Background activity

`background.rs` combines shell visibility, the current media snapshot and
the local `reduce_background_usage` preference (enabled by default). The
worker waits on a channel with at most one pending notification. A hidden
or minimized player with no active playback starts a 30-second grace period.
A new document restarts the grace period. Showing the player, resuming
playback or disabling the preference cancels it and restores normal activity.

The bridge disconnects its discovery observer and pauses the fallback scan
and optional inactivity signal while idle. The lyrics extension aborts
requests, removes its observer and clears cached searches and rendered lines.
Media listeners, playback controls and sleep timers remain available.
A play event reconnects discovery immediately. Lyrics still respect
on-demand and discreet settings.

On Windows the shell hides the [WebView2 controller](https://learn.microsoft.com/en-us/microsoft-edge/webview2/reference/win32/icorewebview2controller#get_isvisible)
only after this grace period. Hiding it during playback can pause muted
media. Resuming playback or restoring the window reactivates rendering.
A focus transfer to the hidden parent window does not count as a restore.

On entering idle the worker checks the [Windows low-memory signal](https://learn.microsoft.com/en-us/windows/win32/api/memoryapi/nf-memoryapi-querymemoryresourcenotification)
once. It requests a low [WebView2 memory target](https://learn.microsoft.com/en-us/microsoft-edge/webview2/reference/win32/icorewebview2_19).
The request lasts up to 15 seconds, or 50 seconds if Windows reported
low memory. A failed check uses the shorter interval. The worker restores
the normal target on expiry or earlier activation. Timer updates cannot
extend the request. The renderer stays idle after expiry without polling
memory or repeating the request. Linux and older Windows runtimes still use the
renderer changes. Mirlo never suspends the official player. The service
can continue running scripts and using the network in the background.

## Bridge and permissions

The initialization script executes player code only on `music.youtube.com`,
not Google sign-in or the local recovery page. It exposes `window.__mirlo`
player controls, reports metadata/playback state and hosts extensions.
Active media resolves from `#movie_player video`, with a video-element fallback.

Tauri commands must appear in both `build.rs` and the invoke handler.
`capabilities/main.json` limits the remote player to `get_player_config`,
`set_plugin_config`, `lyrics_timing`, `report_player_state` and `open_settings`.
The player receives extension options without global shortcuts or saved EQ
profiles. It can patch `savedVolume`, `lastCaptionsCode` and `hideVideo` for
their respective extensions. Lyric timing is scoped to the active non-ad
track. The command rejects access in recovery and discreet modes.
`capabilities/settings.json` grants the local window the full preferences,
manifest, locale, runtime diagnostics, patches, resets, session modes, timers,
profile and backup management, storage actions, reload and restart.
Only Settings can request `show_guide`, `inspect_extensions` or `update_action`.
There is no remote filesystem path command.

A new config sets `guide_pending`. On the first focused, visible display
of the Settings button, the player sends `guide-shown` through the existing
report channel. A successful save consumes the flag. The optional setup
form lives at `#welcome` in local Settings and saves one field patch.
After toolbar replacement the bridge reattaches the original Settings,
lyrics and navigation controls on navigation or the next discovery pass.
Idle mode suspends both paths until the player wakes.
Guide replay and diagnostics use fixed player queries with a three-second
timeout. Only allowlisted statuses for known extension IDs reach Settings.
No periodic inspection runs. Failure counts saturate and reset on exit.

`session.rs` keeps recovery and discreet mode in memory. Recovery skips the
extension registration callback entirely, including theme CSS. Discreet mode
clears any pending restore, suspends resume writes, prevents tray titles and
suppresses Discord and notifications. The bridge aborts LRCLib and SponsorBlock
requests and blocks further lookups until the session mode is cleared.
Official history and SMTC/MPRIS remain independent. The local support summary
uses fixed installation, desktop, engine, codec and isolation fields, shortcut
counts and known action and extension names. It excludes player metadata,
arbitrary errors, paths and URLs.

Player reports drive native media status, notifications, playback persistence
and timer synchronization. A media report wakes the tray worker when the
play state, title or ad status changes. Renderer code never receives the
updater signing key.

## Extensions and audio

The initialization script wraps the twenty sources under
`app/src-tauri/plugins/` in functions. The host reads the restricted
configuration once on startup. It runs only enabled modules and defers
the remaining bodies until first activation. Reloading the player can pick
up new overrides with the same embedded script. Definitions provide defaults,
optional styles and hooks such as `start`, `onPlayerApiReady`, `onIdleChange`
and `stop`.
Configuration combines defaults with user overrides; styles use adopted
stylesheets. UI controls are built with DOM APIs to work with Trusted Types.

The bridge installs document event hooks once and can turn the single
inactivity interval on or off. Discovery groups bursts of DOM changes into
one scan per 100 ms. Media and navigation events are handled directly. A
ten-second fallback covers missed page changes while discovery is active.
The bridge gives pending catalog and queue thumbnails browser loading hints
and defers offscreen thumbnail rendering on supported engines. It preserves
explicit loading policies. Custom video controls select cover artwork
according to display size and pixel density. Native and disabled modes skip
creating those extra controls. The host shares one capture listener per
media event across subscribers.

Extensions can use `activeVideo()` and `onVideoEvent(type, handler)` to follow
replacement video elements while ignoring preloads. The API handle follows
the current player without re-running plugin UI hooks. SponsorBlock cancels
earlier requests and checks request identity and track ID before using results.

The host creates an AudioContext on demand when an enabled extension declares
`audio: true` or a timer fade starts. Each video has a reusable media source.
Only the active source feeds the shared gain input returned by `audio()`. The bridge also emits
`ytmd:audio-can-play`. Equalizer filters form one series path to the output.
The silence analyser taps the input independently and stops polling on pause.
Graphic bands at 60, 230, 910, 3600 and 14000 Hz complement existing custom
JSON filters and bass boost. EQ bypass restores the direct path. Local profiles
store bands, preamp and bass boost. The WebKitGTK offline audio test measures
a synthetic PCM signal with neutral filters, −6 dB preamp and bypass.

The theme editor previews a sample locally using validated fields. The
`mirlo-theme-1` text format includes the palette, accent switch and color,
radius, transparency, blur, text scale and density. Settings imports them
in one patch. The native validator checks the manifest bounds and hex
color format. The player cannot write these fields. Cleanup uses static
selectors in the existing theme sheet, without observers or polling.
Custom CSS still follows generated styles.

Lyrics use LRCLib with retries and next-track prefetching. The cache shares
in-flight requests and retains up to six searches with a combined limit of
262,144 UTF-16 code units for keys and text fields. Results over budget are
still delivered. Closing the panel releases its rendered lines. Highlighting
uses binary search over sorted timestamps and each container shares a single
click handler.
On-demand mode limits queries to the open Mirlo panel and disables prefetch.
Timing corrections apply to highlighting and seeking, in steps of 250 ms.
Timed lyrics replace compatible native Lyrics descriptions and also appear in
an overlay, with highlight/scroll/click-to-seek and reduced-motion support.
Unavailable timed lyrics fall back to native/plain text.

Manual lookups share the same cache, including LRCLib record lookups by
positive integer ID. The chooser retains at most 100 matches within a
262,144-code-unit text budget. The player origin's local storage holds
up to 256 video ID / LRCLib ID pairs separately from native timing data.
Extension reset does not erase site storage. Discreet sessions bypass both
the network and choice storage. A file input reads only selected LRC/TXT
files (256 KiB maximum) into the page, with no native file access. The LRC
parser caps timestamp expansion at 4,096 entries and 262,144 code units.
Selection revisions discard late search and file results. Manual choices
invalidate automatic requests without cancelling same-track timing reads.

## Platform integrations

| Integration | Windows | Linux |
| --- | --- | --- |
| Desktop media session | SMTC | MPRIS |
| Global app shortcuts | Supported | X11 only |
| Track notifications | Native toasts when not foreground | Not implemented |
| Discord Rich Presence | Local named-pipe IPC | Not implemented |
| Optional request blocking | WebView2 filter and scripts | Scripts |

Ad blocking is disabled by default. The shell pushes saved changes directly
to the bridge, which removes ad placements from player responses while
enabled. The official player handles playback. Mirlo has no stream extraction
or download pipeline.

## Sleep timer

The session-only timer uses a 1–1440 minute wall-clock deadline or the
loaded non-ad track ID. The background worker wakes once a second only for a
timed deadline or an unacknowledged pause. Track timers rely on media events.
Deadlines include time spent suspended. Settings checks timer status on
opening or becoming visible, on tray changes and once a second while the
window is visible and a timer is active. Timers expire on app exit. Clock
changes affect timed deadlines.
Extensions of ten minutes retain the original fade choice. The optional
30-second fade adjusts Web Audio gain independently of the volume preference.

A capture-phase `ended` listener handles the active track; other media elements
and identified ads are ignored. Changing songs cancels end-of-track mode.
Generation IDs reject stale callbacks. A four-second late-autoplay guard is
released by real input or shell media controls.

## Recovery, sandbox and updates

Main-frame DNS/transport failures navigate to a bundled recovery page with
manual retry and nonoverlapping automatic probes. Certificate failures, HTTP
errors and cancelled loads are not relabeled as offline.

Linux normally enables WebKit's renderer sandbox. The AppImage probes bundled
bubblewrap and explicitly disables the sandbox when required namespace/mount
operations fail. **That fallback loses renderer isolation**, logs a warning
and displays a notice in the player and Settings. `.deb`/source builds do
not run the AppImage probe.

Startup checks respect a local deferral timestamp. Only one check can run
at a time. A manual check supersedes the delayed check for that launch
and leaves manual retries available. Only local Settings receives progress changes,
at whole percentage points or when the update phase changes.
The updater checks the GitHub release manifest, verifies signatures against
the embedded public key and installs only after confirmation. Linux uses GTK
dialogs on the event loop. Only Tauri AppImage bundles with an existing image
file can self-update on Linux. Windows portable and Linux `.deb` copies use
manual updates. Linux packaging signs only final assembled artifacts and
includes [corresponding sources](linux-sources.md).

## Current limits

- Upstream player DOM/API changes can affect extensions.
- Native Linux GPU/PipeWire, signed-in session persistence and H.264 under the
  forced sandbox are not verified across supported hardware.
- WebKitGTK checks run with local fixtures for the combined renderer, audio
  graph and Settings at 640 px. Desktop input, accessibility, long timed
  waits, actual suspension and signed-in song/ad transitions have limited
  coverage.
- The shortcut editor's OS-conflict and key-routing behavior has no Linux
  desktop runtime verification.
- The isolated GTK confirmation test does not install an update. An upgrade
  between signed AppImages and live Web Audio playback across song changes
  still need end-to-end validation.
