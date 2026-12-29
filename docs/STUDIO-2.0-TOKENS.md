# Studio 2.0 colour tokens

Read out of `src/index.css` in the Figma Make file "GloryCast Studio 2.0".
Transcribed from the editor, not exported, so check any value that looks
wrong before trusting it.

Two themes: **Pearl Light** (default) and **Slate Dark**.

| token | Pearl Light | Slate Dark |
|---|---|---|
| `--color-base`          | `#f1f2f9` | `#25283b` |
| `--color-side`          | `#f8f8fd` | `#2b2e43` |
| `--color-panel`         | `#ffffff` | `#33374e` |
| `--color-raised`        | `#ecedf7` | `#3c415b` |
| `--color-line`          | `#d8daea` | `#505570` |
| `--color-ink`           | `#22243c` | `#fcfbff` |
| `--color-muted`         | `#575b74` | `#c4c8dc` |
| `--color-accent`        | `#752dcc` | `#ae78f2` |
| `--color-highlight`     | `#652bb9` | `#e1c5ff` |
| `--color-signal`        | `#08724c` | `#83eaba` |
| `--color-air`           | `#a52142` | `#ffbabc` |
| `--color-tint`          | `#f2ebfd` | `#41345a` |
| `--color-tint-line`     | `#d8c4f0` | `#6c5692` |
| `--color-program-tint`  | `#fff0f3` | `#503649` |
| `--color-program-line`  | `#e6b5c2` | `#945b72` |
| `--color-preview-tint`  | `#eaf8f2` | `#2b4949` |
| `--color-preview-line`  | `#add6c4` | `#52796e` |
| `--color-meter-idle`    | `#dee1ef` | `#515770` |
| `--studio-glow`         | `#e4d9fa` | `#3e355a` |
| `--studio-wash`         | `#f7f8fc` | `#2d324b` |
| `--color-console`       | `#1b1930` | (shared) |
| `--color-console-ink`   | `#f8f5ff` | (shared) |
| `--color-console-muted` | `#ccc6e1` | (shared) |

Shadow: light `0 1px 2px #25224a10, 0 5px 16px #25224a07`;
dark `0 1px 2px #15142335, 0 5px 16px #15142326`.

Type: `DM Sans` for UI, `IBM Plex Mono` for numbers. Body 14px.

Scrollbar is coloured explicitly per theme (`#a5a8bf` light, `#777e9a` dark)
against `--color-base`, which is how it stops being the near-invisible
thumb we fixed by hand earlier.

Note `html[data-theme='dark']` — the switch is a data attribute on `html`,
where our app uses `theme-dim` / `theme-light` classes.
