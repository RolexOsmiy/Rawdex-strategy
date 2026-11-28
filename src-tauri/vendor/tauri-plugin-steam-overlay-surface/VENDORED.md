# Steam Overlay Surface

Vendored from [PSG-Team/tauri-steam-overlay-surface 0.1.3](https://github.com/PSG-Team/tauri-steam-overlay-surface/tree/52071556b15639d3719456691e9e16585307bc01) under the MIT license in this directory.

The Windows surface prefers an adapter with compositor alpha support. If the driver only provides opaque presentation, the DX12 fallback clips the window to one pixel during Steam's initial hook while retaining a full-size backbuffer. Focus changes keep the surface available through this initial hook. The game snapshot becomes the backdrop when Steam opens the full window. The status API exposes surface initialization failures.
