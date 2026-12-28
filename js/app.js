import { generateId, getAllDocs, saveDoc, deleteDoc } from './storage.js';
import {
  defaultCorners,
  normalizeInputImage,
  detectDocumentCorners,
  renderProcessedPage,
  createSampleDocumentDataUrl,
  loadImage
} from './scanner.js';
import {
  buildPdfBlob,
  sanitizeFileName,
  downloadBlob,
  sharePdfToWhatsApp,
  formatBytes
} from './pdf-engine.js';

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

const state = {
  docs: [],
  activeDoc: null,
  activePageIndex: 0,
  searchQuery: '',
  // Camera
  camStream: null,
  camFacing: 'environment',
  camTorch: false,
  camTargetMode: 'new', // 'new' | 'append'
  capturedPages: [],
  // Cropper
  cropImg: null,
  cropCorners: defaultCorners(),
  cropDragIdx: -1,
  cropRect: { x: 0, y: 0, w: 0, h: 0 },
  // Signature pad
  sigColor: '#0f172a',
  sigDrawing: false,
  sigHasStroke: false,
  sigLastPt: null,
  // Export modal
  exportDocRef: null,
  cachedPdfBlob: null,
  // Render debounce
  renderTimer: null,
  deferredPrompt: null
};

// ---------------- Toast ----------------
function showToast(message, type = 'info', duration = 2600) {
  const container = $('#toast-container');
  container.innerHTML = '';
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = message;
  container.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transform = 'translateY(-8px)';
    el.style.transition = 'all 0.2s ease';
    setTimeout(() => el.remove(), 220);
  }, duration);
}

// ---------------- Theme ----------------
function initTheme() {
  const saved = localStorage.getItem('waraqa_theme');
  if (saved === 'dark' || saved === 'light') {
    document.documentElement.setAttribute('data-theme', saved);
  }
  $('#btn-theme-toggle').addEventListener('click', () => {
    const cur = document.documentElement.getAttribute('data-theme');
    const next = cur === 'dark' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', next);
    localStorage.setItem('waraqa_theme', next);
  });
}

// ---------------- PWA Install & SW ----------------
function initPWA() {
  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    state.deferredPrompt = e;
    $('#btn-install-pwa').classList.remove('hidden');
  });
  $('#btn-install-pwa').addEventListener('click', async () => {
    if (!state.deferredPrompt) return;
    state.deferredPrompt.prompt();
    const res = await state.deferredPrompt.userChoice;
    if (res.outcome === 'accepted') {
      showToast('تم تثبيت ورقة سكان على جهازك', 'success');
    }
    state.deferredPrompt = null;
    $('#btn-install-pwa').classList.add('hidden');
  });
}

// ---------------- Views ----------------
function showView(name) {
  $('#view-library').classList.toggle('hidden', name !== 'library');
  $('#view-camera').classList.toggle('hidden', name !== 'camera');
  $('#view-document').classList.toggle('hidden', name !== 'document');
}

function formatDateAr(ts) {
  try {
    return new Intl.DateTimeFormat('ar-EG', {
      year: 'numeric',
      month: 'short',
      day: 'numeric'
    }).format(new Date(ts));
  } catch {
    return new Date(ts).toLocaleDateString();
  }
}

function defaultDocName() {
  const now = new Date();
  const d = `${now.getDate()}-${now.getMonth() + 1}-${now.getFullYear()}`;
  return `مستند ${d}`;
}

// ---------------- Library Rendering ----------------
async function refreshLibrary() {
  state.docs = await getAllDocs();
  renderLibrary();
}

function renderLibrary() {
  const query = state.searchQuery.trim().toLowerCase();
  const filtered = query
    ? state.docs.filter((d) => (d.name || '').toLowerCase().includes(query))
    : state.docs;

  const hasAny = state.docs.length > 0;
  $('#empty-state').classList.toggle('hidden', hasAny);
  $('#library-toolbar').classList.toggle('hidden', !hasAny);
  $('#search-empty').classList.toggle('hidden', !hasAny || filtered.length > 0);
  $('#docs-grid').classList.toggle('hidden', filtered.length === 0);

  $('#docs-count-label').textContent =
    state.docs.length === 1
      ? 'مستند واحد'
      : state.docs.length === 2
      ? 'مستندان'
      : `${state.docs.length} مستندات`;

  const grid = $('#docs-grid');
  grid.innerHTML = '';

  filtered.forEach((doc) => {
    const card = document.createElement('article');
    card.className = 'doc-card';

    const firstThumb = doc.pages?.[0]?.previewDataUrl || doc.pages?.[0]?.rawDataUrl || '';
    const pageCount = doc.pages?.length || 0;
    const pageLabel = pageCount === 1 ? 'صفحة 1' : `${pageCount} صفحات`;

    card.innerHTML = `
      <div class="doc-thumb-wrap" data-open="${doc.id}">
        <img class="doc-thumb" src="${firstThumb}" alt="${escapeHtml(doc.name)}" loading="lazy" />
        <span class="doc-badge">${pageLabel}</span>
      </div>
      <div class="doc-body">
        <h3 class="doc-title" data-open="${doc.id}" title="${escapeHtml(doc.name)}">${escapeHtml(doc.name)}</h3>
        <div class="doc-date">${formatDateAr(doc.updatedAt || doc.createdAt)}</div>
        <div class="doc-actions">
          <button class="btn-wa-mini" type="button" data-share="${doc.id}">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3"><path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"/></svg>
            واتساب PDF
          </button>
          <button class="btn-mini danger" type="button" data-del="${doc.id}" title="حذف المستند" aria-label="حذف المستند">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6"/></svg>
          </button>
        </div>
      </div>
    `;

    card.querySelectorAll('[data-open]').forEach((el) => {
      el.addEventListener('click', () => openDocument(doc.id));
    });
    card.querySelector('[data-share]').addEventListener('click', (e) => {
      e.stopPropagation();
      openExportModal(doc);
    });
    card.querySelector('[data-del]').addEventListener('click', async (e) => {
      e.stopPropagation();
      if (confirm(`هل تريد حذف "${doc.name}" نهائياً؟`)) {
        await deleteDoc(doc.id);
        await refreshLibrary();
        showToast('تم حذف المستند', 'info');
      }
    });

    grid.appendChild(card);
  });
}

