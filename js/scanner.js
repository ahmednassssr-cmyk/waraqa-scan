/**
 * Waraqa Scan - Client-side Computer Vision Engine
 * - Auto document edge detection (Sobel + illumination segmentation + quad scoring)
 * - Projective homography perspective warp with bilinear interpolation
 * - Magic Color (shadow removal), Adaptive B&W (Bradley integral threshold), Grayscale, Lighten
 * - Rotation, Watermark, and Electronic Signature compositing
 */

export function defaultCorners() {
  return [
    { x: 0.06, y: 0.06 }, // TL
    { x: 0.94, y: 0.06 }, // TR
    { x: 0.94, y: 0.94 }, // BR
    { x: 0.06, y: 0.94 }  // BL
  ];
}

export function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
}

export async function normalizeInputImage(fileOrDataUrl, maxSide = 1800) {
  let src = fileOrDataUrl;
  let objectUrl = null;
  if (typeof fileOrDataUrl !== 'string') {
    objectUrl = URL.createObjectURL(fileOrDataUrl);
    src = objectUrl;
  }
  try {
    const img = await loadImage(src);
    let { width, height } = img;
    const scale = Math.min(1, maxSide / Math.max(width, height));
    width = Math.max(1, Math.round(width * scale));
    height = Math.max(1, Math.round(height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0, width, height);
    return {
      canvas,
      dataUrl: canvas.toDataURL('image/jpeg', 0.9),
      width,
      height
    };
  } finally {
    if (objectUrl) URL.revokeObjectURL(objectUrl);
  }
}

/**
 * Detects probable document quadrilateral corners normalized in [0..1].
 * Order: [topLeft, topRight, bottomRight, bottomLeft]
 */
export function detectDocumentCorners(sourceCanvas) {
  const targetW = 200;
  const scale = targetW / sourceCanvas.width;
  const w = Math.max(60, Math.round(sourceCanvas.width * scale));
  const h = Math.max(60, Math.round(sourceCanvas.height * scale));

  const tmp = document.createElement('canvas');
  tmp.width = w;
  tmp.height = h;
  const ctx = tmp.getContext('2d');
  ctx.drawImage(sourceCanvas, 0, 0, w, h);
  const { data } = ctx.getImageData(0, 0, w, h);

  // Convert to grayscale
  const gray = new Float32Array(w * h);
  let totalLum = 0;
  for (let i = 0, p = 0; i < data.length; i += 4, p++) {
    const l = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
    gray[p] = l;
    totalLum += l;
  }
  const meanLum = totalLum / (w * h);

  // Fast 3x3 box blur to suppress text noise
  const blur = new Float32Array(w * h);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      let sum = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const row = (y + dy) * w;
        sum += gray[row + x - 1] + gray[row + x] + gray[row + x + 1];
      }
      blur[y * w + x] = sum / 9;
    }
  }

  // Method A: Bright paper mask relative to border average
  let borderSum = 0;
  let borderCount = 0;
  for (let x = 0; x < w; x++) {
    borderSum += blur[x + w] + blur[(h - 2) * w + x];
    borderCount += 2;
  }
  for (let y = 0; y < h; y++) {
    borderSum += blur[y * w + 1] + blur[y * w + w - 2];
    borderCount += 2;
  }
  const borderMean = borderSum / Math.max(1, borderCount);
  const brightThreshold = Math.min(220, Math.max(borderMean + 24, meanLum + 10));

  const mask = new Uint8Array(w * h);
  let brightCount = 0;
  for (let y = 2; y < h - 2; y++) {
    for (let x = 2; x < w - 2; x++) {
      const idx = y * w + x;
      const r = data[idx * 4];
      const g = data[idx * 4 + 1];
      const b = data[idx * 4 + 2];
      const sat = Math.max(r, g, b) - Math.min(r, g, b);
      // Paper tends to be brighter than border and relatively low saturation
      if (blur[idx] > brightThreshold && sat < 65) {
        mask[idx] = 1;
        brightCount++;
      }
    }
  }

  // Use extreme corners of bright-paper region if paper covers 12%..88% of image
  const coverage = brightCount / (w * h);
  if (coverage > 0.12 && coverage < 0.88) {
    const pts = [];
    for (let y = 2; y < h - 2; y++) {
      for (let x = 2; x < w - 2; x++) {
        const idx = y * w + x;
        if (!mask[idx]) continue;
        // Boundary pixel check (at least 1 neighbor is 0)
        if (!mask[idx - 1] || !mask[idx + 1] || !mask[idx - w] || !mask[idx + w]) {
          // Ensure it's not an isolated speck
          const nSum =
            mask[idx - 1] + mask[idx + 1] + mask[idx - w] + mask[idx + w] +
            mask[idx - w - 1] + mask[idx - w + 1] + mask[idx + w - 1] + mask[idx + w + 1];
          if (nSum >= 3) {
            pts.push({ x, y });
          }
        }
      }
    }

    if (pts.length >= 20) {
      let tl = pts[0], tr = pts[0], br = pts[0], bl = pts[0];
      let minSum = Infinity, maxSum = -Infinity;
      let minDiff = Infinity, maxDiff = -Infinity;
      for (const p of pts) {
        const s = p.x + p.y;
        const d = p.y - p.x;
        if (s < minSum) { minSum = s; tl = p; }
        if (s > maxSum) { maxSum = s; br = p; }
        if (d < minDiff) { minDiff = d; tr = p; }
        if (d > maxDiff) { maxDiff = d; bl = p; }
      }
      const area = polygonArea([tl, tr, br, bl]) / (w * h);
      if (area > 0.15 && area < 0.94 && isConvexQuad([tl, tr, br, bl])) {
        return [
          clampPt({ x: tl.x / w, y: tl.y / h }),
          clampPt({ x: tr.x / w, y: tr.y / h }),
          clampPt({ x: br.x / w, y: br.y / h }),
          clampPt({ x: bl.x / w, y: bl.y / h })
        ];
      }
    }
  }

  // Method B: Sobel strong-edge fallback
  const edgePts = [];
  for (let y = 4; y < h - 4; y++) {
    for (let x = 4; x < w - 4; x++) {
      const i = y * w + x;
      const gx = -blur[i - w - 1] + blur[i - w + 1] - 2 * blur[i - 1] + 2 * blur[i + 1] - blur[i + w - 1] + blur[i + w + 1];
      const gy = -blur[i - w - 1] - 2 * blur[i - w] - blur[i - w + 1] + blur[i + w - 1] + 2 * blur[i + w] + blur[i + w + 1];
      const mag = Math.hypot(gx, gy);
      if (mag > 95) edgePts.push({ x, y });
    }
  }

  if (edgePts.length >= 40) {
    let tl = edgePts[0], tr = edgePts[0], br = edgePts[0], bl = edgePts[0];
    let minSum = Infinity, maxSum = -Infinity, minDiff = Infinity, maxDiff = -Infinity;
    for (const p of edgePts) {
      const s = p.x + p.y;
      const d = p.y - p.x;
      if (s < minSum) { minSum = s; tl = p; }
      if (s > maxSum) { maxSum = s; br = p; }
      if (d < minDiff) { minDiff = d; tr = p; }
      if (d > maxDiff) { maxDiff = d; bl = p; }
    }
    const area = polygonArea([tl, tr, br, bl]) / (w * h);
    if (area > 0.22 && area < 0.92 && isConvexQuad([tl, tr, br, bl])) {
      return [
        clampPt({ x: tl.x / w, y: tl.y / h }),
        clampPt({ x: tr.x / w, y: tr.y / h }),
        clampPt({ x: br.x / w, y: br.y / h }),
        clampPt({ x: bl.x / w, y: bl.y / h })
      ];
    }
  }

  return defaultCorners();
}

