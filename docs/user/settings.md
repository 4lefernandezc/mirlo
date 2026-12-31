# Settings and sleep timer

This guide covers Mirlo 0.1.17. See the [changelog](../../CHANGELOG.md)
for changes by version and release status.

Open Settings with the sliders button in the player, from the tray menu or
with `mirlo.exe --settings`.

## Getting started

A new Mirlo profile highlights the sliders button in the top bar once
the player is visible and focused. **Got it** or **Escape** dismisses the
hint. Clicking the highlighted button opens regular Settings. **Open
settings** in the hint opens the optional setup wizard.

In **General → Getting started**, choose **Set up Mirlo**, **Locate the
Settings button** or **Take a quick tour**. The tour introduces commands,
the local library and the tray. Replaying the highlight requires the player
to be loaded with the Settings button enabled and safe mode off.

Setup covers language, palette, login and window behavior, autoplay,
extensions, privacy and media shortcuts. **Back** preserves edits while
you move between steps. **Skip** and **Escape** discard them. **Save
choices** writes only changed fields. Follow any reload or restart notice.
Existing profiles can open setup without resetting their preferences.

## Accessibility

Open **Appearance → Accessibility** to use higher contrast, reduce motion
or choose 100%, 110%, 125% or 150% text size. Changes apply immediately
to Settings, My library and the command palette. Player text uses the
separate theme editor. The local interface also respects the operating
system's reduced-motion preference.

Use **Tab** and **Shift+Tab** to navigate. In Settings, **Ctrl+F** focuses
search. **Enter** jumps to the first matching setting and **Escape** clears
the search field. Result counts are announced to assistive technology.

## Command palette and quick search

Press **Ctrl+K** in the player or Settings. You can also choose
**Command palette** in the tray or **Commands** in Settings or My library.
Type part of a title, artist, collection, command or setting. Use the
arrow keys and **Enter**, or click a result. **Escape** dismisses the
palette. If it opened its own temporary Settings window, dismissing it or
running a player command closes that window.

- Control playback, cycle the official repeat button, open lyrics when
  enabled or start a sleep timer. To change the theme or equalizer,
  select its Settings result and adjust the controls there.
- Choose **Add to local favorites** or **Listen later** to mark the
  current track. Both actions leave your account's likes unchanged.
- Choose a collection to open it in My library. Selecting a song, album,
  playlist or artist opens its official link in the player.
- Search includes retained listens only after you type. In a discreet
  session, quick search excludes history and the current track. You can
  still search saved items.
- Select **Search YouTube Music** to send the displayed query to the
  official catalog. Typing searches this device. Mirlo clears the input
  when you dismiss the palette.

