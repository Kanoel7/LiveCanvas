(() => {
  const CANVAS_SIZE = 768;
  const SWATCHES = [
    "#111827", "#ffffff", "#ef4444", "#f97316", "#facc15",
    "#22c55e", "#0ea5e9", "#3b82f6", "#8b5cf6", "#ec4899"
  ];

  const workspace = document.getElementById("workspace");
  const leftPanel = document.getElementById("leftPanel");
  const rightPanel = document.getElementById("rightPanel");
  const splitter = document.getElementById("splitter");

  const canvas = document.getElementById("drawCanvas");
  const ctx = canvas.getContext("2d", { willReadFrequently: true });

  // Offscreen buffers for streak-free brush opacity compositing
  const baseCanvas = document.createElement("canvas");
  baseCanvas.width = CANVAS_SIZE;
  baseCanvas.height = CANVAS_SIZE;
  const baseCtx = baseCanvas.getContext("2d");

  const strokeCanvas = document.createElement("canvas");
  strokeCanvas.width = CANVAS_SIZE;
  strokeCanvas.height = CANVAS_SIZE;
  const strokeCtx = strokeCanvas.getContext("2d");

  const brushCursor = document.getElementById("brushCursor");
  const outputImage = document.getElementById("outputImage");
  const emptyState = document.getElementById("emptyState");
  const genIndicator = document.getElementById("genIndicator");
  const speedBadge = document.getElementById("speedBadge");
  const statusBadge = document.getElementById("statusBadge");
  const statusText = document.getElementById("statusText");
  const liveToggle = document.getElementById("liveToggle");
  const downloadBtn = document.getElementById("downloadBtn");
  const undoBtn = document.getElementById("undoBtn");
  const redoBtn = document.getElementById("redoBtn");
  const clearBtn = document.getElementById("clearBtn");
  const uploadInput = document.getElementById("uploadInput");
  const brushSizeInput = document.getElementById("brushSize");
  const sizePreview = document.getElementById("sizePreview");
  const brushOpacityInput = document.getElementById("brushOpacity");
  const opacityPreview = document.getElementById("opacityPreview");
  const opacityValue = document.getElementById("opacityValue");
  const colorPicker = document.getElementById("colorPicker");
  const paletteEl = document.getElementById("palette");
  const promptInput = document.getElementById("promptInput");
  const strengthSlider = document.getElementById("strengthSlider");
  const strengthValue = document.getElementById("strengthValue");
  const seedBtn = document.getElementById("seedBtn");
  const toastEl = document.getElementById("toast");

  const state = {
    tool: "brush",
    color: "#3b82f6",
    size: 28,
    opacity: 1.0,
    live: true,
    connected: false,
    seed: Math.floor(Math.random() * 1_000_000),
    drawing: false,
    lastPt: null,
    midPt: null,
    history: [],
    historyIndex: -1,
    hasDrawn: false,
    inFlight: false,
    pendingRender: false,
    requestId: 0,
    debounceTimer: null,
  };

  // --- Draggable Split Panels (Krea-style) ---
  function applySplit(leftPct) {
    const clamped = Math.max(20, Math.min(80, leftPct));
    const rightPct = 100 - clamped;
    leftPanel.style.flex = `0 0 calc(${clamped}% - 7px)`;
    rightPanel.style.flex = `1 1 calc(${rightPct}% - 7px)`;
    try {
      localStorage.setItem("livecanvas_split", String(clamped));
    } catch {}
  }

  function initSplitter() {
    let saved = 50;
    try {
      const v = parseFloat(localStorage.getItem("livecanvas_split") || "50");
      if (Number.isFinite(v)) saved = v;
    } catch {}
    applySplit(saved);

    let dragging = false;

    splitter.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      dragging = true;
      splitter.setPointerCapture(e.pointerId);
      splitter.classList.add("dragging");
      document.body.classList.add("resizing");
    });

    splitter.addEventListener("pointermove", (e) => {
      if (!dragging) return;
      const rect = workspace.getBoundingClientRect();
      if (rect.width <= 0) return;
      const pct = ((e.clientX - rect.left) / rect.width) * 100;
      applySplit(pct);
    });

    function endDrag() {
      if (!dragging) return;
      dragging = false;
      splitter.classList.remove("dragging");
      document.body.classList.remove("resizing");
    }

    splitter.addEventListener("pointerup", endDrag);
    splitter.addEventListener("pointercancel", endDrag);
    splitter.addEventListener("dblclick", () => applySplit(50));
  }

  // --- Canvas & Palette Init ---
  function initCanvas() {
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, CANVAS_SIZE, CANVAS_SIZE);
    strokeCtx.lineCap = "round";
    strokeCtx.lineJoin = "round";
    pushHistory();
  }

  function initPalette() {
    SWATCHES.forEach((hex) => {
      const btn = document.createElement("button");
      btn.className = "swatch" + (hex === state.color ? " active" : "");
      btn.style.background = hex;
      if (hex === "#ffffff") btn.style.boxShadow = "inset 0 0 0 1px rgba(0,0,0,0.25)";
      btn.title = hex;
      btn.addEventListener("click", () => setColor(hex));
      paletteEl.insertBefore(btn, colorPicker);
    });
  }

  function setColor(hex) {
    state.color = hex;
    colorPicker.value = hex;
    opacityPreview.style.background = hex;
    if (state.tool === "eraser") setTool("brush");
    paletteEl.querySelectorAll(".swatch").forEach((s) => {
      s.classList.toggle("active", s.title.toLowerCase() === hex.toLowerCase());
    });
  }

  function setTool(tool) {
    state.tool = tool;
    document.querySelectorAll(".tool-btn").forEach((b) => {
      b.classList.toggle("active", b.dataset.tool === tool);
    });
    canvas.style.cursor = tool === "fill" ? "crosshair" : "none";
  }

  function updateSizePreview() {
    const px = Math.max(6, Math.min(20, Math.round(state.size * 0.24)));
    sizePreview.style.width = `${px}px`;
    sizePreview.style.height = `${px}px`;
  }

  function updateOpacityPreview() {
    opacityPreview.style.background = state.tool === "eraser" ? "#ffffff" : state.color;
    opacityPreview.style.opacity = String(state.opacity);
    opacityValue.textContent = `${Math.round(state.opacity * 100)}%`;
  }

  // --- Undo / Redo ---
  function pushHistory() {
    state.history = state.history.slice(0, state.historyIndex + 1);
    state.history.push(ctx.getImageData(0, 0, CANVAS_SIZE, CANVAS_SIZE));
    if (state.history.length > 30) state.history.shift();
    state.historyIndex = state.history.length - 1;
    updateHistoryButtons();
  }

  function updateHistoryButtons() {
    undoBtn.disabled = state.historyIndex <= 0;
    redoBtn.disabled = state.historyIndex >= state.history.length - 1;
  }

  function undo() {
    if (state.historyIndex <= 0) return;
    state.historyIndex--;
    ctx.putImageData(state.history[state.historyIndex], 0, 0);
    updateHistoryButtons();
    scheduleGenerate(120);
  }

  function redo() {
    if (state.historyIndex >= state.history.length - 1) return;
    state.historyIndex++;
    ctx.putImageData(state.history[state.historyIndex], 0, 0);
    updateHistoryButtons();
    scheduleGenerate(120);
  }

  // --- Flood Fill (respects brush opacity via alpha blend) ---
  function hexToRgba(hex) {
    const v = parseInt(hex.slice(1), 16);
    return [(v >> 16) & 255, (v >> 8) & 255, v & 255, 255];
  }

  function floodFill(startX, startY, fillHex, alpha) {
    const img = ctx.getImageData(0, 0, CANVAS_SIZE, CANVAS_SIZE);
    const data = img.data;
    const x0 = Math.floor(startX);
    const y0 = Math.floor(startY);
    if (x0 < 0 || x0 >= CANVAS_SIZE || y0 < 0 || y0 >= CANVAS_SIZE) return;

    const idx0 = (y0 * CANVAS_SIZE + x0) * 4;
    const target = [data[idx0], data[idx0 + 1], data[idx0 + 2]];
    const fill = hexToRgba(fillHex);
    if (alpha >= 0.99 && target[0] === fill[0] && target[1] === fill[1] && target[2] === fill[2]) return;

    const tol = 32;
    const match = (i) =>
      Math.abs(data[i] - target[0]) <= tol &&
      Math.abs(data[i + 1] - target[1]) <= tol &&
      Math.abs(data[i + 2] - target[2]) <= tol;

    const inv = 1 - alpha;
    const visited = new Uint8Array(CANVAS_SIZE * CANVAS_SIZE);
    const stack = [x0, y0];

    while (stack.length > 0) {
      const y = stack.pop();
      const x = stack.pop();
      const p = y * CANVAS_SIZE + x;
      if (visited[p]) continue;
      const i = p * 4;
      if (!match(i)) continue;
      visited[p] = 1;
      data[i] = Math.round(fill[0] * alpha + data[i] * inv);
      data[i + 1] = Math.round(fill[1] * alpha + data[i + 1] * inv);
      data[i + 2] = Math.round(fill[2] * alpha + data[i + 2] * inv);
      data[i + 3] = 255;

      if (x > 0) stack.push(x - 1, y);
      if (x < CANVAS_SIZE - 1) stack.push(x + 1, y);
      if (y > 0) stack.push(x, y - 1);
      if (y < CANVAS_SIZE - 1) stack.push(x, y + 1);
    }
    ctx.putImageData(img, 0, 0);
  }

  // --- Smooth Offscreen Stroke Compositing ---
  function compositeStroke() {
    ctx.clearRect(0, 0, CANVAS_SIZE, CANVAS_SIZE);
    ctx.globalAlpha = 1.0;
    ctx.drawImage(baseCanvas, 0, 0);
    ctx.globalAlpha = state.opacity;
    ctx.drawImage(strokeCanvas, 0, 0);
    ctx.globalAlpha = 1.0;
  }

  function getCanvasPos(e) {
    const rect = canvas.getBoundingClientRect();
    return {
      x: ((e.clientX - rect.left) / rect.width) * CANVAS_SIZE,
      y: ((e.clientY - rect.top) / rect.height) * CANVAS_SIZE,
    };
  }

  function updateCursor(e) {
    if (state.tool === "fill") {
      brushCursor.style.display = "none";
      return;
    }
    const rect = canvas.getBoundingClientRect();
    const scale = rect.width / CANVAS_SIZE;
    const d = Math.max(4, state.size * scale);
    brushCursor.style.width = `${d}px`;
    brushCursor.style.height = `${d}px`;
    brushCursor.style.left = `${e.clientX}px`;
    brushCursor.style.top = `${e.clientY}px`;
    brushCursor.style.display = "block";
  }

  canvas.addEventListener("pointerenter", updateCursor);
  canvas.addEventListener("pointerleave", () => {
    brushCursor.style.display = "none";
  });

  canvas.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    canvas.setPointerCapture(e.pointerId);
    const pt = getCanvasPos(e);
    state.hasDrawn = true;

    if (state.tool === "fill") {
      floodFill(pt.x, pt.y, state.color, state.opacity);
      pushHistory();
      scheduleGenerate(80);
      return;
    }

    state.drawing = true;
    state.lastPt = pt;
    state.midPt = pt;

    // Snapshot current canvas to baseCanvas and start fresh stroke layer
    baseCtx.clearRect(0, 0, CANVAS_SIZE, CANVAS_SIZE);
    baseCtx.drawImage(canvas, 0, 0);
    strokeCtx.clearRect(0, 0, CANVAS_SIZE, CANVAS_SIZE);

    const strokeColor = state.tool === "eraser" ? "#ffffff" : state.color;
    strokeCtx.beginPath();
    strokeCtx.fillStyle = strokeColor;
    strokeCtx.arc(pt.x, pt.y, state.size / 2, 0, Math.PI * 2);
    strokeCtx.fill();

    compositeStroke();
  });

  canvas.addEventListener("pointermove", (e) => {
    updateCursor(e);
    if (!state.drawing) return;
    const pt = getCanvasPos(e);
    const mid = {
      x: (state.lastPt.x + pt.x) / 2,
      y: (state.lastPt.y + pt.y) / 2,
    };

    const strokeColor = state.tool === "eraser" ? "#ffffff" : state.color;
    strokeCtx.beginPath();
    strokeCtx.strokeStyle = strokeColor;
    strokeCtx.lineWidth = state.size;
    strokeCtx.moveTo(state.midPt.x, state.midPt.y);
    strokeCtx.quadraticCurveTo(state.lastPt.x, state.lastPt.y, mid.x, mid.y);
    strokeCtx.stroke();

    compositeStroke();

    state.lastPt = pt;
    state.midPt = mid;
  });

  function finishStroke() {
    if (!state.drawing) return;
    state.drawing = false;
    state.lastPt = null;
    state.midPt = null;
    compositeStroke();
    strokeCtx.clearRect(0, 0, CANVAS_SIZE, CANVAS_SIZE);
    pushHistory();
    scheduleGenerate(120);
  }

  canvas.addEventListener("pointerup", finishStroke);
  canvas.addEventListener("pointercancel", finishStroke);

  // --- Live AI Generation ---
  function showToast(msg) {
    toastEl.textContent = msg;
    toastEl.classList.remove("hidden");
    clearTimeout(toastEl._t);
    toastEl._t = setTimeout(() => toastEl.classList.add("hidden"), 3500);
  }

  function scheduleGenerate(delayMs = 150) {
    if (!state.live || !state.connected) return;
    clearTimeout(state.debounceTimer);
    state.debounceTimer = setTimeout(() => triggerGenerate(), delayMs);
  }

  async function triggerGenerate() {
    if (!state.connected) return;
    if (state.inFlight) {
      state.pendingRender = true;
      return;
    }

    state.inFlight = true;
    state.pendingRender = false;
    const myId = ++state.requestId;

    genIndicator.classList.remove("hidden");
    outputImage.classList.add("updating");

    try {
      const payload = {
        image: canvas.toDataURL("image/png"),
        prompt: promptInput.value.trim(),
        strength: Number(strengthSlider.value) / 100,
        seed: state.seed,
        width: CANVAS_SIZE,
        height: CANVAS_SIZE,
        request_id: myId,
      };

      const res = await fetch("/api/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      if (!res.ok) {
        const err = await res.json().catch(() => ({ detail: res.statusText }));
        throw new Error(err.detail || "Generation failed");
      }

      const data = await res.json();
      if (!data.skipped && data.image) {
        outputImage.src = data.image;
        outputImage.classList.remove("hidden");
        emptyState.classList.add("hidden");
        downloadBtn.disabled = false;
        speedBadge.textContent = `${(data.elapsed_ms / 1000).toFixed(1)}s`;
        speedBadge.classList.remove("hidden");
      }
    } catch (err) {
      showToast(err.message || "Cannot reach InvokeAI engine");
    } finally {
      state.inFlight = false;
      outputImage.classList.remove("updating");
      if (state.pendingRender && state.live) {
        triggerGenerate();
      } else {
        genIndicator.classList.add("hidden");
      }
    }
  }

  // --- Status Polling ---
  async function checkStatus() {
    try {
      const res = await fetch("/api/status");
      const data = await res.json();
      if (data.connected) {
        const wasConnected = state.connected;
        state.connected = true;
        statusBadge.className = "status-badge status-connected";
        statusText.textContent = "FLUX.2 Klein · Ready";
        if (!wasConnected && state.hasDrawn && state.live) {
          scheduleGenerate(200);
        }
      } else {
        state.connected = false;
        statusBadge.className = "status-badge status-error";
        statusText.textContent = "Waiting for InvokeAI...";
      }
    } catch {
      state.connected = false;
      statusBadge.className = "status-badge status-error";
      statusText.textContent = "Server offline";
    }
  }

  // --- UI Events ---
  document.querySelectorAll(".tool-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      setTool(btn.dataset.tool);
      updateOpacityPreview();
    });
  });

  brushSizeInput.addEventListener("input", () => {
    state.size = Number(brushSizeInput.value);
    updateSizePreview();
  });

  brushOpacityInput.addEventListener("input", () => {
    state.opacity = Number(brushOpacityInput.value) / 100;
    updateOpacityPreview();
  });

  colorPicker.addEventListener("input", () => setColor(colorPicker.value));

  undoBtn.addEventListener("click", undo);
  redoBtn.addEventListener("click", redo);

  clearBtn.addEventListener("click", () => {
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, CANVAS_SIZE, CANVAS_SIZE);
    pushHistory();
    scheduleGenerate(120);
  });

  uploadInput.addEventListener("change", (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const img = new Image();
    img.onload = () => {
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, CANVAS_SIZE, CANVAS_SIZE);
      const scale = Math.min(CANVAS_SIZE / img.width, CANVAS_SIZE / img.height);
      const w = img.width * scale;
      const h = img.height * scale;
      ctx.drawImage(img, (CANVAS_SIZE - w) / 2, (CANVAS_SIZE - h) / 2, w, h);
      state.hasDrawn = true;
      pushHistory();
      scheduleGenerate(100);
      URL.revokeObjectURL(img.src);
    };
    img.src = URL.createObjectURL(file);
    uploadInput.value = "";
  });

  liveToggle.addEventListener("click", () => {
    state.live = !state.live;
    liveToggle.classList.toggle("active", state.live);
    if (state.live && state.hasDrawn) scheduleGenerate(80);
  });

  strengthSlider.addEventListener("input", () => {
    strengthValue.textContent = `${strengthSlider.value}%`;
    if (state.hasDrawn) scheduleGenerate(220);
  });

  promptInput.addEventListener("input", () => {
    if (state.hasDrawn) scheduleGenerate(550);
  });

  promptInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      state.hasDrawn = true;
      scheduleGenerate(0);
    }
  });

  seedBtn.addEventListener("click", () => {
    state.seed = Math.floor(Math.random() * 1_000_000);
    state.hasDrawn = true;
    scheduleGenerate(0);
  });

  downloadBtn.addEventListener("click", () => {
    if (!outputImage.src) return;
    const a = document.createElement("a");
    a.href = outputImage.src;
    a.download = `livecanvas-${Date.now()}.png`;
    a.click();
  });

  // Keyboard shortcuts
  window.addEventListener("keydown", (e) => {
    if (document.activeElement === promptInput) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
      e.preventDefault();
      e.shiftKey ? redo() : undo();
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") {
      e.preventDefault();
      redo();
    } else if (e.key.toLowerCase() === "b") {
      setTool("brush");
      updateOpacityPreview();
    } else if (e.key.toLowerCase() === "e") {
      setTool("eraser");
      updateOpacityPreview();
    } else if (e.key.toLowerCase() === "g") {
      setTool("fill");
      updateOpacityPreview();
    } else if (e.key === "[") {
      state.size = Math.max(4, state.size - 6);
      brushSizeInput.value = state.size;
      updateSizePreview();
    } else if (e.key === "]") {
      state.size = Math.min(96, state.size + 6);
      brushSizeInput.value = state.size;
      updateSizePreview();
    }
  });

  // Boot
  initSplitter();
  initCanvas();
  initPalette();
  updateSizePreview();
  updateOpacityPreview();
  checkStatus();
  setInterval(checkStatus, 3000);
})();