function clampPt(p) {
  return {
    x: Math.max(0.01, Math.min(0.99, p.x)),
    y: Math.max(0.01, Math.min(0.99, p.y))
  };
}

function polygonArea(pts) {
  let area = 0;
  for (let i = 0; i < pts.length; i++) {
    const j = (i + 1) % pts.length;
    area += pts[i].x * pts[j].y - pts[j].x * pts[i].y;
  }
  return Math.abs(area) / 2;
}

function isConvexQuad(pts) {
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % 4];
    const c = pts[(i + 2) % 4];
    const cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
    if (Math.abs(cross) < 1e-4) return false;
    const s = cross > 0 ? 1 : -1;
    if (sign === 0) sign = s;
    else if (sign !== s) return false;
  }
  return true;
}

/**
 * Solves 8x8 linear system for projective homography mapping dst -> src.
 */
function computeHomography(srcPts, dstPts) {
  const A = [];
  const b = [];
  for (let i = 0; i < 4; i++) {
    const sx = srcPts[i].x, sy = srcPts[i].y;
    const dx = dstPts[i].x, dy = dstPts[i].y;
    A.push([dx, dy, 1, 0, 0, 0, -dx * sx, -dy * sx]);
    b.push(sx);
    A.push([0, 0, 0, dx, dy, 1, -dx * sy, -dy * sy]);
    b.push(sy);
  }
  const h = gaussianSolve(A, b);
  if (!h) return null;
  return [h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7], 1];
}

