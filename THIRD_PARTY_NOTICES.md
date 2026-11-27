# Third-party notices / 第三方组件与致谢

InspireMTKTools v1.0.0 is licensed under **GPL-3.0-or-later**. The following
components, data, and prior work are acknowledged.

## Runtime / build

| Component | License | Use |
|---|---|---|
| [Electron](https://www.electronjs.org/) | MIT | Desktop runtime |
| [Chromium](https://www.chromium.org/) | BSD-3-Clause and others | Renderer engine bundled by Electron |
| [Node.js](https://nodejs.org/) | MIT | Main-process runtime bundled by Electron |
| [electron-builder](https://www.electron.build/) | MIT | Optional Windows packaging (dev dependency) |

## Fonts and icons

| Asset | License | Source |
|---|---|---|
| Material Icons (`material-icons-latin-400-normal.woff2`) | Apache-2.0 | [Google Material Design Icons](https://github.com/google/material-design-icons) via `@fontsource/material-icons` |
| Roboto 400 / 500 (`roboto-latin-400-normal.woff2`, `roboto-latin-500-normal.woff2`) | Apache-2.0 | [Google Fonts / Roboto](https://github.com/googlefonts/roboto) via `@fontsource/roboto` |

The font files are bundled locally in `src/assets/fonts/`. Their license texts
are included next to them as `LICENSE-material-icons.txt` and
`LICENSE-roboto.txt`.

## lkpatcher

- Project: <https://github.com/R0rt1z2/lkpatcher>
- Author: Roger Ortiz (R0rt1z2)
- License: **GPL-3.0-or-later**

The LK patch categories and the OPPO/Realme `fastboot` patch signatures
(`2de9f04fadf5ac5d`, `f0b5adf5925d` → `00207047`) are integrated from
lkpatcher's public patch data. The categories `orange_state`, `red_state`, and
`dm_verity` use the same public signature facts. This project's JavaScript
implementation, decoder, UI, and verification logic are independent.

Because lkpatcher is GPL-3.0-or-later and this project is GPL-3.0-or-later,
the combined work is license-compatible. Corresponding source for this project
is the repository itself.

## Community signature facts

The ARM32 Thumb-2 warning-patch signatures are public community facts also
documented by Hovatek, modlk, and mtk-lk-warning-patch. Only byte patterns and
behavioral facts are used; no source code from those projects is copied.

## Prior art / format research

The MTK LOGO container format (512-byte header, zlib block table, RGB565 /
BGRA8888 pixels) and the LK image layout were documented by the previous
Python version of this project from static reverse engineering of the 2011
LogoBuilder utility. That code has been removed in v1.0.0; this repository is a
new Electron/JavaScript implementation. No proprietary firmware, vendor
binaries, or original LogoBuilder files are distributed here.

## Trademarks

MediaTek, MTK, OPPO, Realme, Android, and other names are trademarks of their
respective owners. This project is not affiliated with or endorsed by them.