function escapeHtml(str) {
  return String(str || '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  })[c]);
}

// ---------------- Create Page Helper ----------------
async function buildPageFromSource(fileOrDataUrl, opts = {}) {
  const normalized = await normalizeInputImage(fileOrDataUrl, 1600);
  const corners = opts.skipAutoDetect ? defaultCorners() : detectDocumentCorners(normalized.canvas);
  const page = {
    id: generateId('pg'),
    rawDataUrl: normalized.dataUrl,
    corners,
    rotation: 0,
    filter: opts.filter || 'magic',
    brightness: 0,
    contrast: 10,
    watermark: '',
    watermarkOpacity: 0.16,
    signature: null,
    previewDataUrl: ''
  };
  const rendered = await renderProcessedPage(page, { maxDim: 1200, quality: 0.85 });
  page.previewDataUrl = rendered.dataUrl;
  return page;
}

async function importFiles(files, mode = 'new') {
  const list = Array.from(files || []).filter((f) => f.type.startsWith('image/'));
  if (!list.length) return;
  showToast(`جاري مسح ومعالجة ${list.length} ${list.length === 1 ? 'صورة' : 'صور'}...`, 'info', 2200);

  const newPages = [];
  for (const file of list) {
    try {
      const pg = await buildPageFromSource(file);
      newPages.push(pg);
    } catch {
      showToast('تعذرت قراءة إحدى الصور', 'error');
    }
  }
  if (!newPages.length) return;

  if (mode === 'append' && state.activeDoc) {
    state.activeDoc.pages.push(...newPages);
    state.activePageIndex = state.activeDoc.pages.length - 1;
    await saveDoc(state.activeDoc);
    renderEditor();
    showToast(`تمت إضافة ${newPages.length} صفحة للمستند`, 'success');
  } else {
    const doc = {
      id: generateId('doc'),
      name: list.length === 1 ? list[0].name.replace(/\.[^.]+$/, '') || defaultDocName() : defaultDocName(),
      createdAt: Date.now(),
      updatedAt: Date.now(),
      pages: newPages
    };
    await saveDoc(doc);
    state.activeDoc = doc;
    state.activePageIndex = 0;
    showView('document');
    renderEditor();
    showToast('تم اكتشاف الحواف وتحسين المستند تلقائياً', 'success');
  }
}

async function loadDemoDocument() {
  showToast('جاري تجهيز فاتورة نموذجية مائلة لاختبار القص التلقائي...', 'info', 2000);
  const rawUrl = createSampleDocumentDataUrl();
  const page = await buildPageFromSource(rawUrl, { filter: 'magic' });
  const doc = {
    id: generateId('doc'),
    name: 'فاتورة مبيعات — نموذج تجريبي',
    createdAt: Date.now(),
    updatedAt: Date.now(),
    pages: [page]
  };
  await saveDoc(doc);
  state.activeDoc = doc;
  state.activePageIndex = 0;
  showView('document');
  renderEditor();
  showToast('تم اكتشاف زوايا الورقة وفردها بفلتر سحري ✨', 'success');
}

// ---------------- Camera View ----------------
async function openCamera(mode = 'new') {
  state.camTargetMode = mode;
  state.capturedPages = [];
  updateCamShotBadge();
  $('#camera-fallback').classList.add('hidden');
  $('#camera-guide').classList.remove('hidden');
  $('#btn-shutter').disabled = false;
  showView('camera');
  await startCameraStream();
}

async function startCameraStream() {
  stopCameraStream();
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    $('#camera-fallback').classList.remove('hidden');
    $('#camera-guide').classList.add('hidden');
    $('#btn-shutter').disabled = true;
    $('#btn-cam-torch').classList.add('hidden');
    return;
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: {
        facingMode: { ideal: state.camFacing },
        width: { ideal: 1920 },
        height: { ideal: 1080 }
      },
      audio: false
    });
    state.camStream = stream;
    const video = $('#camera-video');
    video.srcObject = stream;
    await video.play();
    $('#camera-fallback').classList.add('hidden');
    $('#camera-guide').classList.remove('hidden');
    $('#btn-shutter').disabled = false;

    // Check torch capability
    const track = stream.getVideoTracks()[0];
    const caps = track.getCapabilities ? track.getCapabilities() : {};
    $('#btn-cam-torch').classList.toggle('hidden', !caps.torch);
  } catch {
    $('#camera-fallback').classList.remove('hidden');
    $('#camera-guide').classList.add('hidden');
    $('#btn-shutter').disabled = true;
    $('#btn-cam-torch').classList.add('hidden');
  }
}

