# LiveCanvas

Minimalist, local real-time AI drawing studio for [InvokeAI](https://github.com/invoke-ai/InvokeAI) (FLUX.2 Klein).  
Paint on the left canvas and watch the AI output update automatically on the right after every stroke — zero clicks, 100% local.

![LiveCanvas Preview](assets/preview.png)

## Features
- **True Live Mode:** Auto-generates after every stroke with latest-stroke-wins queueing and automatic cleanup of temporary frames.
- **Full-Screen Split Workspace:** Draggable center divider (double-click to reset 50/50).
- **Smooth Painting Tools:** Bezier brush (`B`), eraser (`E`), flood fill (`G`), streak-free brush opacity (`5%–100%`), brush size (`[` / `]`), undo/redo (`Ctrl+Z` / `Ctrl+Y`), image upload, and PNG export.
- **Minimal Controls:** Prompt, AI Strength slider, Live toggle, and Seed roller.

## Requirements
- [InvokeAI](https://github.com/invoke-ai/InvokeAI) `v6.11+` (or `v7.0+`) with a **FLUX.2 Klein** model installed (4B or 9B, plus FLUX.2 VAE and Qwen3 encoder).
- Python `3.10+` (or reuse InvokeAI's `.venv` automatically on Windows).

## Quick Start

### Windows (1-click)
Double-click `start.bat`.  
It automatically discovers your InvokeAI installation, starts InvokeAI in the background if needed, launches LiveCanvas, and opens `http://127.0.0.1:7860`.

### Manual / Cross-platform
```bash
pip install -r requirements.txt
python server.py
```
Then open `http://127.0.0.1:7860` (make sure InvokeAI is running on `http://127.0.0.1:9090`).

## Configuration (Optional)
Copy `.env.example` to `.env` or set environment variables:
- `INVOKEAI_URL` — InvokeAI server URL (default `http://127.0.0.1:9090`)
- `INVOKEAI_ROOT` — Custom path to InvokeAI install folder (used by `start.bat` if not in standard locations)
- `LIVECANVAS_HOST` — Bind host (default `127.0.0.1`)
- `LIVECANVAS_PORT` — Bind port (default `7860`)

## License
[MIT](LICENSE)
