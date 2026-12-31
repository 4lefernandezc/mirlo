# Changelog

Implemented changes by version. `[Unreleased]` is not included in published downloads.

## [Unreleased]

**0.1.17 (Windows and Linux)**

### Added

- Find the Settings button on first launch. Run optional setup or replay
  the guide and a short tour from General → Getting started.
- Adjust contrast, motion and text size in Settings, My library and the
  command palette. Use Ctrl+F to search settings and Enter to reach a match.
- Review installed release notes, check for updates in Settings and pause
  automatic startup checks for 24 hours. See available notes before
  confirming installation, download progress and clearer failure messages.
- Inspect individual extensions on demand. Review repeated errors, missing
  controls and possible preference conflicts in the local support summary.
  Switch to safe mode and disable specific extensions before returning.
- Include English and Spanish release notes in the draft updater manifest.
  Existing settings archives preserve accessibility options they lack.

### Fixed

- Restore Settings, lyrics and navigation controls when YouTube Music
  replaces the toolbar. Keep the first-run guide attached without repeating it.
- Keep recovery controls in sync with the tray. Ignore outdated extension
  failures and diagnostic results. Refresh warnings when preferences change.
- Avoid a second update prompt when a manual check precedes the startup check.
- Check every expected draft download and signature file before generating
  checksums, including installers without a dedicated updater entry.

## [0.1.16] - 2026-12-29

### Added

- Open the command palette with Ctrl+K, the tray or the Commands button.
  Search actions, settings, saved music, collections and recent listens.
  Select the catalog result to search in the official YouTube Music player.
- Switch repeat mode from the palette or Player tray menu, or assign a
  shortcut. The player-only palette shortcut defaults to Ctrl+K when free.
- Open My library from Settings or the tray. Save tracks, albums, artists
  and playlists, mark local favorites, save items for later and organize
  collections. Open saved links in the official YouTube Music player.
- Opt into local listening history with search, playback counts, estimated
  listening time and filters for partial, finished or skipped tracks.
  Choose a retention period or remove individual listens or all history.
  Recording pauses during discreet sessions.
- Export preferences as JSON, review changes and import selected categories.
  Mirlo saves the previous settings before applying a file, profile or backup.
- Keep up to 16 local settings profiles and ten recent restore points.
- Inspect local storage on demand. Clear player cache, temporary files,
  diagnostic logs, lyric offsets or saved lyric choices independently.

### Fixed

- Searching for the playing song by title no longer selects a favorite
  or Listen later action just because the title appears beside it.
- Now playing rejects edits if the track changes or a discreet session
  begins before the edit reaches the library. Saved items remain editable.

## [0.1.15] - 2026-12-26

### Added

- Visual theme editor with a live Settings preview, light and dark palettes,
  accent selection, corner radius, bar transparency and blur, text scale,
  density and JSON text exchange.
- Optional interface cleanup for home carousels, promotional banners,
  Explore, Samples, casting, ratings, the Related tab and side navigation.
  The editor links to album colors and video preferences.

- Search LRCLib by corrected title and artist, compare versions and
  remember a selection for each song. Return to automatic matching from
  the lyrics panel.
- Open temporary local LRC and TXT files, including in discreet sessions.
  Expand lyrics to full screen or the available window. LRC timing now
  handles fractional seconds, whole seconds and repeated timestamps.

- Optional smart pause for desktop lock, suspend and audio output changes.
  Resume is independently configurable for each cause and limited to the
  media Mirlo paused.
- Optional restoration of playlist, list position, speed, shuffle, repeat
  and supported navigation sections. Settings can reopen the previous
  launch's saved track in pause.
- A-B segment loops in the player, tray and shortcut editor.

- Optional Windows and Linux login launch, independent hidden startup
  and a playback preference for login sessions.
- Open YouTube Music links from Settings or the command line. The running
  instance handles links and skips pending playback restoration.
- A shared local and global shortcut editor with new desktop actions,
  including ten-second seeks, mute, speed changes and showing the player.
- Tray volume, clipboard, album and artist navigation, lyrics, speed,
  EQ bypass and profile cycling, plus a ten-minute timer extension.
- **Reduce background activity** in General. After 30 seconds hidden or
  minimized without playback, Mirlo pauses player discovery and lyrics
  lookups. Showing the player or resuming playback restores activity.
- **Quick settings** in the native tray menu for background activity,
  discreet sessions and sleep timers of 15, 30 or 60 minutes.
- A Windows benchmark for startup, memory and CPU use in an isolated
  profile, including a tray hide and restore check.

### Changed

- Disabled extensions defer initialization until first use. Enabled
  extensions share a single configuration read. Network requests no longer
  trigger periodic preference reads.
- The shell waits for media, window or timer events between updates.
  Settings stops checking the countdown while hidden or when the timer is off.
