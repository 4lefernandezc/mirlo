# Custom themes

Open **Settings → Appearance → Custom theme**. The sample updates as you
edit. **Reload player** applies the saved settings to YouTube Music.
The default configuration leaves the page unchanged.

## Palettes

| Palette | Look |
| --- | --- |
| `native` | YouTube Music's own colors (default, no overrides) |
| `light` | light surfaces and dark text |
| `dark` | neutral charcoal surfaces |
| `midnight` | dark blue-black surfaces |
| `amoled` | pure black, for OLED screens |
| `warm` | brown-black surfaces |
| `forest` | green-black surfaces |

These palettes override the player's CSS variables. Some widgets use fixed
colors and may retain dark styling, particularly in the light palette.
A preset also removes the per-track hero image/gradient at the top of the
page (the one whose colors follow the current song) and its visible seam
against the page background; `native` leaves that behavior untouched.

## Visual editor

- Enable **Custom accent** and choose a color for supported progress
  controls and the active lyric. Check contrast against your chosen palette.
- Set corner radius from 0 to 32 px for thumbnails and the lyrics panel.
  Use −1 for the original corners.
- Set bar transparency from 0 to 80%. Blur (0–24 px) is most visible
  through translucent bars and can increase graphics work. Both default to zero.
- Text size (80–130%) scales the player's root-relative text and layout.
  Density adjusts list spacing independently. Fixed-size items may be unaffected.
- For a dynamic theme, choose **Native**, then **Album colors** and enable
  the album color extension. Adjust the mix there. The preview uses sample
  artwork colors and excludes custom CSS.
- **Video preferences** opens the existing video toggle controls. Prefer
  audio when available or hide the player visually. Hiding the video does
  not guarantee an audio-only stream.

## Sharing a visual theme

Expand **Theme exchange**, choose **Export JSON** and copy the selected
text. Paste it into the same field on another installation and choose
**Import JSON**. Mirlo validates the complete set of visual fields and
saves them together. The exchange leaves your custom CSS, interface cleanup,
album colors and video settings alone.

## Interface cleanup

Choose individual switches to hide home recommendation carousels, promotional
banners, Explore, Samples, Cast, player ratings, the Related tab or the side
navigation. All start off. These switches only affect visibility and do not
block ads or change account preferences. YouTube Music can change the markup
that the switches depend on. To undo one, clear it and reload the player.
Resetting the entire extension also removes your saved custom CSS.

## Your own CSS

The *Custom CSS* box takes any CSS and applies it **after** the palette, so
your rules win on equal specificity. The reliable way to theme is to override
the same variables the palettes use:

```css
:root {
  --yt-spec-base-background: #101014 !important;
  --yt-spec-raised-background: #191922 !important;
  --yt-spec-menu-background: #191922 !important;
  --yt-spec-text-primary: #f2f2f7 !important;
}
```

Useful variables (all defined by YouTube Music):

`--yt-spec-base-background`, `--yt-spec-raised-background`,
`--yt-spec-menu-background`, `--yt-spec-general-background-a/b/c`,
`--yt-spec-black-1..4`, `--yt-spec-text-primary`, `--yt-spec-text-secondary`,
`--ytmusic-color-black1..4`, `--ytmusic-background`.

Rules that target page elements are less stable: YouTube changes its class
names, so those themes can break after an update.

## Sharing and limits

- Share custom CSS separately by copying the text in *Custom CSS*.
- `@import` and remote `url(...)` are filtered before applying CSS. This is
  best effort, not a security sanitizer or a guarantee against remote loads:
  read themes you copy from strangers.
- The *album color* plugin (per-track gradient) is suppressed while a
  non-native palette is active: its inline colors are removed and it stops
  reapplying. Switch back to `native` to let it run again.
- A palette is one setting for the whole player; per-page themes are not
  supported.