function stopCameraStream() {
  if (state.camStream) {
    state.camStream.getTracks().forEach((t) => t.stop());
    state.camStream = null;
  }
  const video = $('#camera-video');
  if (video) video.srcObject = null;
  state.camTorch = false;
}

function updateCamShotBadge() {
  const n = state.capturedPages.length;
  $('#btn-cam-done').classList.toggle('hidden', n === 0);
  $('#btn-cam-done-spacer').classList.toggle('hidden', n > 0);
  if (n > 0) {
    $('#cam-shot-count').textContent = String(n);
    $('#cam-last-thumb').src = state.capturedPages[n - 1].previewDataUrl;
    $('#cam-status').textContent = `تم التقاط ${n} ${n === 1 ? 'صفحة' : 'صفحات'} — اضغط الصورة للمتابعة`;
  } else {
    $('#cam-status').textContent = 'وجّه الورقة داخل الإطار';
  }
}

async function captureFrame() {
  const video = $('#camera-video');
  if (!video || !video.videoWidth) return;
  const c = document.createElement('canvas');
  c.width = video.videoWidth;
  c.height = video.videoHeight;
  c.getContext('2d').drawImage(video, 0, 0);
  const dataUrl = c.toDataURL('image/jpeg', 0.92);

  // Brief shutter flash feedback
  video.style.opacity = '0.35';
  setTimeout(() => { video.style.opacity = '1'; }, 120);

  const page = await buildPageFromSource(dataUrl);
  state.capturedPages.push(page);
  updateCamShotBadge();
  showToast(`تم التقاط صفحة ${state.capturedPages.length}`, 'success', 1400);
}

async function finishCameraSession() {
  stopCameraStream();
  if (!state.capturedPages.length) {
    if (state.camTargetMode === 'append' && state.activeDoc) {
      showView('document');
    } else {
      showView('library');
      refreshLibrary();
    }
    return;
  }

  if (state.camTargetMode === 'append' && state.activeDoc) {
    state.activeDoc.pages.push(...state.capturedPages);
    state.activePageIndex = state.activeDoc.pages.length - 1;
    await saveDoc(state.activeDoc);
    showView('document');
    renderEditor();
  } else {
    const doc = {
      id: generateId('doc'),
      name: defaultDocName(),
      createdAt: Date.now(),
      updatedAt: Date.now(),
      pages: state.capturedPages
    };
    await saveDoc(doc);
    state.activeDoc = doc;
    state.activePageIndex = 0;
    showView('document');
    renderEditor();
  }
  state.capturedPages = [];
}

// ---------------- Document Editor ----------------
async function openDocument(docId) {
  const doc = state.docs.find((d) => d.id === docId);
  if (!doc) return;
  state.activeDoc = doc;
  state.activePageIndex = 0;
  showView('document');
  renderEditor();
}

function getActivePage() {
  if (!state.activeDoc || !state.activeDoc.pages.length) return null;
  if (state.activePageIndex >= state.activeDoc.pages.length) {
    state.activePageIndex = state.activeDoc.pages.length - 1;
  }
  return state.activeDoc.pages[state.activePageIndex];
}

function renderEditor() {
  const doc = state.activeDoc;
  if (!doc) return;
  const page = getActivePage();
  if (!page) {
    showView('library');
    refreshLibrary();
    return;
  }

  $('#editor-doc-name').value = doc.name;
  $('#editor-preview-img').src = page.previewDataUrl || page.rawDataUrl;
  $('#stage-page-pill').textContent = `صفحة ${state.activePageIndex + 1} من ${doc.pages.length}`;
  $('#strip-count').textContent = String(doc.pages.length);

  // Pages Strip
  const strip = $('#pages-strip');
  strip.innerHTML = '';
  doc.pages.forEach((p, idx) => {
    const item = document.createElement('button');
    item.type = 'button';
    item.className = `page-thumb-item ${idx === state.activePageIndex ? 'active' : ''}`;
    item.innerHTML = `<img src="${p.previewDataUrl || p.rawDataUrl}" alt="صفحة ${idx + 1}" /><span class="page-num">${idx + 1}</span>`;
    item.addEventListener('click', () => {
      state.activePageIndex = idx;
      renderEditor();
    });
    strip.appendChild(item);
  });

  const addTile = document.createElement('button');
  addTile.type = 'button';
  addTile.className = 'page-add-tile';
  addTile.innerHTML = `<span style="font-size:1.3rem;line-height:1;">+</span><span>صفحة</span>`;
  addTile.addEventListener('click', () => $('#file-add-pages').click());
  strip.appendChild(addTile);

  // Order buttons
  $('#btn-page-prev').disabled = state.activePageIndex === 0;
  $('#btn-page-next').disabled = state.activePageIndex === doc.pages.length - 1;

  // Sync Filter controls
  $$('.filter-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.filter === (page.filter || 'magic'));
  });
  $('#rng-brightness').value = page.brightness || 0;
  $('#val-brightness').textContent = String(page.brightness || 0);
  $('#rng-contrast').value = page.contrast ?? 10;
  $('#val-contrast').textContent = String(page.contrast ?? 10);

  // Sync Signature controls
  const hasSig = !!(page.signature && page.signature.dataUrl);
  $('#sig-controls').classList.toggle('hidden', !hasSig);
  if (hasSig) {
    const pct = Math.round((page.signature.width || 0.28) * 100);
    $('#rng-sig-size').value = pct;
    $('#val-sig-size').textContent = `${pct}%`;
  }

  // Sync Watermark controls
  $('#inp-watermark').value = page.watermark || '';
  const wmPct = Math.round((page.watermarkOpacity ?? 0.16) * 100);
  $('#rng-wm-opacity').value = wmPct;
  $('#val-wm-opacity').textContent = `${wmPct}%`;
}