- On Windows, Mirlo stops rendering the WebView2 surface while idle and
  ignores focus transfers to a hidden parent. Playback keeps its surface.
  Mirlo requests a lower WebView2 memory target once per idle period for
  up to 15 seconds, extended to 50 when Windows reports low memory.
  Returning to the player or resuming playback ends the request early.
- Playback updates reuse the incoming report. Mirlo copies the resume
  snapshot for periodic saves only when a write is due.
- The renderer shares media event listeners, defers offscreen thumbnails
  and skips constructing unused video controls. The custom switch picks
  artwork sized for the display.
- Synced lyrics cache up to six searches within a shared text limit,
  release hidden panel elements and locate the active line by binary search.
- The Windows benchmark adds silent playback, process-level measurements
  and a comparison with background savings disabled.

## [0.1.14] - 2026-12-21

### Added

- Tray playback controls, optional track titles and timer status with cancellation.
  Restore the previous play state, always restore paused or skip restoration.
  Automatic pauses can apply at startup, between tracks or both.
- Custom sleep timers from 1 to 1,440 minutes, ten-minute extensions and an
  optional 30-second fade that preserves the saved volume.
- A five-band equalizer with preamp, original-sound comparison and up to 16
  named local profiles. Active EQ changes apply without a player reload.
- Adjustable lyric size, per-song timing in quarter-second steps and optional
  lookups only while the Mirlo lyrics panel is open.
- Shortcut recording and individual defaults, a restart button, an inactivity
  preference and a language choice for Mirlo (system, English or Spanish).
- A discreet session suspends Discord, notifications, position saves and
  optional lyric and segment requests. YouTube Music controls its own history.
- Temporary recovery without extensions or custom CSS via Settings, the tray
  or `--safe-mode`. Individual extensions can be reset separately.
- Local diagnostics with a copyable summary, shortcut and extension failures,
  and visible warnings when WebKit reports disabled renderer isolation.
- The remote player receives a smaller configuration and can save only its
  volume, caption language, video preference and current track's lyric timing.
  Rust validates extension patches. Restart and reload are local actions.
- Automated checks for Settings, the combined renderer, update decisions and
  final Windows and Linux updater entries. The Windows memory tool supports
  multiple timed samples of the same process tree.

### Fixed

- Restoring a session stops on input, media controls or disabling resume.
  A late router response cannot seek or pause an unrelated song. Timer
  eligibility and saved playback now use separate snapshots, so restore
  acknowledgements and ads cannot erase the saved position or pause state.
- Configuration reads no longer add intervals or reinstall event wrappers.
  Media events follow the active video once across player replacements.
- SponsorBlock cancels superseded lookups and rejects late segment lists.
- Equalizer filters run in series through a single output across video changes.
  Silence analysis sleeps while paused and releases its timer, listeners and
  audio connection when stopped. Beginning-only mode stops scanning after
  the first sound even on tracks with no silent intro.
- Settings retain pending shortcut restart guidance after unrelated changes
  and reopening. Volume steps are limited to 1–100%. A second launch with
  `--settings` opens or focuses Settings in the running instance.
- Automatic and manual saves preserve invalid configuration files before
  replacing them. The tray, offline screen and several player controls follow
  the selected Mirlo language with Spanish and English labels.
- Keyboard users can navigate the quality and caption menus. Changing captions
  leaves paused playback alone. Bulk ratings now require confirmation for a
  specific number of loaded tracks and keep the player's feedback visible.
- Linux hides unavailable Windows integrations and shows native GTK update
  dialogs. AppImage installation requires explicit approval and an existing
  image target. Linux packages and Windows portable copies update manually.

## [0.1.13] - 2026-11-18

### Added

- Playback shortcut editor in Settings for play/pause, next and previous.
  Empty fields disable individual actions. Saves check syntax, duplicate
  combinations (including volume shortcuts) and current OS availability;
  changes apply after restarting Mirlo.
- Settings follow the system UI language: Spanish for Spanish variants,
  English fallback. Five categories, accent-insensitive search, enabled-only
  filtering and reload/restart guidance.
- Session-only sleep timer: pause after 15/30/60 minutes or at the end of the
  current track, with countdown and cancellation. It runs with Settings
  closed or the player hidden. System sleep counts toward timed pauses;
  changing tracks cancels the end-of-track timer.

### Fixed

- Automatic volume saves update only the volume field, preserving shortcut
  edits and other extension preferences.
- Settings save individual field patches under a shared write lock, preserving
  unrelated edits and plugin values. Failed writes leave memory unchanged
  and restore the edited control.

### Documentation

- Guides describe implemented functionality, configuration and current limits.

## [0.1.12] - 2026-11-02

### Fixed

- AppImage startup respects the explicit sandbox fallback after a failed
  bubblewrap probe. Restricted hosts can start without renderer isolation;
  normal launches keep the sandbox enabled.

## [0.1.11] - 2026-11-02

### Fixed