function gaussianSolve(A, b) {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let row = col + 1; row < n; row++) {
      if (Math.abs(M[row][col]) > Math.abs(M[pivot][col])) pivot = row;
    }
    if (Math.abs(M[pivot][col]) < 1e-10) return null;
    [M[col], M[pivot]] = [M[pivot], M[col]];
    const div = M[col][col];
    for (let j = col; j <= n; j++) M[col][j] /= div;
    for (let row = 0; row < n; row++) {
      if (row === col) continue;
      const factor = M[row][col];
      for (let j = col; j <= n; j++) M[row][j] -= factor * M[col][j];
    }
  }
  return M.map((row) => row[n]);
}

/**
 * Perspective warp from normalized 4 corners [TL, TR, BR, BL].
 */
export function warpPerspective(srcCanvas, corners, maxDim = 1500) {
  const sw = srcCanvas.width;
  const sh = srcCanvas.height;
  const sPts = corners.map((p) => ({ x: p.x * sw, y: p.y * sh }));

  const topW = Math.hypot(sPts[1].x - sPts[0].x, sPts[1].y - sPts[0].y);
  const botW = Math.hypot(sPts[2].x - sPts[3].x, sPts[2].y - sPts[3].y);
  const leftH = Math.hypot(sPts[3].x - sPts[0].x, sPts[3].y - sPts[0].y);
  const rightH = Math.hypot(sPts[2].x - sPts[1].x, sPts[2].y - sPts[1].y);

  let dstW = Math.max(20, Math.round((topW + botW) / 2));
  let dstH = Math.max(20, Math.round((leftH + rightH) / 2));
  const scale = Math.min(1, maxDim / Math.max(dstW, dstH));
  dstW = Math.max(20, Math.round(dstW * scale));
  dstH = Math.max(20, Math.round(dstH * scale));

  const dPts = [
    { x: 0, y: 0 },
    { x: dstW - 1, y: 0 },
    { x: dstW - 1, y: dstH - 1 },
    { x: 0, y: dstH - 1 }
  ];

  const H = computeHomography(sPts, dPts);
  const out = document.createElement('canvas');
  out.width = dstW;
  out.height = dstH;
  const outCtx = out.getContext('2d');

  if (!H) {
    outCtx.drawImage(srcCanvas, 0, 0, dstW, dstH);
    return out;
  }

  const srcCtx = srcCanvas.getContext('2d');
  const srcData = srcCtx.getImageData(0, 0, sw, sh).data;
  const dstImg = outCtx.createImageData(dstW, dstH);
  const dstData = dstImg.data;

  const h0 = H[0], h1 = H[1], h2 = H[2];
  const h3 = H[3], h4 = H[4], h5 = H[5];
  const h6 = H[6], h7 = H[7];

  for (let y = 0; y < dstH; y++) {
    const rowOff = y * dstW * 4;
    for (let x = 0; x < dstW; x++) {
      const denom = h6 * x + h7 * y + 1;
      const sx = (h0 * x + h1 * y + h2) / denom;
      const sy = (h3 * x + h4 * y + h5) / denom;
      const x0 = sx | 0;
      const y0 = sy | 0;
      const idx = rowOff + x * 4;

      if (x0 >= 0 && x0 < sw - 1 && y0 >= 0 && y0 < sh - 1) {
        const fx = sx - x0;
        const fy = sy - y0;
        const w00 = (1 - fx) * (1 - fy);
        const w10 = fx * (1 - fy);
        const w01 = (1 - fx) * fy;
        const w11 = fx * fy;

        const p00 = (y0 * sw + x0) * 4;
        const p10 = p00 + 4;
        const p01 = p00 + sw * 4;
        const p11 = p01 + 4;

        dstData[idx] = srcData[p00] * w00 + srcData[p10] * w10 + srcData[p01] * w01 + srcData[p11] * w11;
        dstData[idx + 1] = srcData[p00 + 1] * w00 + srcData[p10 + 1] * w10 + srcData[p01 + 1] * w01 + srcData[p11 + 1] * w11;
        dstData[idx + 2] = srcData[p00 + 2] * w00 + srcData[p10 + 2] * w10 + srcData[p01 + 2] * w01 + srcData[p11 + 2] * w11;
        dstData[idx + 3] = 255;
      } else {
        const cx = Math.max(0, Math.min(sw - 1, Math.round(sx)));
        const cy = Math.max(0, Math.min(sh - 1, Math.round(sy)));
        const p = (cy * sw + cx) * 4;
        dstData[idx] = srcData[p];
        dstData[idx + 1] = srcData[p + 1];
        dstData[idx + 2] = srcData[p + 2];
        dstData[idx + 3] = 255;
      }
    }
  }

  outCtx.putImageData(dstImg, 0, 0);
  return out;
}