async function rerenderActivePage(showSpinner = true) {
  const page = getActivePage();
  if (!page || !state.activeDoc) return;
  if (showSpinner) $('#stage-busy').classList.remove('hidden');
  try {
    const res = await renderProcessedPage(page, { maxDim: 1200, quality: 0.85 });
    page.previewDataUrl = res.dataUrl;
    await saveDoc(state.activeDoc);
    renderEditor();
  } finally {
    $('#stage-busy').classList.add('hidden');
  }
}

function scheduleRerender() {
  clearTimeout(state.renderTimer);
  state.renderTimer = setTimeout(() => rerenderActivePage(false), 120);
}

// ---------------- Tool Tabs ----------------
function initToolTabs() {
  $$('.tool-tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      const target = tab.dataset.tab;
      $$('.tool-tab').forEach((t) => t.classList.toggle('active', t === tab));
      ['filter', 'crop', 'sign', 'watermark'].forEach((name) => {
        $(`#tab-${name}`).classList.toggle('hidden', name !== target);
      });
    });
  });
}

// ---------------- Perspective Cropper ----------------
async function openCropper() {
  const page = getActivePage();
  if (!page) return;
  state.cropImg = await loadImage(page.rawDataUrl);
  state.cropCorners = (page.corners || defaultCorners()).map((p) => ({ x: p.x, y: p.y }));
  $('#modal-crop').classList.remove('hidden');
  requestAnimationFrame(drawCropCanvas);
}

function drawCropCanvas() {
  const canvas = $('#crop-canvas');
  const img = state.cropImg;
  if (!img) return;
  const wrap = canvas.parentElement;
  const maxW = Math.max(260, wrap.clientWidth - 4);
  const maxH = Math.max(260, Math.min(window.innerHeight * 0.6, 540));
  const scale = Math.min(maxW / img.width, maxH / img.height);
  const drawW = Math.round(img.width * scale);
  const drawH = Math.round(img.height * scale);

  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = drawW * dpr;
  canvas.height = drawH * dpr;
  canvas.style.width = `${drawW}px`;
  canvas.style.height = `${drawH}px`;

  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  state.cropRect = { x: 0, y: 0, w: drawW, h: drawH };

  ctx.drawImage(img, 0, 0, drawW, drawH);

  // Dim outside quad
  const pts = state.cropCorners.map((p) => ({ x: p.x * drawW, y: p.y * drawH }));
  ctx.save();
  ctx.fillStyle = 'rgba(7, 12, 18, 0.54)';
  ctx.beginPath();
  ctx.rect(0, 0, drawW, drawH);
  ctx.moveTo(pts[0].x, pts[0].y);
  ctx.lineTo(pts[3].x, pts[3].y);
  ctx.lineTo(pts[2].x, pts[2].y);
  ctx.lineTo(pts[1].x, pts[1].y);
  ctx.closePath();
  ctx.fill('evenodd');
  ctx.restore();

  // Polygon stroke
  ctx.save();
  ctx.strokeStyle = '#2dd4bf';
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y);
  pts.slice(1).forEach((p) => ctx.lineTo(p.x, p.y));
  ctx.closePath();
  ctx.stroke();

  // Edge midpoint hints
  ctx.strokeStyle = 'rgba(45, 212, 191, 0.35)';
  ctx.lineWidth = 1;
  ctx.setLineDash([5, 5]);
  for (let t = 1; t <= 2; t++) {
    const f = t / 3;
    ctx.beginPath();
    ctx.moveTo(pts[0].x + (pts[1].x - pts[0].x) * f, pts[0].y + (pts[1].y - pts[0].y) * f);
    ctx.lineTo(pts[3].x + (pts[2].x - pts[3].x) * f, pts[3].y + (pts[2].y - pts[3].y) * f);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(pts[0].x + (pts[3].x - pts[0].x) * f, pts[0].y + (pts[3].y - pts[0].y) * f);
    ctx.lineTo(pts[1].x + (pts[2].x - pts[1].x) * f, pts[1].y + (pts[2].y - pts[1].y) * f);
    ctx.stroke();
  }
  ctx.restore();

  // Corner handles
  pts.forEach((p, idx) => {
    const active = idx === state.cropDragIdx;
    ctx.save();
    ctx.beginPath();
    ctx.arc(p.x, p.y, active ? 16 : 12, 0, Math.PI * 2);
    ctx.fillStyle = active ? 'rgba(20, 184, 166, 0.38)' : 'rgba(13, 148, 136, 0.25)';
    ctx.fill();

    ctx.beginPath();
    ctx.arc(p.x, p.y, active ? 9 : 7.5, 0, Math.PI * 2);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.lineWidth = 3;
    ctx.strokeStyle = '#0d9488';
    ctx.stroke();
    ctx.restore();
  });
}