- Disable autoplay respects manually selected tracks and no longer blocks
  resuming after an automatic pause. Shell media controls count as user intent.

### Added

- AppImage startup sandbox probe and warning. Its fallback was incomplete
  in this version and is corrected in 0.1.12.

## [0.1.10] - 2026-11-01

### Added

- Settings button in the player's top bar.
- Disk-source development loading for bridge/plugins through `MIRLO_DEV_SRC`;
  source changes apply after an app restart without a Rust rebuild.
- Custom CSS and four dark palettes: midnight, amoled, warm and forest.
  Presets suppress the per-track hero gradient; native preserves it.

### Changed

- Disable autoplay and synced lyrics enabled by default; navigation disabled.
- Video toggle uses the native switch with audio preferred when available.
- Custom theme has no enable toggle; native without custom CSS is a no-op.
- Removed the optional Discord client-id field from Settings; the configuration
  override remains supported.

### Fixed

- Bulk list actions use styled buttons, appear only on compatible lists with
  work to perform, refresh their icons and suppress repeated like notifications.
- Playlist/album navigation no longer triggers a bulk-action observer loop.
- Reload player no longer displays a leave-site confirmation.

## [0.1.9] - 2026-11-01

### Added

- Linux AppImage multimedia libraries for AAC/Opus playback and helpers for
  WebKit's sandbox.
- Linux corresponding-source archive, native notices/inventory and
  rebuilding/relinking instructions.
- Local connection-recovery screen with system light/dark colors, manual retry
  and automatic reconnection checks. Session data is preserved.

### Fixed

- Precise-volume wheel input applies only the configured step instead of also
  applying the player's larger native adjustment.

## [0.1.8] - 2026-10-20

### Changed

- Lyrics search responses are cached and the next queued track is prefetched.
- Lyrics use animated lines, active-line highlighting and empty-line spacing;
  reduced-motion preferences disable animations.

### Fixed

- Lyrics follow the active media element across player replacements and seek
  through the player API.
- LRC lines are sorted and repeated timestamps handled.
- Failed/stale lookups restore the player's native text instead of leaving
  the lyrics view blank.

## [0.1.7] - 2026-10-19

### Added

- Linux MPRIS media controls, metadata and artwork.

### Changed

- Faster playback restoration with saved-position navigation and bounded retries.
- Dark boot background for player and Settings.
- Closing hides to the tray by default; minimizing remains a normal minimize.
  Both behaviors are configurable.

### Fixed

- Playback restoration stops on real user input and keeps the selected track's
  audio and interface aligned.

## [0.1.6] - 2026-10-18

### Added

- Linux WebKitGTK support, AppImage/deb packages and XDG data storage.
- Missing-codec startup warning.

### Fixed

- Restored tracks load through the player's router so the player bar, cover
  and queue follow the audio.

## [0.1.5] - 2026-10-18

### Added

- Restore the last track, position and play/pause state on startup.

### Changed

- Discord Rich Presence enabled by default using Mirlo's public application ID.

### Fixed

- State reports and player helpers resolve the active video instead of a
  preloaded media element.

## [0.1.4] - 2026-10-18

### Fixed

- Refresh the player's activity timestamp to suppress the inactivity prompt.

## [0.1.3] - 2026-10-17

### Added

- Synchronized lyrics in the native Lyrics tab, with highlighting, scrolling
  and click-to-seek.

### Fixed

- Lyrics lookup checks the current video ID during rapid track changes.
- Suppress stale text while loading, prefer timed matches and support the
  player's alternative description wrappers.

## [0.1.2] - 2026-10-17

### Added

- Configurable minimize-to-tray behavior.

### Fixed

- Optional ad blocking also removes ad placements from player responses.
- Suppress the player's leave-site confirmation.

## [0.1.1] - 2026-10-17

### Added

- Windows portable ZIP with a `portable.txt` marker and adjacent `data` folder.
- Shared data-root resolution: `MIRLO_DATA_DIR`, portable marker, then the
  installed default. Error dialogs use the resolved log path.

### Changed

- Portable update checks provide manual download instructions, never launch
  the installer.

## [0.1.0] - 2026-10-17

### Added

- Tauri/WebView2 shell hosting the official player with a persistent profile.
- Global playback hotkeys, single-instance behavior and tray controls.
- JSON settings and local Settings window with extension toggles/options.
- Renderer extension host with lifecycle hooks, configuration and styles.
- Eighteen attributed extensions for appearance, playback, volume/EQ,
  captions/quality, list actions, SponsorBlock and LRCLib lyrics.
- On-demand Web Audio provider for audio extensions.
- Optional script/network ad blocking, disabled by default.
- Windows media session, track-change notifications and Discord Rich Presence.
- Window geometry persistence.
- NSIS/MSI installers, signed updater, file logs and native fatal-error dialogs.

### Fixed

- Discord activity updates across tracks, with cover artwork and progress timestamps.
