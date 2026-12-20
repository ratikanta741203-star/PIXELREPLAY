# PixelReplay

PixelReplay is a browser-based 16 × 16 pixel art studio that turns drawing actions into a stroke-by-stroke time-lapse replay.

Built with plain HTML, CSS, and JavaScript, it has no runtime dependencies and runs entirely in the browser.

## Features

- 16 × 16 drawing canvas with pencil, eraser, bucket fill, eyedropper, and shape tools
- Straight lines, rectangles, circles, pattern brushes, checkerboard, and Bayer dithering
- Horizontal, vertical, and four-way symmetry modes
- Canvas zoom, pan, grid controls, and 3D tilt
- Undo and redo with up to 100 history entries
- Multiple layers with visibility, locking, opacity, reordering, merging, and deletion
- Independent animation frames with frame duration, duplication, and sprite-sheet export
- Stroke-by-stroke time-lapse playback, scrubbing, speed controls, and replay reset
- Template gallery with favourites and project duplication
- PNG, animated GIF, sprite-sheet, and JSON export
- PNG/JPG image conversion to a 16 × 16 pixel layer
- Local project management using IndexedDB with LocalStorage migration and fallback
- Autosave, dark/light themes, command palette, search, live analytics, and hackathon demo mode

## Quick start

No build step or package installation is required.

### Open directly

Open `index.html` in a modern browser.

### Run locally

From the project directory, start any static file server. For example:

```powershell
py -m http.server 8000
```

Then open `http://localhost:8000`.

> A local server is recommended for the most consistent browser behaviour, especially for file downloads and browser storage.

## Basic usage

1. Choose a drawing tool from the left toolbar.
2. Select a colour from the palette.
3. Paint on the 16 × 16 grid. Drag or right-click to erase, depending on the selected tool.
4. Use the right sidebar to manage layers, animation frames, and project statistics.
5. Use **Save** or enable autosave to keep the project in browser storage.
6. Use **Export** to download a PNG, animated GIF, sprite sheet, or project JSON.
7. Use the time-lapse dock to replay the strokes recorded during drawing.

## Keyboard shortcuts

| Action | Shortcut |
|---|---|
| Pencil / Eraser | `P` / `E` |
| Bucket fill / Eyedropper | `B` / `I` |
| Line / Rectangle / Circle | `L` / `R` / `C` |
| Pattern / Checker / Dither | `T` / `K` / `D` |
| Pan / Cycle symmetry | `H` / `M` |
| Zoom in / Zoom out / Fit | `+` / `-` / `0` |
| Toggle pixel grid | `G` |
| Select white / green / black | `1` / `2` / `3` |
| Play or pause replay | `Space` |
| Undo | `Ctrl + Z` |
| Redo | `Ctrl + Y` or `Ctrl + Shift + Z` |
| Save | `Ctrl + S` |
| Command palette | `Ctrl + K` |

## Export formats

- **PNG:** Export the active artwork with configurable scale and background transparency
- **Animated GIF:** Export animation frames as a looping GIF
- **Sprite sheet:** Export animation frames horizontally in a single PNG
- **JSON:** Save the complete project data for import later

Project JSON includes canvas data, layers, animation frames, frame timing, history, and stroke replay events where applicable.

## Data and privacy

PixelReplay does not require an account or backend.

- Projects and preferences are stored locally in the browser.
- IndexedDB is used for scalable project storage.
- LocalStorage stores session data and supports migration/fallback.
- The app is not responsible for preserving browser data after private browsing or browser storage is cleared.
- No drawing or personal project data is uploaded by the app.

## Project structure

```text
PIXELREPLAY/
├── index.html    # Application markup and dialogs
├── style.css     # Responsive layout, themes, and component styles
├── script.js     # Canvas, tools, layers, replay, storage, and exports
├── LICENSE       # MIT license
└── README.md
```

## Browser support

Use a current browser with support for:

- Modern JavaScript features
- HTML `<dialog>` elements
- Canvas API
- IndexedDB
- Blob and URL APIs

## License

MIT License. See [LICENSE](LICENSE).

Copyright (c) 2026 Ratikanta Sahoo.
