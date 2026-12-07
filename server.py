"""LiveCanvas — Real-time local AI drawing studio powered by InvokeAI (FLUX.2 Klein 4B)."""

from __future__ import annotations

import asyncio
import base64
import io
import logging
import os
import time
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

import httpx
import uvicorn
from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from PIL import Image
from pydantic import BaseModel, Field

INVOKE_URL = os.environ.get("INVOKEAI_URL", "http://127.0.0.1:9090").rstrip("/")
HOST = os.environ.get("LIVECANVAS_HOST", "127.0.0.1")
PORT = int(os.environ.get("LIVECANVAS_PORT", "7860"))
STATIC_DIR = Path(__file__).parent / "static"
LOG_FILE = Path(__file__).parent / "livecanvas.log"

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(message)s",
    handlers=[logging.FileHandler(LOG_FILE, encoding="utf-8"), logging.StreamHandler()],
)
logger = logging.getLogger("livecanvas")

_http: httpx.AsyncClient | None = None
_model_cache: dict[str, Any] | None = None
_latest_seq = 0
_gen_lock = asyncio.Lock()


@asynccontextmanager
async def _lifespan(_app: FastAPI):
    global _http
    _http = httpx.AsyncClient(base_url=INVOKE_URL, timeout=httpx.Timeout(120.0, connect=5.0))
    try:
        yield
    finally:
        if _http is not None:
            await _http.aclose()
            _http = None


app = FastAPI(title="LiveCanvas", version="1.1.0", lifespan=_lifespan)


@app.middleware("http")
async def _no_cache_static(request: Request, call_next):
    response = await call_next(request)
    if request.url.path == "/" or request.url.path.startswith("/static/"):
        response.headers["Cache-Control"] = "no-store"
    return response


app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")


class GenerateRequest(BaseModel):
    image: str = Field(..., description="Base64-encoded PNG data URL or raw base64")
    prompt: str = Field(default="beautiful digital painting, vibrant colors, highly detailed")
    strength: float = Field(default=0.78, ge=0.05, le=1.0)
    seed: int = Field(default=42, ge=0, le=2_147_483_647)
    width: int = Field(default=768, ge=256, le=1024)
    height: int = Field(default=768, ge=256, le=1024)
    request_id: int = Field(default=0)


def _client() -> httpx.AsyncClient:
    assert _http is not None, "HTTP client not initialized"
    return _http


def _model_ref(m: dict[str, Any]) -> dict[str, Any]:
    return {
        "key": m["key"],
        "hash": m["hash"],
        "name": m["name"],
        "base": m["base"],
        "type": m["type"],
    }


async def _discover_models(force: bool = False) -> dict[str, Any]:
    global _model_cache
    if _model_cache is not None and not force:
        return _model_cache

    r = await _client().get("/api/v2/models/")
    r.raise_for_status()
    models = r.json().get("models", [])

    main_m = next((m for m in models if m.get("type") == "main" and m.get("base") == "flux2"), None)
    vae_m = next((m for m in models if m.get("type") == "vae" and m.get("base") == "flux2"), None)
    qwen_m = next((m for m in models if m.get("type") == "qwen3_encoder"), None)

    if not (main_m and vae_m and qwen_m):
        raise RuntimeError(
            "FLUX.2 Klein 4B models not found in InvokeAI (need main flux2, vae flux2, and qwen3_encoder)."
        )

    _model_cache = {
        "main": _model_ref(main_m),
        "vae": _model_ref(vae_m),
        "qwen": _model_ref(qwen_m),
        "model_name": main_m["name"],
    }
    return _model_cache


def _decode_canvas_png(data: str, width: int, height: int) -> bytes:
    if "," in data:
        data = data.split(",", 1)[1]
    raw = base64.b64decode(data)
    with Image.open(io.BytesIO(raw)) as img:
        rgb = img.convert("RGB")
        if rgb.size != (width, height):
            rgb = rgb.resize((width, height), Image.Resampling.LANCZOS)
        out = io.BytesIO()
        rgb.save(out, format="PNG")
        return out.getvalue()


async def _safe_delete_image(image_name: str) -> None:
    try:
        await _client().delete(f"/api/v1/images/i/{image_name}")
    except Exception:
        pass


