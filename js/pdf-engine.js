/**
 * Pure zero-dependency PDF 1.4 binary generator for Waraqa Scan.
 * Embeds JPEG images directly via DCTDecode XObjects (100% offline, instant, no CDN needed).
 */

function dataUrlToBytes(dataUrl) {
  const base64 = dataUrl.split(',')[1];
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function getJpegInfo(bytes) {
  let i = 2; // Skip SOI (FF D8)
  while (i < bytes.length - 9) {
    if (bytes[i] !== 0xff) {
      i++;
      continue;
    }
    const marker = bytes[i + 1];
    // SOF0, SOF1, SOF2 markers contain image dimensions and component count
    if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
      const height = (bytes[i + 5] << 8) | bytes[i + 6];
      const width = (bytes[i + 7] << 8) | bytes[i + 8];
      const components = bytes[i + 9];
      return { width, height, components };
    }
    if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) {
      i += 2;
    } else {
      const len = (bytes[i + 2] << 8) | bytes[i + 3];
      i += 2 + len;
    }
  }
  return { width: 1200, height: 1600, components: 3 };
}

function sanitizePdfAscii(text) {
  return (text || 'Waraqa Document').replace(/[^\x20-\x7E]/g, '').replace(/[()\\]/g, '') || 'Waraqa Document';
}

function encodePdfUtf16Hex(str) {
  let hex = 'FEFF';
  for (let i = 0; i < str.length; i++) {
    hex += str.charCodeAt(i).toString(16).toUpperCase().padStart(4, '0');
  }
  return `<${hex}>`;
}

/**
 * Generates a real multi-page PDF Blob from JPEG data URLs.
 * @param {string[]} jpegDataUrls - Ordered list of JPEG data URLs
 * @param {Object} options - { title, pageSize: 'a4' | 'letter' | 'fit' }
 * @returns {Blob}
 */