function getCanvasPointer(canvas, e) {
  const rect = canvas.getBoundingClientRect();
  return {
    x: (e.clientX - rect.left) / rect.width,
    y: (e.clientY - rect.top) / rect.height
  };
}

function initCropperEvents() {
  const canvas = $('#crop-canvas');
  canvas.addEventListener('pointerdown', (e) => {
    const pt = getCanvasPointer(canvas, e);
    let best = -1;
    let bestDist = 0.095;
    state.cropCorners.forEach((c, i) => {
      const d = Math.hypot(c.x - pt.x, c.y - pt.y);
      if (d < bestDist) {
        bestDist = d;
        best = i;
      }
    });
    if (best !== -1) {
      state.cropDragIdx = best;
      canvas.setPointerCapture(e.pointerId);
      drawCropCanvas();
    }
  });

  canvas.addEventListener('pointermove', (e) => {
    if (state.cropDragIdx === -1) return;
    const pt = getCanvasPointer(canvas, e);
    state.cropCorners[state.cropDragIdx] = {
      x: Math.max(0.01, Math.min(0.99, pt.x)),
      y: Math.max(0.01, Math.min(0.99, pt.y))
    };
    drawCropCanvas();
  });

  const endDrag = () => {
    if (state.cropDragIdx !== -1) {
      state.cropDragIdx = -1;
      drawCropCanvas();
    }
  };
  canvas.addEventListener('pointerup', endDrag);
  canvas.addEventListener('pointercancel', endDrag);

  $('#btn-crop-close').addEventListener('click', () => $('#modal-crop').classList.add('hidden'));
  $('#btn-crop-reset').addEventListener('click', () => {
    state.cropCorners = [
      { x: 0.01, y: 0.01 },
      { x: 0.99, y: 0.01 },
      { x: 0.99, y: 0.99 },
      { x: 0.01, y: 0.99 }
    ];
    drawCropCanvas();
  });
  $('#btn-crop-auto').addEventListener('click', () => {
    if (!state.cropImg) return;
    const c = document.createElement('canvas');
    c.width = state.cropImg.width;
    c.height = state.cropImg.height;
    c.getContext('2d').drawImage(state.cropImg, 0, 0);
    state.cropCorners = detectDocumentCorners(c);
    drawCropCanvas();
    showToast('تم إعادة اكتشاف الحواف', 'success', 1600);
  });
  $('#btn-crop-apply').addEventListener('click', async () => {
    const page = getActivePage();
    if (!page) return;
    page.corners = state.cropCorners.map((p) => ({ x: p.x, y: p.y }));
    $('#modal-crop').classList.add('hidden');
    await rerenderActivePage(true);
    showToast('تم قص وفرد الورقة بنجاح', 'success');
  });
}