/**
 * Estimates smooth background illumination field for shadow removal (Magic Color).
 */
function computeBackgroundField(canvas) {
  const bw = Math.max(24, Math.round(canvas.width / 20));
  const bh = Math.max(24, Math.round(canvas.height / 20));
  const small = document.createElement('canvas');
  small.width = bw;
  small.height = bh;
  const sCtx = small.getContext('2d');
  sCtx.drawImage(canvas, 0, 0, bw, bh);
  const sData = sCtx.getImageData(0, 0, bw, bh);
  const px = sData.data;

  // Dilate bright pixels lightly so dark ink doesn't pull down illumination estimate
  const copy = new Uint8ClampedArray(px);
  for (let y = 0; y < bh; y++) {
    for (let x = 0; x < bw; x++) {
      let maxR = 0, maxG = 0, maxB = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const ny = Math.max(0, Math.min(bh - 1, y + dy));
        for (let dx = -1; dx <= 1; dx++) {
          const nx = Math.max(0, Math.min(bw - 1, x + dx));
          const i = (ny * bw + nx) * 4;
          if (copy[i] > maxR) maxR = copy[i];
          if (copy[i + 1] > maxG) maxG = copy[i + 1];
          if (copy[i + 2] > maxB) maxB = copy[i + 2];
        }
      }
      const o = (y * bw + x) * 4;
      px[o] = maxR;
      px[o + 1] = maxG;
      px[o + 2] = maxB;
    }
  }
  sCtx.putImageData(sData, 0, 0);

  const up = document.createElement('canvas');
  up.width = canvas.width;
  up.height = canvas.height;
  const uCtx = up.getContext('2d');
  uCtx.imageSmoothingEnabled = true;
  uCtx.imageSmoothingQuality = 'high';
  uCtx.drawImage(small, 0, 0, canvas.width, canvas.height);
  return uCtx.getImageData(0, 0, canvas.width, canvas.height).data;
}

/**
 * Applies CamScanner-style document enhancement filters + brightness/contrast.
 */