See the [shortcut editor](#shortcut-editor) to change the player binding.
Settings keeps Ctrl+K for its own palette and lets **Record** capture it.

## My library

Open **My library** from the tray or the top of Settings. Use the **Settings**
button to return to your preferences. The two views share one local window.

- Choose **Favorite** or **Listen later** beside the current track or a
  history entry to save it. Each mark can be switched off independently.
  The item stays in **Saved** until you choose **Manage → Remove from library**.
  These marks leave your YouTube Music likes and playlists unchanged.
- Use **Save a YouTube Music link** to add a track, artist, album or playlist.
  Paste an HTTPS link from `music.youtube.com`, enter a title and optionally
  an artist. Use the type selector for ambiguous album, playlist or
  `/browse` links. Saving the same canonical link updates its label.
- Enter a name and choose **Create collection**. Use **Manage** on an item
  to add it to one or more collections. Select a collection to view it,
  rename it or delete it. Deleting a collection keeps its items in **Saved**.
- Search by title or artist and filter by type. Select a title to open the
  official player. Availability and sign-in requirements depend on YouTube
  Music. Mirlo stores references on this device and does not save audio.

The library holds up to 2,000 saved items and 64 collections. Collection
names can contain up to 48 characters. **General → Storage** measures the
library file. Settings exports, profiles and restore points exclude it.

### Listening history

Under **My library → History**, enable **Record local history** to start.
It defaults off and works independently of playback restoration. The default
retention is 30 days. Choose 7, 30 or 90 days, or **No time limit**. All
options keep at most 5,000 listens. Shortening the period can delete old
entries after confirmation. Turning off recording keeps existing entries.

Each entry shows the local date and time, estimated listening time, status
and count of retained plays for that track. Counts include partial listens.
Mirlo counts a play after it sees playback advance. It excludes reported
ads and ignores pauses, seeks, stalls and gaps longer than five seconds.
**Finished** means the player reported an end or the track changed after
reaching 90% of its duration. **Skipped** means the track changed earlier.
**Partial** includes ongoing listens and sessions interrupted by a reload,
a discreet session or quitting. Use **Refresh** for the latest elapsed time.

Choose **Manage → Delete listen** for a single entry. **Clear history**
removes all listens, including filtered results. Both actions keep saved
items and leave the service's history unchanged. A discreet session hides
the current track in the library and suspends local recording. Existing
saved items and history remain accessible.

## Starting Mirlo and opening links

In **General**, turn on **Launch at login** to start Mirlo automatically
for your Windows or Linux user. **Start hidden in the tray** also applies
to manual launches. Both options default off. Check that your desktop
shows tray icons first. Run `mirlo --show` to show the window.
After moving a portable executable or AppImage, toggle login launch off
and on again to update its location.

By default a login launch restores a saved position paused and blocks
unattended startup playback. **Playback → Allow playback on login** uses
your normal restoration and autoplay preferences instead.

Paste an HTTPS link from `music.youtube.com` into **General → YouTube Music
link** and select **Open link** or press Enter. You can also pass a quoted
link as a command-line argument. Supported routes include songs, playlists,
album and artist browse pages and channels. Song links accept a playlist
and a starting position in seconds (`t=90s` or `start=90`). An explicit
link opens in the player window and takes priority over session restore.
Mirlo leaves your browser's link associations unchanged.

## General preferences

**Tray → Player** includes volume, mute, ten-second seeks, speed, lyrics,
copying a song link or title and artist, and opening the current album
or artist when the player exposes the corresponding links. Lyrics require
the extension. **Toggle equalizer** first enables EQ and then switches
between processed and original sound. **Next EQ profile** cycles through
saved profiles or opens Settings if none exist. **Add 10 min** is available
for timed pauses with at most 1,430 minutes left.

The tray menu lets you play or pause, skip forward or back, see the remaining
timer and cancel it. **Appearance** has an optional track title in this menu,
off by default. Close-to-tray defaults on and minimize-to-tray defaults off.
Use **Quit** in the tray to exit.

**Tray → Quick settings** lets you change background activity, toggle a
discreet session or start a timer for 15, 30 or 60 minutes without opening a
window. A preset replaces any running timer and starts without a fade.
Use **Playback → Sleep timer** for a fade or a custom duration.

**General → Reduce background activity** is on by default. After 30 seconds
with the player hidden or minimized and playback stopped, Mirlo pauses its
search for interface changes and clears temporary lyrics data. Music keeps
playing in the tray. Showing the window, starting playback or switching
off the option restores normal activity. The preference survives restarts.

On Windows, Mirlo also stops drawing the idle player and asks WebView2
to free memory for up to 15 seconds. If Windows reports low memory when
the player becomes idle, the request can last up to 50 seconds. CPU use
may rise briefly while WebView2 frees memory. The request ends early if
you show the player or resume playback. See the
[Windows measurements](../../app/README.md#windows-idle-measurements).

In **Playback → When Mirlo opens**, restore the previous state (default),
restore the same position paused or skip restoration. Choosing a song, using
media controls or disabling resume during startup cancels a pending restore.
**Disable autoplay** separately controls pauses on the first automatic load,
between tracks or both (default). An explicit play command takes precedence.
Turn off **Keep playing during inactivity** to stop the periodic activity
signal. Ad blocking is off by default.

Startup update checks are enabled by default. Windows also enables Discord
presence and background track notifications by default. Linux hides both.

## Smart pause

In **Playback → Smart pause**, choose when Mirlo should pause. All options
start off. Each resume switch requires its corresponding pause switch.

| Pause trigger | Optional resume condition |
| --- | --- |
| Desktop lock | Unlock |
| System sleep | Wake |
| Change of default audio output | Return to the original output |

Wired or Bluetooth headphones are covered when their connection changes the
reported output. Changing outputs manually can also trigger a pause. Windows
uses default playback device events. Linux depends on desktop screen saver
and sleep signals and the output devices visible to WebKitGTK. Mirlo does
not request microphone access. Some desktops report screen saver activation
without locking, or expose no distinct output device IDs.

If several events overlap, all must clear before playback can resume.
Mirlo leaves a manually paused track alone. A new track, player input,
changing these preferences or an expired sleep timer cancels a pending
resume. The service may also prevent automatic playback.

## Extended sessions

**Playback → Restore playlist and playback options** includes the list ID
and position, playback speed, shuffle and repeat when available. An album
can be restored when the player exposes its list. Mirlo tries the song
alone if the saved list cannot be opened. A generated queue or a list that
has since changed may differ. **Reopen the last supported section** returns
to Home, Explore, Library or its playlists, albums, songs or artists pages.
Both options are off by default and require playback restoration.

**Recover previous session** opens the saved track in pause using the
snapshot read when Mirlo started, even if another track has since played.
The button requires a saved session, restoration enabled at launch and now,
and discreet mode off. User input can interrupt recovery.

## Loop a segment

Open **A–B** in the player, use **Tray → Player** or assign shortcuts
under **General → Playback shortcuts**. Mark A at the start, then B at
least half a second later. Marking B returns to A. Clear the loop to
continue normally. Loop timing follows media updates and can vary slightly.
A new A replaces both points. Points clear on an ad, a track or media
change, reload or entering discreet mode. An end-of-track timer clears
the loop and prevents new marks until the timer ends or is cancelled.

## Session privacy and recovery

- **General → Discreet session** suspends Discord, notifications, track titles
  in the tray, position saves, local history, LRCLib lyrics and SponsorBlock queries. It
  preserves the previous resume file. YouTube Music history, desktop media
  controls, preference saves and update checks operate independently.
- **Run without extensions** reloads the player without extensions or custom
  CSS. Use the tray menu or launch with `--safe-mode` if the player controls
  are inaccessible. Re-enable extensions from the tray or Settings.
- Both modes end when Mirlo exits. To discard a single extension's stored
  preferences, choose **Reset** on its card and confirm **Restore defaults**.
  This also removes that extension's saved EQ profiles or lyric offsets.
- **Local diagnostics** shows installation type, engine, desktop session,
  supported codecs, shortcut status, extension errors and any disabled
  renderer isolation warning. **Copy summary** copies it for your review.
  It excludes account details, file paths, URLs, key combinations and songs.

Open **Local diagnostics** or select **Refresh** to inspect extension status.
The current page may still be waiting for the player. A missing control
means a Settings, navigation, lyrics, caption or quality button is detached.
Warnings flag overlapping album and custom theme colors or an enabled
autoplay extension with both pauses turned off. Changing a preference
refreshes these hints. Use **Refresh** to check the running player again.

Errors are counted until Mirlo quits, including across player reloads.
Choose **Run without extensions** to troubleshoot. **Disable** turns off
one switchable extension without erasing its preferences. Select **Return
to normal mode** to reload the other extensions. Outside safe mode, use
**Reload player** after disabling an extension.

## Settings profiles and backups

Open **General → Settings profiles and backups**. **Export settings**
creates a new `Mirlo-settings-<timestamp>.json` file in Downloads.
Keep a copy outside the Mirlo data folder if you plan to remove the app.

- Choose **Back up now** to keep a local restore point. Mirlo keeps the
  ten newest manual and automatic backups together.
- To save a setup you use often, enter a unique name and choose **Save
  profile**. You can keep 16 profiles with names up to 40 characters.
  Choose a profile under **Import from** to rename, replace or delete it.
  To rename, enter the new name in the same field. Replacing a profile
  saves your current preferences over that profile.

To restore preferences:

1. Choose a profile, dated backup or **Settings file**. For files, pick a
   Mirlo settings export (JSON up to 256 KiB). Theme JSON and raw
   `config.json` files use different formats.
2. Leave checked only the categories you want to replace. **General**
   includes login launch, language and playback shortcuts. **Sound**
   includes volume keys and their scope.
3. Select **Preview changes** and review each old and new value. Missing
   extension overrides in a selected category return to their defaults.
4. Choose **Apply and back up**. Mirlo saves your previous preferences,
   applies the changes and refreshes Settings. Follow the reload or restart
   reminder if shown. If the reviewed changes are stale, preview again.
   To undo an import, select the latest backup and repeat these steps.

Exports, profiles and restore points include shortcut combinations and
active EQ settings. They exclude sign-in data, cookies, credentials,
Discord application IDs, custom service URLs, custom CSS, named EQ profiles,
remembered volume, last captions language, song data, session modes and
timer state. These exclusions are preserved when you restore. Review an
export before sharing it. The JSON is plain text.

## Storage

Open **General → Storage** to measure local usage. **Refresh** runs a
new scan. The total includes files in Mirlo's data folder plus the disk
cache reported by WebKitGTK on Linux. Other browser data managed separately
by Linux is outside this estimate. Extension sizes estimate the settings
already counted in `config.json`. **Manage** jumps to that extension's
controls, including its individual reset.

Each cleanup asks for confirmation. Clearing the player cache keeps cookies
and sign-in data. The player can immediately cache resources again. Temporary
file cleanup only removes leftover settings, backup-library and window-state
writes. It preserves numbered invalid configuration backups. Diagnostic
log cleanup clears the current and rotated logs and resumes logging.
Song timing corrections and saved lyric versions have separate controls.
Open the official player outside discreet and recovery modes to clear saved
versions. This request targets only Mirlo's lyric choices in site storage.

## Shortcut editor

In **General → Playback shortcuts**, choose **Record** and press the desired
keys. Escape cancels recording. You can also type a Tauri accelerator such
as `Ctrl+Alt+K` or clear a field to disable that action. **Default** restores
one binding. Existing configurations retain the following defaults.

| Action | Default |
| --- | --- |
| Play/pause | `Ctrl+Alt+Space` |
| Next | `Ctrl+Alt+ArrowRight` |
| Previous | `Ctrl+Alt+ArrowLeft` |
| Command palette | `Ctrl+K` in the player, when free |

Choose **Global** or **Player only** per action. The global media switch
controls global assignments except volume. Volume keys require **Precise
volume** and keep their existing values. Player-only shortcuts remain active
when global shortcuts are off. Avoid assigning unmodified typing keys.

An existing active assignment of Ctrl+K takes priority over the palette's
default binding. You can choose a different combination for the palette.
Explicitly assigned keys use the usual conflict checks.

Other actions start unassigned. They include the Player tray actions,
showing or hiding Mirlo, opening Settings, discreet mode, extending the timer
and liking the current song. Like uses the official player button when
available and can change your account. It does not remove an existing like.

Saving rejects invalid syntax, duplicate enabled combinations (including
aliases such as `Ctrl`/`Control`) and global combinations the OS cannot register.
On failure the field returns to its saved value. The check temporarily probes
new combinations without replacing the running bindings.
**Restart Mirlo** applies changed assignments after queued saves finish.

The restart reminder remains visible after other edits, reloading the player
or reopening Settings. It clears when you restore the startup assignments or
restart Mirlo. Enabling or disabling Precise volume with global keys assigned
also changes the active bindings. Volume steps range from 1 to 100 percent.

Availability can change after the check if another application claims the
combination. Startup registration failures are logged. Global app shortcuts
on Linux require X11; desktop media keys use MPRIS independently.

## Extensions

| Extension | Default | Function |
| --- | --- | --- |
| Blur nav bar | Off | Blurred navigation background |
| Compact sidebar | On | Icon-only sidebar |
| Album color theme | Off | Colors from the current artwork |
| Video toggle | On | Native audio/video switch; audio preferred when available |
| Unobtrusive player | Off | Hide the player view while browsing |
| Disable autoplay | On | Pause automatic track loads while respecting manual selection |
| Exponential volume | Off | Finer low-volume curve |
| Playback speed | Off | Speed control in the song menu |
| Skip silences | Off | Skip detected silent sections |
| Equalizer | Off | Five bands, preamp, bass boost, local profiles and custom filters |
| Precise volume | On | Volume HUD, wheel/arrows and optional global shortcuts |
| Skip disliked songs | Off | Skip tracks marked disliked |
| Captions selector | On | Select captions and optionally remember their language |
| Quality changer | On | Select an available playback quality |
| Navigation buttons | Off | Back/forward in the top bar |
| SponsorBlock | Off | Skip matching segments from the configured service |
| Album actions | Off | Confirms rating changes for loaded tracks in compatible lists |
| Synced lyrics | On | LRCLib timed lyrics, highlighting and click-to-seek |
| Custom theme | Native/no-op | [Visual editor, JSON exchange, cleanup and CSS](themes.md) |
| Settings button | On | Open Settings from the player |

Use the arrow keys, Home or End in the quality and caption menus. Enter and
Space select the focused item. Escape returns focus to the original button.
Changing captions keeps paused playback paused.

Album actions count eligible tracks currently loaded on the page. The
confirmation covers those rows only. The summary counts rating changes
visible in the list after one second. It cannot confirm server-side saves.

Silence skipping and SponsorBlock can remove natural gaps, intros or outros.

### Equalizer

Enable **Sound → Equalizer** and reload the player once. Adjust the five
bands or the preamp from −12 to +12 dB in 0.5 dB steps. Lower the preamp
if a boost causes distortion. **Original sound** bypasses the EQ and
**Return to equalizer** restores the processed sound. **Flatten** resets
the graphic bands, bass boost and preamp. Existing custom JSON filters
remain in the chain except during bypass.

Save up to 16 named local profiles containing the bands, preamp and bass
boost. Choose a profile and press **Apply** or **Remove**. Once the extension
is running, EQ changes take effect when saved.

### Synced lyrics

Set the text size to 12–36 px under **Playback → Synced lyrics**. By default
Mirlo looks up lyrics automatically and can prefetch the next song. Choose
**Look up lyrics only when the Mirlo panel is open** to disable prefetching
and restrict queries to the open panel.

Open the Mirlo lyrics panel from the player or tray.

- Choose **Search**, correct the title and optionally the artist, then
  press **Enter** or **Search LRCLib**. Compare album, duration, timing
  and record ID. Selecting a result remembers it for this track. Mirlo
  falls back to the usual search if the version becomes unavailable.
  **Automatic** clears the choice for this song and reloads lyrics.
- **Import** opens a UTF-8 `.lrc` or `.txt` file up to 256 KiB for the
  current track. Timed LRC lines support highlighting and seeking. TXT
  displays as plain text. File contents appear in the player page and
  Mirlo does not send them to LRCLib or save a copy. Imports also work
  in discreet sessions. Changing tracks, entering idle, switching privacy
  modes or closing an on-demand panel releases the import.
- **Full screen** enlarges and centers the lyrics. If the WebView cannot
  enter fullscreen, the panel fills the window. Use **Exit** or **Esc**
  to return to the panel.

The player profile stores up to 256 manual choices as pairs of YouTube
Music and LRCLib IDs in the site's local storage, shared with the page.
Clearing site data removes them. If storage is unavailable, a selection
only applies temporarily. Discreet sessions skip this storage and LRCLib.

In the panel, **−0.25** shows lyrics earlier and **+0.25** shows them later.
The correction also applies when you click a line to seek. Mirlo remembers
up to 1,000 song adjustments locally, within ±30 seconds per track. **Reset**
removes the current song's correction.

## Language

In **General → Mirlo language**, choose the system default, Spanish or English
and restart Mirlo. The system default uses Spanish for Spanish variants and
English otherwise. YouTube Music's own language and regional formatting stay
unchanged. Windows uses the OS user's UI language. Linux uses the
inherited `LC_ALL`, `LANGUAGE`, `LC_MESSAGES`, then `LANG` preference.

## Find and save preferences

- Categories: General, Playback, Sound, Appearance and Integrations.
- Search by extension name, identifier, description or option label. Spanish
  search does not require typing accents.
- Filter to enabled items when you only want to see what is active.
- Changes save individually. The footer confirms success or explains a
  failure; on failure, the control returns to its previous saved value.
- The footer indicates whether to reload the player or restart Mirlo.
  Most extension changes need **Reload player**. The restart reminder
  takes priority when both actions are pending.
- The appearance palette and custom CSS still use the original stored values;
  translating their labels does not rename configuration keys.

## Sleep timer

In **Playback → Sleep timer**, choose a duration or the current track.

- **15, 30 or 60 minutes**, or **Custom duration** for 1–1,440 whole minutes.
  **Add 10 min** extends an active deadline up to the same limit.
  Time while the computer is suspended counts. If the deadline passes while
  asleep, Mirlo pauses on resume when the native worker runs again. Manual
  clock changes also affect this deadline.
- **At the end of this track** pauses after the current loaded track finishes.
  You cannot arm this mode while an identified advertisement is playing or
  before a track is loaded. Changing to another track cancels this mode.

Optionally select the fade before starting. With Web Audio available, Mirlo
gradually lowers the sound over the last 30 seconds. The saved volume stays
unchanged. Canceling or extending a timer restores normal gain.

Press **Start timer** to arm or replace it. The countdown or current mode is
visible in Settings and the tray. **Cancel timer** stops it without pausing the song.
The timer runs in the native shell, so closing Settings or hiding the player
does not cancel it. It is not written to config and resets when Mirlo exits.
It pauses playback and leaves the app and the computer running.

After a timer pause, the renderer blocks late automatic playback for four
seconds. Real pointer/keyboard input or a shell media control releases that
short guard, so you can resume manually.