// ---------------- Signature Pad ----------------
function initSignaturePad() {
  const canvas = $('#sig-canvas');
  const ctx = canvas.getContext('2d');

  function clearPad() {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    state.sigHasStroke = false;
  }

  function getSigPt(e) {
    const rect = canvas.getBoundingClientRect();
    return {
      x: ((e.clientX - rect.left) / rect.width) * canvas.width,
      y: ((e.clientY - rect.top) / rect.height) * canvas.height
    };
  }

  canvas.addEventListener('pointerdown', (e) => {
    state.sigDrawing = true;
    state.sigHasStroke = true;
    state.sigLastPt = getSigPt(e);
    canvas.setPointerCapture(e.pointerId);
    ctx.strokeStyle = state.sigColor;
    ctx.lineWidth = 3.5;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(state.sigLastPt.x, state.sigLastPt.y);
    ctx.lineTo(state.sigLastPt.x + 0.5, state.sigLastPt.y + 0.5);
    ctx.stroke();
  });

  canvas.addEventListener('pointermove', (e) => {
    if (!state.sigDrawing) return;
    const pt = getSigPt(e);
    const midX = (state.sigLastPt.x + pt.x) / 2;
    const midY = (state.sigLastPt.y + pt.y) / 2;
    ctx.strokeStyle = state.sigColor;
    ctx.beginPath();
    ctx.moveTo(state.sigLastPt.x, state.sigLastPt.y);
    ctx.quadraticCurveTo(state.sigLastPt.x, state.sigLastPt.y, midX, midY);
    ctx.stroke();
    state.sigLastPt = pt;
  });

  const endSig = () => { state.sigDrawing = false; };
  canvas.addEventListener('pointerup', endSig);
  canvas.addEventListener('pointercancel', endSig);

  $$('[data-sig-color]').forEach((dot) => {
    dot.addEventListener('click', () => {
      state.sigColor = dot.dataset.sigColor;
      $$('[data-sig-color]').forEach((d) => d.classList.toggle('active', d === dot));
    });
  });

  $('#btn-open-sig').addEventListener('click', () => {
    clearPad();
    $('#modal-sig').classList.remove('hidden');
  });
  $('#btn-sig-clear').addEventListener('click', clearPad);
  $('#btn-sig-close').addEventListener('click', () => $('#modal-sig').classList.add('hidden'));
  $('#btn-sig-cancel').addEventListener('click', () => $('#modal-sig').classList.add('hidden'));

  $('#btn-sig-save').addEventListener('click', async () => {
    if (!state.sigHasStroke) {
      showToast('ارسم توقيعك أولاً داخل المربع', 'error');
      return;
    }
    const page = getActivePage();
    if (!page) return;
    const dataUrl = canvas.toDataURL('image/png');
    page.signature = {
      dataUrl,
      x: 0.72,
      y: 0.84,
      width: 0.28
    };
    $('#modal-sig').classList.add('hidden');
    await rerenderActivePage(true);
    showToast('تم إضافة التوقيع للمستند', 'success');
  });

  $$('[data-sig-pos]').forEach((chip) => {
    chip.addEventListener('click', async () => {
      const page = getActivePage();
      if (!page || !page.signature) return;
      const pos = chip.dataset.sigPos;
      if (pos === 'bottom-left') { page.signature.x = 0.24; page.signature.y = 0.85; }
      else if (pos === 'bottom-center') { page.signature.x = 0.5; page.signature.y = 0.85; }
      else { page.signature.x = 0.76; page.signature.y = 0.85; }
      await rerenderActivePage(false);
    });
  });

  $('#rng-sig-size').addEventListener('input', (e) => {
    const page = getActivePage();
    if (!page || !page.signature) return;
    const pct = Number(e.target.value);
    $('#val-sig-size').textContent = `${pct}%`;
    page.signature.width = pct / 100;
    scheduleRerender();
  });

  $('#btn-remove-sig').addEventListener('click', async () => {
    const page = getActivePage();
    if (!page) return;
    page.signature = null;
    await rerenderActivePage(false);
    showToast('تمت إزالة التوقيع', 'info');
  });
}

// ---------------- Export PDF & WhatsApp ----------------
async function buildExportPdf() {
  const doc = state.exportDocRef;
  if (!doc || !doc.pages.length) return null;

  const qualityMode = $('#exp-quality').value;
  const pageSize = $('#exp-pagesize').value;
  const maxDim = qualityMode === 'high' ? 1650 : qualityMode === 'low' ? 950 : 1280;
  const jpegQ = qualityMode === 'high' ? 0.92 : qualityMode === 'low' ? 0.62 : 0.78;

  $('#exp-summary-pages').textContent = 'جاري تجهيز ملف PDF...';
  $('#exp-summary-size').textContent = '...';

  const jpegs = [];
  for (const page of doc.pages) {
    const rendered = await renderProcessedPage(page, { maxDim, quality: jpegQ });
    jpegs.push(rendered.dataUrl);
  }
  const title = $('#exp-filename').value.trim() || doc.name;
  const blob = buildPdfBlob(jpegs, { title, pageSize });
  state.cachedPdfBlob = blob;

  const n = doc.pages.length;
  $('#exp-summary-pages').textContent = n === 1 ? 'صفحة واحدة جاهزة' : `${n} صفحات مدمجة في PDF واحد`;
  $('#exp-summary-size').textContent = formatBytes(blob.size);
  return blob;
}

async function openExportModal(doc) {
  state.exportDocRef = doc || state.activeDoc;
  if (!state.exportDocRef) return;
  $('#exp-filename').value = state.exportDocRef.name;
  $('#exp-caption').value = `مرفق مستند: ${state.exportDocRef.name}`;
  state.cachedPdfBlob = null;
  $('#modal-export').classList.remove('hidden');
  await buildExportPdf();
}

function initExportModal() {
  $('#btn-export-close').addEventListener('click', () => $('#modal-export').classList.add('hidden'));
  $('#exp-pagesize').addEventListener('change', () => buildExportPdf());
  $('#exp-quality').addEventListener('change', () => buildExportPdf());

  $('#btn-export-download').addEventListener('click', async () => {
    const blob = state.cachedPdfBlob || (await buildExportPdf());
    if (!blob) return;
    const filename = sanitizeFileName($('#exp-filename').value.trim() || state.exportDocRef?.name);
    downloadBlob(blob, filename);
    showToast(`تم تحميل ${filename}`, 'success');
  });

  $('#btn-export-preview').addEventListener('click', async () => {
    const blob = state.cachedPdfBlob || (await buildExportPdf());
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    window.open(url, '_blank', 'noopener');
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  });

  $('#btn-export-whatsapp').addEventListener('click', async () => {
    const blob = state.cachedPdfBlob || (await buildExportPdf());
    if (!blob) return;
    const name = $('#exp-filename').value.trim() || state.exportDocRef?.name || 'مستند';
    const caption = $('#exp-caption').value.trim();
    const res = await sharePdfToWhatsApp(blob, name, caption);
    if (res.mode === 'native_share') {
      showToast('تم فتح قائمة المشاركة — اختر واتساب لإرسال PDF', 'success', 3200);
    } else if (res.mode === 'downloaded_fallback') {
      showToast(`تم تحميل ${res.filename} — أرفقه الآن في واتساب`, 'success', 3500);
      if (res.whatsappUrl) {
        window.open(res.whatsappUrl, '_blank', 'noopener');
      }
    }
  });
}