export function applyDocumentFilter(canvas, filter = 'magic', brightness = 0, contrast = 0) {
  const w = canvas.width;
  const h = canvas.height;
  const ctx = canvas.getContext('2d');
  const imgData = ctx.getImageData(0, 0, w, h);
  const d = imgData.data;

  const brightOffset = brightness * 1.4;
  const contrastFactor = (259 * (contrast * 1.6 + 255)) / (255 * (259 - contrast * 1.6));

  if (filter === 'magic') {
    const bg = computeBackgroundField(canvas);
    for (let i = 0; i < d.length; i += 4) {
      // Illumination division removes shadows while preserving ink & stamps
      const br = Math.max(45, bg[i]);
      const bgg = Math.max(45, bg[i + 1]);
      const bb = Math.max(45, bg[i + 2]);
      let r = Math.min(255, (d[i] / br) * 246);
      let g = Math.min(255, (d[i + 1] / bgg) * 246);
      let b = Math.min(255, (d[i + 2] / bb) * 246);

      // Push near-white paper cleanly to pure white, enrich dark text
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      if (lum > 205) {
        const push = (lum - 205) / 50;
        r = r + (255 - r) * push * 0.85;
        g = g + (255 - g) * push * 0.85;
        b = b + (255 - b) * push * 0.85;
      } else if (lum < 145) {
        r *= 0.86;
        g *= 0.86;
        b *= 0.86;
      }
      d[i] = clampByte(contrastFactor * (r + brightOffset - 128) + 128);
      d[i + 1] = clampByte(contrastFactor * (g + brightOffset - 128) + 128);
      d[i + 2] = clampByte(contrastFactor * (b + brightOffset - 128) + 128);
    }
  } else if (filter === 'bw') {
    // Bradley adaptive local threshold via integral image
    const gray = new Uint8Array(w * h);
    const integral = new Uint32Array((w + 1) * (h + 1));
    for (let y = 0; y < h; y++) {
      let rowSum = 0;
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        const g = clampByte(0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2] + brightOffset);
        gray[y * w + x] = g;
        rowSum += g;
        integral[(y + 1) * (w + 1) + (x + 1)] = integral[y * (w + 1) + (x + 1)] + rowSum;
      }
    }
    const radius = Math.max(8, Math.round(Math.min(w, h) / 28));
    // Sensitivity responds to contrast slider
    const t = Math.max(0.06, Math.min(0.32, 0.14 - contrast * 0.0012));

    for (let y = 0; y < h; y++) {
      const y1 = Math.max(0, y - radius);
      const y2 = Math.min(h - 1, y + radius);
      for (let x = 0; x < w; x++) {
        const x1 = Math.max(0, x - radius);
        const x2 = Math.min(w - 1, x + radius);
        const count = (x2 - x1 + 1) * (y2 - y1 + 1);
        const sum =
          integral[(y2 + 1) * (w + 1) + (x2 + 1)] -
          integral[y1 * (w + 1) + (x2 + 1)] -
          integral[(y2 + 1) * (w + 1) + x1] +
          integral[y1 * (w + 1) + x1];
        const v = gray[y * w + x] < (sum / count) * (1 - t) ? 14 : 255;
        const i = (y * w + x) * 4;
        d[i] = v;
        d[i + 1] = v;
        d[i + 2] = v;
      }
    }
  } else if (filter === 'grayscale') {
    const bg = computeBackgroundField(canvas);
    for (let i = 0; i < d.length; i += 4) {
      const bgLum = Math.max(50, 0.299 * bg[i] + 0.587 * bg[i + 1] + 0.114 * bg[i + 2]);
      const lum = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
      let v = Math.min(255, (lum / bgLum) * 244);
      v = clampByte(contrastFactor * (v + brightOffset - 128) + 128);
      d[i] = v;
      d[i + 1] = v;
      d[i + 2] = v;
    }
  } else if (filter === 'lighten') {
    for (let i = 0; i < d.length; i += 4) {
      const r = d[i] * 1.12 + 18 + brightOffset;
      const g = d[i + 1] * 1.12 + 18 + brightOffset;
      const b = d[i + 2] * 1.12 + 18 + brightOffset;
      d[i] = clampByte(contrastFactor * (r - 128) + 128);
      d[i + 1] = clampByte(contrastFactor * (g - 128) + 128);
      d[i + 2] = clampByte(contrastFactor * (b - 128) + 128);
    }
  } else {
    // Original
    if (brightness !== 0 || contrast !== 0) {
      for (let i = 0; i < d.length; i += 4) {
        d[i] = clampByte(contrastFactor * (d[i] + brightOffset - 128) + 128);
        d[i + 1] = clampByte(contrastFactor * (d[i + 1] + brightOffset - 128) + 128);
        d[i + 2] = clampByte(contrastFactor * (d[i + 2] + brightOffset - 128) + 128);
      }
    }
  }

  ctx.putImageData(imgData, 0, 0);
  return canvas;
}

function clampByte(v) {
  return v < 0 ? 0 : v > 255 ? 255 : v | 0;
}

export function rotateCanvas(canvas, degrees) {
  const rot = ((degrees % 360) + 360) % 360;
  if (rot === 0) return canvas;
  const out = document.createElement('canvas');
  if (rot === 90 || rot === 270) {
    out.width = canvas.height;
    out.height = canvas.width;
  } else {
    out.width = canvas.width;
    out.height = canvas.height;
  }
  const ctx = out.getContext('2d');
  ctx.translate(out.width / 2, out.height / 2);
  ctx.rotate((rot * Math.PI) / 180);
  ctx.drawImage(canvas, -canvas.width / 2, -canvas.height / 2);
  return out;
}

