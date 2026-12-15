# gpt-switch artwork

Both READMEs display [the transparent icon](../assets/logo.png) at 84 px. The standalone CLI embeds a 144 px indexed PNG and a 12 × 12 pixel TrueColor version in [logo-data.ts](../src/cli/logo-data.ts).

The [English](../assets/preview.png) and [Chinese](../assets/preview.zh-CN.png) covers show the same sample session. They use output from `layoutTuiFrame` at 82 columns and 24 rows with the Kitty layout, synthetic identities, saved quota snapshots on both accounts, and a styled terminal window. Refresh both images together when the displayed version or shortcuts change.

## Icon prompt

The built-in image generator used the agy-switch icon as a visual reference.

```text
Use case: logo-brand. Create a single production-ready macOS style square app icon for gpt-switch, a local developer tool for switching Codex CLI accounts. The input agy-switch icon is a STYLE AND FAMILY reference. Create a distinct sibling. Keep the same framing, soft 3D clay material, satisfying molded squircle tile and a single friendly switch character looking to its left. Fill the 1:1 canvas edge to edge with the rounded square tile, outer corners truly transparent. Tile is luminous cornflower to deep ultramarine blue, upper left light, lower right dark. Front-on centered composition. Replace the padlock entirely with one chunky porcelain-white rounded TERMINAL window, slightly taller than wide pill, width 72% of tile, height 61%, corner radius 17% of tile. The white upper portion contains one BOLD midnight navy terminal prompt glyph >_ inset into the white clay, horizontally centered, generous breathing space, no window controls. The lower portion of that same white object is a deeply recessed horizontal pill switch track with one small cobalt status light at left and one large perfectly round mint-turquoise green slider knob at right. The slider knob has two expressive white googly eyes with navy pupils glancing to the left and a tiny curved navy smile. Make the eyes and button readable when tiny. One clean iconic silhouette, beautifully soft occlusion, subtle shadow beneath floating device, tactile 3D, very crisp and polished. No lettering except the exact bold >_ terminal symbol, no words, no lock or shackle, no arrows except the one prompt, no decorations, no extra details, no outlines, no watermark, no border, no external shadow, no white margins. Output ONE square PNG icon with alpha outside the blue squircle.
```