def _build_graph(
    models: dict[str, Any],
    image_name: str | None,
    prompt: str,
    strength: float,
    seed: int,
    width: int,
    height: int,
) -> dict[str, Any]:
    use_img2img = image_name is not None and strength < 0.995
    # Perceptual curve for FLUX.2 Klein's time-shifted flow schedule:
    # maps user-friendly 0.25..0.99 slider into the sweet-spot denoising_start range (0.35..0.02)
    if use_img2img:
        t = max(0.0, min(1.0, (strength - 0.25) / 0.74))
        denoising_start = round(0.35 * ((1.0 - t) ** 1.7), 3)
    else:
        denoising_start = 0.0

    nodes: dict[str, Any] = {
        "loader": {
            "id": "loader",
            "type": "flux2_klein_model_loader",
            "model": models["main"],
            "vae_model": models["vae"],
            "qwen3_encoder_model": models["qwen"],
            "use_cache": True,
        },
        "text": {
            "id": "text",
            "type": "flux2_klein_text_encoder",
            "prompt": prompt.strip() or "digital artwork, vibrant colors, high quality",
            "use_cache": True,
        },
        "denoise": {
            "id": "denoise",
            "type": "flux2_denoise",
            "denoising_start": denoising_start,
            "denoising_end": 1.0,
            "add_noise": True,
            "guidance": 4.0,
            "cfg_scale": 1.0,
            "width": width,
            "height": height,
            "num_steps": 4,
            "scheduler": "euler",
            "seed": seed,
            "use_cache": False,
        },
        "decode": {
            "id": "decode",
            "type": "flux2_vae_decode",
            "is_intermediate": True,
            "use_cache": False,
        },
    }

    edges: list[dict[str, Any]] = [
        {"source": {"node_id": "loader", "field": "transformer"}, "destination": {"node_id": "denoise", "field": "transformer"}},
        {"source": {"node_id": "loader", "field": "vae"}, "destination": {"node_id": "denoise", "field": "vae"}},
        {"source": {"node_id": "loader", "field": "vae"}, "destination": {"node_id": "decode", "field": "vae"}},
        {"source": {"node_id": "loader", "field": "qwen3_encoder"}, "destination": {"node_id": "text", "field": "qwen3_encoder"}},
        {"source": {"node_id": "text", "field": "conditioning"}, "destination": {"node_id": "denoise", "field": "positive_text_conditioning"}},
        {"source": {"node_id": "denoise", "field": "latents"}, "destination": {"node_id": "decode", "field": "latents"}},
    ]

    if use_img2img:
        nodes["encode"] = {
            "id": "encode",
            "type": "flux2_vae_encode",
            "image": {"image_name": image_name},
            "use_cache": False,
        }
        edges.append({"source": {"node_id": "loader", "field": "vae"}, "destination": {"node_id": "encode", "field": "vae"}})
        edges.append({"source": {"node_id": "encode", "field": "latents"}, "destination": {"node_id": "denoise", "field": "latents"}})

    return {"id": "livecanvas_graph", "nodes": nodes, "edges": edges}


@app.get("/")
async def index() -> FileResponse:
    return FileResponse(STATIC_DIR / "index.html")


@app.get("/api/status")
async def status() -> JSONResponse:
    try:
        ver_r = await _client().get("/api/v1/app/version")
        ver_r.raise_for_status()
        models = await _discover_models()
        return JSONResponse(
            {
                "connected": True,
                "invoke_version": ver_r.json().get("version"),
                "model": models["model_name"],
            }
        )
    except Exception as exc:
        return JSONResponse({"connected": False, "error": str(exc)}, status_code=200)


@app.post("/api/generate")
async def generate(req: GenerateRequest) -> JSONResponse:
    global _latest_seq
    _latest_seq += 1
    my_seq = _latest_seq

    # Ensure dimensions are multiples of 16
    width = max(256, min(1024, (req.width // 16) * 16))
    height = max(256, min(1024, (req.height // 16) * 16))

    async with _gen_lock:
        # Latest-stroke-wins: skip if a newer stroke arrived while waiting for the lock
        if my_seq < _latest_seq:
            return JSONResponse({"skipped": True, "request_id": req.request_id})

        t0 = time.perf_counter()
        uploaded_name: str | None = None
        output_name: str | None = None

        try:
            models = await _discover_models()

            if req.strength < 0.995:
                png_bytes = _decode_canvas_png(req.image, width, height)
                up = await _client().post(
                    "/api/v1/images/upload",
                    params={"image_category": "other", "is_intermediate": "true"},
                    files={"file": ("canvas.png", png_bytes, "image/png")},
                )
                up.raise_for_status()
                uploaded_name = up.json()["image_name"]

            graph = _build_graph(
                models=models,
                image_name=uploaded_name,
                prompt=req.prompt,
                strength=req.strength,
                seed=req.seed,
                width=width,
                height=height,
            )

            enq = await _client().post(
                "/api/v1/queue/default/enqueue_batch",
                json={"batch": {"graph": graph, "runs": 1}, "prepend": True},
            )
            enq.raise_for_status()
            item_id = enq.json()["item_ids"][0]

            while True:
                st_r = await _client().get(f"/api/v1/queue/default/i/{item_id}")
                st_r.raise_for_status()
                st = st_r.json()
                state = st["status"]
                if state == "completed":
                    sess = st["session"]
                    decode_node = sess["source_prepared_mapping"]["decode"][0]
                    output_name = sess["results"][decode_node]["image"]["image_name"]
                    break
                if state in ("failed", "canceled"):
                    raise RuntimeError(st.get("error_message") or f"InvokeAI job {state}")
                await asyncio.sleep(0.15)

            img_r = await _client().get(f"/api/v1/images/i/{output_name}/full")
            img_r.raise_for_status()
            b64 = base64.b64encode(img_r.content).decode("ascii")
            elapsed_ms = int((time.perf_counter() - t0) * 1000)

            return JSONResponse(
                {
                    "skipped": False,
                    "request_id": req.request_id,
                    "image": f"data:image/png;base64,{b64}",
                    "elapsed_ms": elapsed_ms,
                    "seed": req.seed,
                }
            )
        except httpx.ConnectError:
            global _model_cache
            _model_cache = None
            logger.warning("InvokeAI connection error on %s", INVOKE_URL)
            raise HTTPException(status_code=503, detail="InvokeAI engine is not running on port 9090.")
        except Exception as exc:
            logger.exception("Generation error")
            raise HTTPException(status_code=500, detail=str(exc))
        finally:
            if uploaded_name:
                asyncio.create_task(_safe_delete_image(uploaded_name))
            if output_name:
                asyncio.create_task(_safe_delete_image(output_name))


if __name__ == "__main__":
    uvicorn.run(app, host=HOST, port=PORT, log_level="warning")