export function buildPdfBlob(jpegDataUrls, options = {}) {
  const title = options.title || 'مستند ممسوح';
  const pageSizeMode = options.pageSize || 'a4';
  const enc = new TextEncoder();

  const chunks = [];
  const offsets = [0]; // 1-indexed PDF object offsets
  let cursor = 0;

  function pushBytes(arr) {
    chunks.push(arr);
    cursor += arr.length;
  }

  function pushText(str) {
    pushBytes(enc.encode(str));
  }

  function startObj(id) {
    offsets[id] = cursor;
    pushText(`${id} 0 obj\n`);
  }

  function endObj() {
    pushText('\nendobj\n');
  }

  // PDF 1.4 Header with binary comment marker
  pushBytes(new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a, 0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));

  // Object allocation:
  // 1 = Catalog
  // 2 = Pages
  // 3 = Info
  // For each page i (0..n-1):
  //   imgId = 4 + i * 3
  //   contentId = 5 + i * 3
  //   pageId = 6 + i * 3
  const pageObjIds = [];
  const n = jpegDataUrls.length;
  for (let i = 0; i < n; i++) {
    pageObjIds.push(6 + i * 3);
  }

  // Catalog (1)
  startObj(1);
  pushText('<< /Type /Catalog /Pages 2 0 R >>');
  endObj();

  // Pages (2)
  startObj(2);
  pushText(`<< /Type /Pages /Kids [${pageObjIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${n} >>`);
  endObj();

  // Info (3)
  const now = new Date();
  const pdfDate = `D:${now.getUTCFullYear()}${String(now.getUTCMonth() + 1).padStart(2, '0')}${String(now.getUTCDate()).padStart(2, '0')}${String(now.getUTCHours()).padStart(2, '0')}${String(now.getUTCMinutes()).padStart(2, '0')}${String(now.getUTCSeconds()).padStart(2, '0')}Z`;
  startObj(3);
  pushText(`<< /Title ${encodePdfUtf16Hex(title)} /Creator (${sanitizePdfAscii('Waraqa Scan PWA')}) /CreationDate (${pdfDate}) >>`);
  endObj();

  for (let i = 0; i < n; i++) {
    const imgBytes = dataUrlToBytes(jpegDataUrls[i]);
    const info = getJpegInfo(imgBytes);
    const colorSpace = info.components === 1 ? '/DeviceGray' : '/DeviceRGB';
    const imgId = 4 + i * 3;
    const contentId = 5 + i * 3;
    const pageId = 6 + i * 3;

    // Determine page size and image draw rect (pt)
    let pageW, pageH, drawX, drawY, drawW, drawH;
    const isLandscape = info.width > info.height * 1.05;

    if (pageSizeMode === 'fit') {
      const targetMax = 841.89; // A4 long side in pt
      const scale = targetMax / Math.max(info.width, info.height);
      pageW = +(info.width * scale).toFixed(2);
      pageH = +(info.height * scale).toFixed(2);
      drawX = 0;
      drawY = 0;
      drawW = pageW;
      drawH = pageH;
    } else {
      const baseW = pageSizeMode === 'letter' ? 612 : 595.28;
      const baseH = pageSizeMode === 'letter' ? 792 : 841.89;
      pageW = isLandscape ? baseH : baseW;
      pageH = isLandscape ? baseW : baseH;
      const margin = 18;
      const availW = pageW - margin * 2;
      const availH = pageH - margin * 2;
      const scale = Math.min(availW / info.width, availH / info.height);
      drawW = +(info.width * scale).toFixed(2);
      drawH = +(info.height * scale).toFixed(2);
      drawX = +((pageW - drawW) / 2).toFixed(2);
      drawY = +((pageH - drawH) / 2).toFixed(2);
    }

    // Image XObject
    startObj(imgId);
    pushText(
      `<< /Type /XObject /Subtype /Image /Width ${info.width} /Height ${info.height} /ColorSpace ${colorSpace} /BitsPerComponent 8 /Filter /DCTDecode /Length ${imgBytes.length} >>\nstream\n`
    );
    pushBytes(imgBytes);
    pushText('\nendstream');
    endObj();

    // Content Stream
    const contentStream = `q\n${drawW} 0 0 ${drawH} ${drawX} ${drawY} cm\n/Im${i} Do\nQ\n`;
    const contentBytes = enc.encode(contentStream);
    startObj(contentId);
    pushText(`<< /Length ${contentBytes.length} >>\nstream\n`);
    pushBytes(contentBytes);
    pushText('\nendstream');
    endObj();

    // Page Object
    startObj(pageId);
    pushText(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageW} ${pageH}] /Resources << /XObject << /Im${i} ${imgId} 0 R >> >> /Contents ${contentId} 0 R >>`
    );
    endObj();
  }

  // XRef table
  const xrefPos = cursor;
  const totalObjs = offsets.length;
  pushText(`xref\n0 ${totalObjs}\n`);
  pushText('0000000000 65535 f \n');
  for (let id = 1; id < totalObjs; id++) {
    pushText(`${String(offsets[id]).padStart(10, '0')} 00000 n \n`);
  }

  pushText(`trailer\n<< /Size ${totalObjs} /Root 1 0 R /Info 3 0 R >>\nstartxref\n${xrefPos}\n%%EOF`);

  return new Blob(chunks, { type: 'application/pdf' });
}

export function sanitizeFileName(name) {
  const cleaned = (name || 'مستند')
    .trim()
    .replace(/[\\/:*?"<>|]+/g, '-')
    .replace(/\s+/g, '_');
  return cleaned.toLowerCase().endsWith('.pdf') ? cleaned : `${cleaned}.pdf`;
}

export function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    a.remove();
    URL.revokeObjectURL(url);
  }, 800);
}

/**
 * Shares the generated PDF via native Web Share API (sends actual PDF file directly to WhatsApp on mobile!).
 * Falls back cleanly to downloading the PDF + optional WhatsApp chat launcher on desktop.
 */
export async function sharePdfToWhatsApp(blob, rawName, caption = '') {
  const filename = sanitizeFileName(rawName);
  const file = new File([blob], filename, { type: 'application/pdf' });
  const text = caption || `مرفق مستند: ${rawName}`;

  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try {
      await navigator.share({
        title: rawName,
        text,
        files: [file]
      });
      return { mode: 'native_share', filename };
    } catch (err) {
      if (err && err.name === 'AbortError') {
        return { mode: 'cancelled', filename };
      }
    }
  }

  // Fallback: download real PDF file directly so user can send it on WhatsApp Web / Desktop
  downloadBlob(blob, filename);
  return {
    mode: 'downloaded_fallback',
    filename,
    whatsappUrl: `https://wa.me/?text=${encodeURIComponent(text)}`
  };
}

export function formatBytes(bytes) {
  if (!bytes || bytes < 1024) return `${bytes || 0} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}