// ---------------- Event Binding ----------------
function bindEvents() {
  // Library actions
  $('#search-input').addEventListener('input', (e) => {
    state.searchQuery = e.target.value;
    renderLibrary();
  });

  const openGallery = () => $('#file-gallery').click();
  $('#btn-empty-camera').addEventListener('click', () => openCamera('new'));
  $('#btn-fab-camera').addEventListener('click', () => openCamera('new'));
  $('#btn-empty-gallery').addEventListener('click', openGallery);
  $('#btn-fab-gallery').addEventListener('click', openGallery);
  $('#btn-empty-demo').addEventListener('click', loadDemoDocument);
  $('#btn-demo-top').addEventListener('click', loadDemoDocument);

  $('#file-gallery').addEventListener('change', async (e) => {
    await importFiles(e.target.files, 'new');
    e.target.value = '';
  });
  $('#file-native-cam').addEventListener('change', async (e) => {
    stopCameraStream();
    await importFiles(e.target.files, state.camTargetMode);
    e.target.value = '';
  });
  $('#file-add-pages').addEventListener('change', async (e) => {
    await importFiles(e.target.files, 'append');
    e.target.value = '';
  });

  // Camera actions
  $('#btn-cam-close').addEventListener('click', () => {
    stopCameraStream();
    if (state.camTargetMode === 'append' && state.activeDoc) showView('document');
    else {
      showView('library');
      refreshLibrary();
    }
  });
  $('#btn-cam-switch').addEventListener('click', async () => {
    state.camFacing = state.camFacing === 'environment' ? 'user' : 'environment';
    await startCameraStream();
  });
  $('#btn-cam-torch').addEventListener('click', async () => {
    if (!state.camStream) return;
    const track = state.camStream.getVideoTracks()[0];
    state.camTorch = !state.camTorch;
    try {
      await track.applyConstraints({ advanced: [{ torch: state.camTorch }] });
      $('#btn-cam-torch').style.background = state.camTorch ? '#0d9488' : '';
    } catch {
      showToast('الفلاش غير مدعوم على هذا الجهاز', 'info');
    }
  });
  $('#btn-cam-gallery').addEventListener('click', () => {
    stopCameraStream();
    if (state.camTargetMode === 'append') $('#file-add-pages').click();
    else $('#file-gallery').click();
  });
  $('#btn-cam-native-pick').addEventListener('click', () => $('#file-native-cam').click());
  $('#btn-cam-demo-pick').addEventListener('click', () => {
    stopCameraStream();
    loadDemoDocument();
  });
  $('#btn-shutter').addEventListener('click', captureFrame);
  $('#btn-cam-done').addEventListener('click', finishCameraSession);

  // Editor header
  $('#btn-back-lib').addEventListener('click', async () => {
    showView('library');
    await refreshLibrary();
  });
  $('#editor-doc-name').addEventListener('input', (e) => {
    if (!state.activeDoc) return;
    state.activeDoc.name = e.target.value;
    clearTimeout(state._nameTimer);
    state._nameTimer = setTimeout(() => saveDoc(state.activeDoc), 300);
  });
  $('#btn-open-export').addEventListener('click', () => openExportModal(state.activeDoc));
  $('#btn-panel-share').addEventListener('click', () => openExportModal(state.activeDoc));

  // Page strip actions
  $('#btn-add-camera').addEventListener('click', () => openCamera('append'));
  $('#btn-add-gallery').addEventListener('click', () => $('#file-add-pages').click());

  $('#btn-page-prev').addEventListener('click', async () => {
    if (!state.activeDoc || state.activePageIndex <= 0) return;
    const i = state.activePageIndex;
    const pages = state.activeDoc.pages;
    [pages[i - 1], pages[i]] = [pages[i], pages[i - 1]];
    state.activePageIndex = i - 1;
    await saveDoc(state.activeDoc);
    renderEditor();
  });

  $('#btn-page-next').addEventListener('click', async () => {
    if (!state.activeDoc || state.activePageIndex >= state.activeDoc.pages.length - 1) return;
    const i = state.activePageIndex;
    const pages = state.activeDoc.pages;
    [pages[i], pages[i + 1]] = [pages[i + 1], pages[i]];
    state.activePageIndex = i + 1;
    await saveDoc(state.activeDoc);
    renderEditor();
  });

  $('#btn-page-rotate').addEventListener('click', async () => {
    const page = getActivePage();
    if (!page) return;
    page.rotation = ((page.rotation || 0) + 90) % 360;
    await rerenderActivePage(true);
  });

  $('#btn-page-delete').addEventListener('click', async () => {
    if (!state.activeDoc) return;
    if (state.activeDoc.pages.length === 1) {
      if (confirm('هذه هي الصفحة الوحيدة. هل تريد حذف المستند بالكامل؟')) {
        await deleteDoc(state.activeDoc.id);
        state.activeDoc = null;
        showView('library');
        await refreshLibrary();
      }
      return;
    }
    state.activeDoc.pages.splice(state.activePageIndex, 1);
    state.activePageIndex = Math.max(0, state.activePageIndex - 1);
    await saveDoc(state.activeDoc);
    renderEditor();
    showToast('تم حذف الصفحة', 'info');
  });

  // Filters
  $$('.filter-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const page = getActivePage();
      if (!page) return;
      page.filter = btn.dataset.filter;
      await rerenderActivePage(true);
    });
  });

  $('#rng-brightness').addEventListener('input', (e) => {
    const page = getActivePage();
    if (!page) return;
    page.brightness = Number(e.target.value);
    $('#val-brightness').textContent = String(page.brightness);
    scheduleRerender();
  });

  $('#rng-contrast').addEventListener('input', (e) => {
    const page = getActivePage();
    if (!page) return;
    page.contrast = Number(e.target.value);
    $('#val-contrast').textContent = String(page.contrast);
    scheduleRerender();
  });

  $('#btn-reset-filter').addEventListener('click', async () => {
    const page = getActivePage();
    if (!page) return;
    page.filter = 'magic';
    page.brightness = 0;
    page.contrast = 10;
    await rerenderActivePage(true);
    showToast('تمت إعادة ضبط الإضاءة والفلتر', 'info');
  });

  $('#btn-apply-filter-all').addEventListener('click', async () => {
    const page = getActivePage();
    if (!page || !state.activeDoc) return;
    $('#stage-busy').classList.remove('hidden');
    try {
      for (const p of state.activeDoc.pages) {
        p.filter = page.filter;
        p.brightness = page.brightness;
        p.contrast = page.contrast;
        const r = await renderProcessedPage(p, { maxDim: 1200, quality: 0.85 });
        p.previewDataUrl = r.dataUrl;
      }
      await saveDoc(state.activeDoc);
      renderEditor();
      showToast('تم تطبيق الفلتر على كل الصفحات', 'success');
    } finally {
      $('#stage-busy').classList.add('hidden');
    }
  });

  // Crop tab buttons
  $('#btn-open-cropper').addEventListener('click', openCropper);
  $('#btn-auto-detect').addEventListener('click', async () => {
    const page = getActivePage();
    if (!page) return;
    const img = await loadImage(page.rawDataUrl);
    const c = document.createElement('canvas');
    c.width = img.width;
    c.height = img.height;
    c.getContext('2d').drawImage(img, 0, 0);
    page.corners = detectDocumentCorners(c);
    await rerenderActivePage(true);
    showToast('تم إعادة اكتشاف الحواف تلقائياً', 'success');
  });
  $('#btn-crop-full').addEventListener('click', async () => {
    const page = getActivePage();
    if (!page) return;
    page.corners = [
      { x: 0.01, y: 0.01 },
      { x: 0.99, y: 0.01 },
      { x: 0.99, y: 0.99 },
      { x: 0.01, y: 0.99 }
    ];
    await rerenderActivePage(true);
    showToast('تم عرض الصورة كاملة بدون قص', 'info');
  });

  // Watermark
  $('#inp-watermark').addEventListener('input', (e) => {
    const page = getActivePage();
    if (!page) return;
    page.watermark = e.target.value;
    scheduleRerender();
  });
  $$('[data-wm]').forEach((chip) => {
    chip.addEventListener('click', async () => {
      const page = getActivePage();
      if (!page) return;
      page.watermark = chip.dataset.wm;
      $('#inp-watermark').value = page.watermark;
      await rerenderActivePage(false);
    });
  });
  $('#rng-wm-opacity').addEventListener('input', (e) => {
    const page = getActivePage();
    if (!page) return;
    const pct = Number(e.target.value);
    $('#val-wm-opacity').textContent = `${pct}%`;
    page.watermarkOpacity = pct / 100;
    scheduleRerender();
  });
  $('#btn-apply-wm-all').addEventListener('click', async () => {
    const page = getActivePage();
    if (!page || !state.activeDoc) return;
    $('#stage-busy').classList.remove('hidden');
    try {
      for (const p of state.activeDoc.pages) {
        p.watermark = page.watermark;
        p.watermarkOpacity = page.watermarkOpacity;
        const r = await renderProcessedPage(p, { maxDim: 1200, quality: 0.85 });
        p.previewDataUrl = r.dataUrl;
      }
      await saveDoc(state.activeDoc);
      renderEditor();
      showToast('تم تطبيق العلامة المائية على كل الصفحات', 'success');
    } finally {
      $('#stage-busy').classList.add('hidden');
    }
  });

  // Handle URL shortcut action (?action=camera or ?action=import)
  const params = new URLSearchParams(location.search);
  const action = params.get('action');
  if (action === 'camera') setTimeout(() => openCamera('new'), 150);
  else if (action === 'import') setTimeout(() => $('#file-gallery').click(), 150);
}

// ---------------- Boot ----------------
async function init() {
  initTheme();
  initPWA();
  initToolTabs();
  initCropperEvents();
  initSignaturePad();
  initExportModal();
  bindEvents();
  await refreshLibrary();
}

init();