export async function renderProcessedPage(page, options = {}) {
  const maxDim = options.maxDim || 1400;
  const quality = options.quality || 0.88;

  const img = await loadImage(page.rawDataUrl);
  const srcCanvas = document.createElement('canvas');
  srcCanvas.width = img.width;
  srcCanvas.height = img.height;
  srcCanvas.getContext('2d').drawImage(img, 0, 0);

  let canvas = warpPerspective(srcCanvas, page.corners || defaultCorners(), maxDim);
  canvas = rotateCanvas(canvas, page.rotation || 0);
  applyDocumentFilter(canvas, page.filter || 'magic', page.brightness || 0, page.contrast || 0);

  const ctx = canvas.getContext('2d');

  // Optional watermark overlay
  if (page.watermark && page.watermark.trim()) {
    const text = page.watermark.trim();
    ctx.save();
    ctx.translate(canvas.width / 2, canvas.height / 2);
    ctx.rotate((-32 * Math.PI) / 180);
    const fontSize = Math.max(22, Math.round(canvas.width / 15));
    ctx.font = `700 ${fontSize}px system-ui, "Segoe UI", Tahoma, Arial, sans-serif`;
    ctx.fillStyle = `rgba(15, 23, 42, ${page.watermarkOpacity ?? 0.16})`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const stepY = fontSize * 3.8;
    const stepX = Math.max(canvas.width * 0.65, ctx.measureText(text).width + fontSize * 2);
    for (let y = -canvas.height; y <= canvas.height; y += stepY) {
      for (let x = -canvas.width; x <= canvas.width; x += stepX) {
        ctx.fillText(text, x, y);
      }
    }
    ctx.restore();
  }

  // Optional electronic signature overlay
  if (page.signature && page.signature.dataUrl) {
    try {
      const sigImg = await loadImage(page.signature.dataUrl);
      const sigW = canvas.width * (page.signature.width || 0.28);
      const sigH = sigW * (sigImg.height / Math.max(1, sigImg.width));
      const sx = canvas.width * (page.signature.x ?? 0.56) - sigW / 2;
      const sy = canvas.height * (page.signature.y ?? 0.80) - sigH / 2;
      ctx.drawImage(sigImg, sx, sy, sigW, sigH);
    } catch {
      // Ignore signature load error gracefully
    }
  }

  return {
    dataUrl: canvas.toDataURL('image/jpeg', quality),
    width: canvas.width,
    height: canvas.height
  };
}

/**
 * Generates a realistic perspective-skewed Arabic work invoice on a desk surface
 * so users can test auto edge detection, perspective warp, filters, and PDF export immediately.
 */
export function createSampleDocumentDataUrl() {
  const W = 1080;
  const H = 1350;
  const bg = document.createElement('canvas');
  bg.width = W;
  bg.height = H;
  const ctx = bg.getContext('2d');

  // Warm dark walnut desk background
  const deskGrad = ctx.createLinearGradient(0, 0, W, H);
  deskGrad.addColorStop(0, '#3e2c22');
  deskGrad.addColorStop(0.5, '#4b3629');
  deskGrad.addColorStop(1, '#2b1e16');
  ctx.fillStyle = deskGrad;
  ctx.fillRect(0, 0, W, H);

  // Subtle wood grain lines
  ctx.strokeStyle = 'rgba(20, 10, 5, 0.22)';
  for (let i = 0; i < 60; i++) {
    ctx.lineWidth = 1 + (i % 3);
    ctx.beginPath();
    const y = (i / 60) * H;
    ctx.moveTo(0, y);
    ctx.bezierCurveTo(W * 0.3, y + Math.sin(i) * 14, W * 0.7, y - Math.cos(i) * 12, W, y + 6);
    ctx.stroke();
  }

  // Draw crisp invoice sheet flat first
  const pw = 760;
  const ph = 1040;
  const paper = document.createElement('canvas');
  paper.width = pw;
  paper.height = ph;
  const p = paper.getContext('2d');

  // Warm off-white paper with soft shadow simulation
  const pg = p.createLinearGradient(0, 0, pw, ph);
  pg.addColorStop(0, '#fbfaf6');
  pg.addColorStop(0.65, '#f0ede3');
  pg.addColorStop(1, '#dcd7cb');
  p.fillStyle = pg;
  p.fillRect(0, 0, pw, ph);

  p.direction = 'rtl';
  p.textAlign = 'right';

  // Header bar
  p.fillStyle = '#0f766e';
  p.fillRect(0, 0, pw, 16);

  p.fillStyle = '#0f172a';
  p.font = '700 36px system-ui, "Segoe UI", Tahoma, Arial, sans-serif';
  p.fillText('فاتورة مبيعات ضريبية', pw - 48, 86);

  p.fillStyle = '#475569';
  p.font = '500 20px system-ui, "Segoe UI", Tahoma, Arial, sans-serif';
  p.fillText('شركة النيل للحلول التجارية والتوريدات', pw - 48, 124);
  p.fillText('رقم الفاتورة: INV-2026-0482', pw - 48, 158);
  p.fillText('التاريخ: 28 / 12 / 2026', 250, 158);

  // Stamp circle on left
  p.save();
  p.strokeStyle = 'rgba(13, 148, 136, 0.72)';
  p.lineWidth = 4;
  p.beginPath();
  p.arc(130, 96, 46, 0, Math.PI * 2);
  p.stroke();
  p.beginPath();
  p.arc(130, 96, 38, 0, Math.PI * 2);
  p.lineWidth = 1.5;
  p.stroke();
  p.fillStyle = 'rgba(13, 148, 136, 0.78)';
  p.font = '700 16px system-ui, Tahoma, Arial, sans-serif';
  p.textAlign = 'center';
  p.fillText('معتمد', 130, 93);
  p.font = '600 12px system-ui, Tahoma, Arial, sans-serif';
  p.fillText('OFFICIAL', 130, 112);
  p.restore();

  p.direction = 'rtl';
  p.textAlign = 'right';

  // Divider
  p.strokeStyle = '#cbd5e1';
  p.lineWidth = 2;
  p.beginPath();
  p.moveTo(48, 190);
  p.lineTo(pw - 48, 190);
  p.stroke();

  // Client box
  p.fillStyle = 'rgba(226, 232, 240, 0.55)';
  p.fillRect(48, 214, pw - 96, 108);
  p.fillStyle = '#0f172a';
  p.font = '700 20px system-ui, Tahoma, Arial, sans-serif';
  p.fillText('بيانات العميل:', pw - 68, 250);
  p.font = '400 19px system-ui, Tahoma, Arial, sans-serif';
  p.fillStyle = '#334155';
  p.fillText('مؤسسة الأفق للتطوير والاستشارات — القاهرة', pw - 68, 286);
  p.fillText('الرقم الضريبي: 504-882-193', 280, 286);

  // Table header
  p.fillStyle = '#0f172a';
  p.fillRect(48, 356, pw - 96, 52);
  p.fillStyle = '#ffffff';
  p.font = '700 18px system-ui, Tahoma, Arial, sans-serif';
  p.textAlign = 'right';
  p.fillText('البيان / الصنف', pw - 66, 389);
  p.textAlign = 'center';
  p.fillText('الكمية', 330, 389);
  p.fillText('سعر الوحدة', 225, 389);
  p.fillText('الإجمالي', 108, 389);

  const rows = [
    ['أجهزة مسح ضوئي مكتبية عالية السرعة', '2', '4,500', '9,000'],
    ['حزمة ورق طباعة A4 فاخر (5 رزم)', '10', '320', '3,200'],
    ['أحبار ليزر أصلية متعددة الألوان', '4', '850', '3,400'],
    ['خدمة صيانة وتحديث سنوية للشبكة', '1', '2,400', '2,400'],
    ['مستلزمات أرشفة وحفظ ملفات العمل', '6', '150', '900']
  ];

  rows.forEach((r, idx) => {
    const ry = 408 + idx * 62;
    if (idx % 2 === 1) {
      p.fillStyle = 'rgba(241, 245, 249, 0.72)';
      p.fillRect(48, ry, pw - 96, 62);
    }
    p.strokeStyle = '#e2e8f0';
    p.lineWidth = 1;
    p.beginPath();
    p.moveTo(48, ry + 62);
    p.lineTo(pw - 48, ry + 62);
    p.stroke();

    p.fillStyle = '#1e293b';
    p.font = '500 18px system-ui, Tahoma, Arial, sans-serif';
    p.textAlign = 'right';
    p.fillText(r[0], pw - 66, ry + 38);
    p.textAlign = 'center';
    p.fillText(r[1], 330, ry + 38);
    p.fillText(r[2], 225, ry + 38);
    p.fillText(r[3], 108, ry + 38);
  });

  // Totals section (left half, cleanly separated from right-side notes)
  const ty = 758;
  p.fillStyle = '#334155';
  p.font = '500 18px system-ui, Tahoma, Arial, sans-serif';
  p.textAlign = 'right';
  p.fillText('الإجمالي قبل الضريبة:', 332, ty);
  p.textAlign = 'left';
  p.fillText('18,900 ج.م', 62, ty);

  p.textAlign = 'right';
  p.fillText('ضريبة القيمة المضافة (14%):', 332, ty + 36);
  p.textAlign = 'left';
  p.fillText('2,646 ج.م', 62, ty + 36);

  p.fillStyle = '#0f766e';
  p.fillRect(48, ty + 54, 290, 56);
  p.fillStyle = '#ffffff';
  p.font = '700 20px system-ui, Tahoma, Arial, sans-serif';
  p.textAlign = 'center';
  p.fillText('الإجمالي النهائي: 21,546 ج.م', 193, ty + 90);

  // Notes section (right half, zero overlap)
  p.textAlign = 'right';
  p.fillStyle = '#0f172a';
  p.font = '700 18px system-ui, Tahoma, Arial, sans-serif';
  p.fillText('ملاحظات وشروط السداد:', pw - 48, 764);
  p.fillStyle = '#475569';
  p.font = '500 16px system-ui, Tahoma, Arial, sans-serif';
  p.fillText('يتم السداد خلال 15 يوماً من تاريخ الإصدار.', pw - 48, 796);
  p.fillText('شكراً لتعاملكم معنا.', pw - 48, 826);

  p.strokeStyle = '#64748b';
  p.lineWidth = 1.5;
  p.beginPath();
  p.moveTo(pw - 260, 968);
  p.lineTo(pw - 56, 968);
  p.stroke();
  p.fillStyle = '#334155';
  p.font = '600 16px system-ui, Tahoma, Arial, sans-serif';
  p.textAlign = 'center';
  p.fillText('توقيع المستلم', pw - 158, 996);

  // Project skewed paper onto desk using forward homography
  const quad = [
    { x: 155, y: 120 }, // TL
    { x: 915, y: 165 }, // TR
    { x: 955, y: 1185 }, // BR
    { x: 115, y: 1215 } // BL
  ];

  // Drop shadow
  ctx.save();
  ctx.fillStyle = 'rgba(0,0,0,0.45)';
  ctx.filter = 'blur(22px)';
  ctx.beginPath();
  ctx.moveTo(quad[0].x + 12, quad[0].y + 18);
  ctx.lineTo(quad[1].x + 12, quad[1].y + 18);
  ctx.lineTo(quad[2].x + 12, quad[2].y + 18);
  ctx.lineTo(quad[3].x + 12, quad[3].y + 18);
  ctx.closePath();
  ctx.fill();
  ctx.restore();

  // Inverse warp paper into desk pixels
  const paperData = p.getImageData(0, 0, pw, ph).data;
  const bgImg = ctx.getImageData(0, 0, W, H);
  const bgPx = bgImg.data;

  const Hinv = computeHomography(
    [{ x: 0, y: 0 }, { x: pw - 1, y: 0 }, { x: pw - 1, y: ph - 1 }, { x: 0, y: ph - 1 }],
    quad
  );
  if (Hinv) {
    const [h0, h1, h2, h3, h4, h5, h6, h7] = Hinv;
    for (let y = 110; y < 1230; y++) {
      for (let x = 100; x < 970; x++) {
        const denom = h6 * x + h7 * y + 1;
        const sx = (h0 * x + h1 * y + h2) / denom;
        const sy = (h3 * x + h4 * y + h5) / denom;
        if (sx >= 0 && sx < pw - 1 && sy >= 0 && sy < ph - 1) {
          const x0 = sx | 0, y0 = sy | 0;
          const idx = (y0 * pw + x0) * 4;
          const o = (y * W + x) * 4;
          // Subtle diagonal shadow from top-right to bottom-left to showcase Magic Color
          const shade = 1 - Math.max(0, ((x / W) * 0.14 + (y / H) * 0.16) - 0.12);
          bgPx[o] = paperData[idx] * shade;
          bgPx[o + 1] = paperData[idx + 1] * shade;
          bgPx[o + 2] = paperData[idx + 2] * shade;
          bgPx[o + 3] = 255;
        }
      }
    }
    ctx.putImageData(bgImg, 0, 0);
  }

  return bg.toDataURL('image/jpeg', 0.92);
}
