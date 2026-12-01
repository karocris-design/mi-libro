/* ==========================================================================
   Armar libro — Browser-native EPUB Parser, Cover/Icon Generator & Publisher
   ========================================================================== */

(() => {
  const GH_CONFIG_KEY = 'mi_libro_gh_config_v1';
  const PREVIEW_DB = 'mi_libro_preview_db';
  const PREVIEW_STORE = 'preview';

  const state = {
    parsed: null,         // { title, shortTitle, author, chapters, wordCount, readingMinutes }
    coverImage: null,     // HTMLImageElement of current cover
    framing: 'contain',   // 'contain' (full cover) | 'cover' (fill square)
    renderedAssets: null, // { coverPngBytes, coverDataUrl, icons: {180,192,512,64}, iconPreviewUrl }
    gh: {
      owner: 'karocris-design',
      repo: 'mi-libro',
      branch: 'main',
      token: ''
    }
  };

  const $ = (id) => document.getElementById(id);

  const els = {
    dropzone: $('dropzone'),
    epubInput: $('epub-input'),
    dropzoneTitle: $('dropzone-title'),
    dropzoneSub: $('dropzone-sub'),
    parseStatus: $('parse-status'),
    stepPreview: $('step-preview'),
    stepPublish: $('step-publish'),
    previewIconImg: $('preview-icon-img'),
    previewIconLabel: $('preview-icon-label'),
    previewCoverImg: $('preview-cover-img'),
    bookStats: $('book-stats'),
    customCoverInput: $('custom-cover-input'),
    inputTitle: $('input-title'),
    inputShort: $('input-short'),
    inputAuthor: $('input-author'),
    inputUsePin: $('input-use-pin'),
    pinFieldWrap: $('pin-field-wrap'),
    inputPin: $('input-pin'),
    btnLocalPreview: $('btn-local-preview'),
    ghConfigDetails: $('gh-config-details'),
    ghConfigSummary: $('gh-config-summary'),
    ghOwner: $('gh-owner'),
    ghRepo: $('gh-repo'),
    ghToken: $('gh-token'),
    btnSaveGh: $('btn-save-gh'),
    ghCheckMsg: $('gh-check-msg'),
    btnPublish: $('btn-publish'),
    btnDownloadZip: $('btn-download-zip'),
    publishProgress: $('publish-progress'),
    publishBarFill: $('publish-bar-fill'),
    publishStatusText: $('publish-status-text'),
    publishDone: $('publish-done'),
    doneOpenLink: $('done-open-link')
  };

  // ---------- Utility Helpers ----------

  function showParseStatus(msg, type = '') {
    els.parseStatus.textContent = msg;
    els.parseStatus.className = `status-box ${type}`.trim();
    els.parseStatus.classList.remove('hidden');
  }

  function suggestShortTitle(title) {
    const clean = (title || 'Mi Libro')
      .split(/[:—–\-|]/)[0]
      .replace(/\s+/g, ' ')
      .trim();
    if (clean.length <= 13) return clean || 'Mi Libro';
    const words = clean.split(' ');
    let out = '';
    for (const w of words) {
      const candidate = out ? `${out} ${w}` : w;
      if (candidate.length <= 13) {
        out = candidate;
      } else {
        break;
      }
    }
    return out || clean.slice(0, 12).trim();
  }

  function resolvePath(basePath, relativePath) {
    if (!relativePath) return '';
    const cleaned = relativePath.split('#')[0].split('?')[0];
    if (cleaned.startsWith('/')) return cleaned.slice(1);
    const baseParts = basePath.split('/');
    baseParts.pop(); // remove filename
    const relParts = cleaned.split('/');
    for (const part of relParts) {
      if (!part || part === '.') continue;
      if (part === '..') baseParts.pop();
      else baseParts.push(part);
    }
    return baseParts.join('/');
  }

  function createZipLookup(zip) {
    const exact = new Map();
    const lower = new Map();
    zip.forEach((relPath, entry) => {
      exact.set(relPath, entry);
      lower.set(relPath.toLowerCase(), entry);
      try {
        const decoded = decodeURIComponent(relPath);
        exact.set(decoded, entry);
        lower.set(decoded.toLowerCase(), entry);
      } catch {}
    });
    return (path) => {
      if (!path) return null;
      const norm = path.replace(/^\/+/, '');
      if (exact.has(norm)) return exact.get(norm);
      if (lower.has(norm.toLowerCase())) return lower.get(norm.toLowerCase());
      try {
        const dec = decodeURIComponent(norm);
        if (exact.has(dec)) return exact.get(dec);
        if (lower.has(dec.toLowerCase())) return lower.get(dec.toLowerCase());
      } catch {}
      return null;
    };
  }

  function uint8ToBase64(bytes) {
    let binary = '';
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
      const sub = bytes.subarray(i, i + chunkSize);
      binary += String.fromCharCode.apply(null, sub);
    }
    return btoa(binary);
  }

  function stringToBase64(str) {
    return uint8ToBase64(new TextEncoder().encode(str));
  }

  function dataUrlToBytes(dataUrl) {
    const b64 = dataUrl.split(',')[1];
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
  }

  function loadImageFromBlob(blob) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(blob);
      const img = new Image();
      img.onload = () => {
        URL.revokeObjectURL(url);
        resolve(img);
      };
      img.onerror = (e) => {
        URL.revokeObjectURL(url);
        reject(e);
      };
      img.src = url;
    });
  }

  function loadImageFromDataUrl(dataUrl) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = reject;
      img.src = dataUrl;
    });
  }

  function escapeXmlAttr(str) {
    return String(str || '').replace(/[&<>"']/g, (m) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[m]));
  }

  function parseXml(text) {
    const doc = new DOMParser().parseFromString(text, 'application/xml');
    if (doc.querySelector('parsererror')) {
      return new DOMParser().parseFromString(text, 'text/html');
    }
    return doc;
  }

  function firstByLocalName(root, localName) {
    const target = localName.toLowerCase();
    const all = root.getElementsByTagName('*');
    for (let i = 0; i < all.length; i++) {
      if ((all[i].localName || all[i].tagName || '').toLowerCase() === target) {
        return all[i];
      }
    }
    return null;
  }

  function allByLocalName(root, localName) {
    const target = localName.toLowerCase();
    const out = [];
    const all = root.getElementsByTagName('*');
    for (let i = 0; i < all.length; i++) {
      if ((all[i].localName || all[i].tagName || '').toLowerCase() === target) {
        out.push(all[i]);
      }
    }
    return out;
  }

  // ---------- Image Optimization for Embedded Chapter Images ----------

  async function compressEmbeddedImage(bytes, mimeType) {
    try {
      const blob = new Blob([bytes], { type: mimeType || 'image/jpeg' });
      const img = await loadImageFromBlob(blob);
      const maxW = 900;
      const scale = img.width > maxW ? maxW / img.width : 1;
      const w = Math.max(1, Math.round(img.width * scale));
      const h = Math.max(1, Math.round(img.height * scale));
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0, w, h);
      const outMime = (mimeType === 'image/png' && bytes.length < 45000) ? 'image/png' : 'image/jpeg';
      return canvas.toDataURL(outMime, 0.82);
    } catch {
      return `data:${mimeType || 'image/jpeg'};base64,${uint8ToBase64(bytes)}`;
    }
  }

  // ---------- Fallback Editorial Typographic Cover ----------

  async function generateTypographicCover(title, author) {
    const W = 640;
    const H = 960;
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d');

    const grad = ctx.createLinearGradient(0, 0, 0, H);
    grad.addColorStop(0, '#1e3531');
    grad.addColorStop(1, '#101f1c');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, W, H);

    // Subtle spine
    const spine = ctx.createLinearGradient(0, 0, 42, 0);
    spine.addColorStop(0, 'rgba(255,255,255,0.14)');
    spine.addColorStop(0.75, 'rgba(0,0,0,0.2)');
    spine.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = spine;
    ctx.fillRect(0, 0, 42, H);

    // Gold frame
    ctx.strokeStyle = 'rgba(212, 175, 114, 0.55)';
    ctx.lineWidth = 2;
    ctx.strokeRect(68, 60, W - 122, H - 120);

    // Wrap title text nicely
    const cx = 68 + (W - 122) / 2;
    ctx.fillStyle = '#f6efe2';
    ctx.textAlign = 'center';
    ctx.font = 'bold 54px Georgia, "Times New Roman", serif';

    const words = (title || 'Mi Libro').split(/\s+/);
    const lines = [];
    let line = '';
    const maxWidth = W - 200;
    for (const w of words) {
      const test = line ? `${line} ${w}` : w;
      if (ctx.measureText(test).width > maxWidth && line) {
        lines.push(line);
        line = w;
      } else {
        line = test;
      }
    }
    if (line) lines.push(line);
    const displayLines = lines.slice(0, 5);

    const startY = 360 - (displayLines.length * 32);
    displayLines.forEach((l, i) => {
      ctx.fillText(l, cx, startY + i * 68);
    });

    // Gold divider
    ctx.strokeStyle = '#d4af72';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(cx - 56, startY + displayLines.length * 68 + 26);
    ctx.lineTo(cx + 56, startY + displayLines.length * 68 + 26);
    ctx.stroke();

    if (author) {
      ctx.fillStyle = '#d4af72';
      ctx.font = '28px Georgia, "Times New Roman", serif';
      ctx.fillText(author.slice(0, 36), cx, H - 150);
    }

    return loadImageFromDataUrl(canvas.toDataURL('image/png'));
  }

  // ---------- Cover & iPhone Icon Renderer ----------

  function renderRoundedRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r);
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
  }

  function makeSquareIconDataUrl(img, size, framing) {
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');

    if (framing === 'cover') {
      const scale = Math.max(size / img.width, size / img.height);
      const dw = img.width * scale;
      const dh = img.height * scale;
      ctx.drawImage(img, (size - dw) / 2, (size - dh) / 2, dw, dh);
      return canvas.toDataURL('image/png');
    }

    // 'contain': ambient blurred cover backdrop + uncropped miniature book centered
    ctx.save();
    ctx.filter = `blur(${Math.max(8, Math.round(size * 0.06))}px) brightness(0.68) saturate(1.25)`;
    const bgScale = Math.max((size * 1.25) / img.width, (size * 1.25) / img.height);
    const bgW = img.width * bgScale;
    const bgH = img.height * bgScale;
    ctx.drawImage(img, (size - bgW) / 2, (size - bgH) / 2, bgW, bgH);
    ctx.restore();

    // Subtle dark vignette for legibility
    ctx.fillStyle = 'rgba(10, 14, 18, 0.24)';
    ctx.fillRect(0, 0, size, size);

    const maxBox = size * 0.84;
    const ratio = img.width / img.height;
    let bw, bh;
    if (ratio >= 1) {
      bw = maxBox;
      bh = maxBox / ratio;
    } else {
      bh = maxBox;
      bw = maxBox * ratio;
    }
    const bx = (size - bw) / 2;
    const by = (size - bh) / 2;
    const rad = Math.max(2, Math.round(size * 0.028));

    // Soft book drop shadow
    ctx.save();
    ctx.shadowColor = 'rgba(0, 0, 0, 0.55)';
    ctx.shadowBlur = Math.round(size * 0.07);
    ctx.shadowOffsetY = Math.round(size * 0.025);
    ctx.fillStyle = '#111';
    renderRoundedRect(ctx, bx, by, bw, bh, rad);
    ctx.fill();
    ctx.restore();

    // Clipped book cover
    ctx.save();
    renderRoundedRect(ctx, bx, by, bw, bh, rad);
    ctx.clip();
    ctx.drawImage(img, bx, by, bw, bh);

    // Delicate spine sheen on left edge
    const sheen = ctx.createLinearGradient(bx, 0, bx + bw * 0.14, 0);
    sheen.addColorStop(0, 'rgba(255,255,255,0.22)');
    sheen.addColorStop(0.28, 'rgba(0,0,0,0.16)');
    sheen.addColorStop(0.5, 'rgba(255,255,255,0.1)');
    sheen.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = sheen;
    ctx.fillRect(bx, by, bw * 0.14, bh);
    ctx.restore();

    return canvas.toDataURL('image/png');
  }

  function makePortraitCoverDataUrl(img) {
    const maxW = 720;
    const scale = img.width > maxW ? maxW / img.width : 1;
    const w = Math.max(1, Math.round(img.width * scale));
    const h = Math.max(1, Math.round(img.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0, w, h);
    return canvas.toDataURL('image/png');
  }

  function regenerateVisualAssets() {
    if (!state.coverImage) return;
    const coverDataUrl = makePortraitCoverDataUrl(state.coverImage);
    const icon180 = makeSquareIconDataUrl(state.coverImage, 180, state.framing);
    const icon192 = makeSquareIconDataUrl(state.coverImage, 192, state.framing);
    const icon512 = makeSquareIconDataUrl(state.coverImage, 512, state.framing);
    const icon64  = makeSquareIconDataUrl(state.coverImage, 64, state.framing);

    state.renderedAssets = {
      coverDataUrl,
      coverPngBytes: dataUrlToBytes(coverDataUrl),
      iconPreviewUrl: icon180,
      icons: {
        180: dataUrlToBytes(icon180),
        192: dataUrlToBytes(icon192),
        512: dataUrlToBytes(icon512),
        64:  dataUrlToBytes(icon64)
      }
    };

    els.previewIconImg.src = icon180;
    els.previewCoverImg.src = coverDataUrl;
  }

  // ---------- EPUB Parser ----------

  async function sanitizeChapterHtml(rawHtml, chapterPath, lookupZip, manifestByPath) {
    let doc = new DOMParser().parseFromString(rawHtml, 'application/xhtml+xml');
    if (doc.querySelector('parsererror') || !doc.body) {
      doc = new DOMParser().parseFromString(rawHtml, 'text/html');
    }
    const body = doc.body || doc.documentElement;
    if (!body) return { html: '', text: '', imgCount: 0, firstHeading: '' };

    // Remove unwanted/unsafe elements
    body.querySelectorAll('script, style, link, meta, iframe, object, embed, form, input, button, audio, video, noscript').forEach((n) => n.remove());

    // Convert inline italic/bold spans before stripping style attributes
    body.querySelectorAll('[style]').forEach((el) => {
      const st = (el.getAttribute('style') || '').toLowerCase();
      if (/font-style\s*:\s*italic/.test(st) && el.tagName.toLowerCase() === 'span') {
        const em = doc.createElement('em');
        em.innerHTML = el.innerHTML;
        el.replaceWith(em);
        return;
      }
      if (/font-weight\s*:\s*(bold|[6-9]00)/.test(st) && el.tagName.toLowerCase() === 'span') {
        const strong = doc.createElement('strong');
        strong.innerHTML = el.innerHTML;
        el.replaceWith(strong);
      }
    });

    // Convert SVG <image> wrappers (very common in EPUB covers/illustrations) into plain <img>
    const svgs = Array.from(body.querySelectorAll('svg'));
    for (const svg of svgs) {
      const imgNode = svg.querySelector('image');
      if (imgNode) {
        const href = imgNode.getAttribute('href') || imgNode.getAttribute('xlink:href');
        if (href) {
          const img = doc.createElement('img');
          img.setAttribute('src', href);
          svg.replaceWith(img);
          continue;
        }
      }
      svg.remove();
    }

    // Inline chapter images from ZIP
    let imgCount = 0;
    const imgs = Array.from(body.querySelectorAll('img'));
    for (const img of imgs) {
      const src = img.getAttribute('src');
      if (!src || src.startsWith('data:') || src.startsWith('http')) {
        if (src && src.startsWith('data:')) imgCount++;
        continue;
      }
      const imgPath = resolvePath(chapterPath, src);
      const zipEntry = lookupZip(imgPath);
      if (zipEntry) {
        const bytes = await zipEntry.async('uint8array');
        const mime = manifestByPath.get(imgPath.toLowerCase())?.mediaType || guessMime(imgPath);
        const dataUrl = await compressEmbeddedImage(bytes, mime);
        img.setAttribute('src', dataUrl);
        img.setAttribute('loading', 'lazy');
        imgCount++;
      } else {
        img.remove();
      }
    }

    // Clean attributes safely
    const allowedAttrs = new Set(['id', 'src', 'alt', 'colspan', 'rowspan', 'loading']);
    body.querySelectorAll('*').forEach((el) => {
      const attrs = Array.from(el.attributes);
      for (const a of attrs) {
        const name = a.name.toLowerCase();
        if (name === 'href') {
          const val = a.value || '';
          if (val.startsWith('http://') || val.startsWith('https://')) {
            el.setAttribute('target', '_blank');
            el.setAttribute('rel', 'noopener');
          } else {
            // Avoid broken internal relative links across separate xhtml files
            el.removeAttribute('href');
          }
          continue;
        }
        if (!allowedAttrs.has(name)) {
          el.removeAttribute(a.name);
        }
      }
    });

    // Extract first heading if present
    const headingEl = body.querySelector('h1, h2, h3');
    const firstHeading = headingEl ? headingEl.textContent.replace(/\s+/g, ' ').trim() : '';

    // Remove empty spacer paragraphs
    body.querySelectorAll('p, div').forEach((el) => {
      if (!el.querySelector('img, hr, br, table') && el.textContent.replace(/\u00a0/g, ' ').trim() === '') {
        el.remove();
      }
    });

    const text = body.textContent.replace(/\s+/g, ' ').trim();
    return {
      html: body.innerHTML.trim(),
      text,
      imgCount,
      firstHeading
    };
  }

  function guessMime(path) {
    const p = (path || '').toLowerCase();
    if (p.endsWith('.png')) return 'image/png';
    if (p.endsWith('.webp')) return 'image/webp';
    if (p.endsWith('.gif')) return 'image/gif';
    if (p.endsWith('.svg')) return 'image/svg+xml';
    return 'image/jpeg';
  }

  async function extractTocMap(zipLookup, opfPath, manifestById) {
    const tocByFile = new Map(); // normalized lowercase path -> label

    // 1. Try EPUB 3 nav document
    for (const item of manifestById.values()) {
      if ((item.properties || '').split(/\s+/).includes('nav')) {
        const navPath = resolvePath(opfPath, item.href);
        const entry = zipLookup(navPath);
        if (entry) {
          const navText = await entry.async('string');
          const navDoc = new DOMParser().parseFromString(navText, 'text/html');
          const tocNav = navDoc.querySelector('nav[epub\\:type="toc"], nav[role="doc-toc"], nav');
          if (tocNav) {
            tocNav.querySelectorAll('a[href]').forEach((a) => {
              const target = resolvePath(navPath, a.getAttribute('href')).toLowerCase();
              const label = a.textContent.replace(/\s+/g, ' ').trim();
              if (target && label && !tocByFile.has(target)) {
                tocByFile.set(target, label);
              }
            });
          }
        }
        break;
      }
    }

    if (tocByFile.size > 0) return tocByFile;

    // 2. Fallback to EPUB 2 NCX
    for (const item of manifestById.values()) {
      if (item.mediaType === 'application/x-dtbncx+xml' || (item.href || '').toLowerCase().endsWith('.ncx')) {
        const ncxPath = resolvePath(opfPath, item.href);
        const entry = zipLookup(ncxPath);
        if (entry) {
          const ncxText = await entry.async('string');
          const ncxDoc = parseXml(ncxText);
          allByLocalName(ncxDoc, 'navPoint').forEach((pt) => {
            const labelEl = firstByLocalName(pt, 'text');
            const contentEl = firstByLocalName(pt, 'content');
            if (labelEl && contentEl) {
              const src = contentEl.getAttribute('src');
              const target = resolvePath(ncxPath, src).toLowerCase();
              const label = labelEl.textContent.replace(/\s+/g, ' ').trim();
              if (target && label && !tocByFile.has(target)) {
                tocByFile.set(target, label);
              }
            }
          });
        }
        break;
      }
    }

    return tocByFile;
  }

  async function parseEpubFile(file) {
    showParseStatus('Leyendo archivo .epub…');
    const zip = await JSZip.loadAsync(file);
    const lookup = createZipLookup(zip);

    // 1. Locate OPF via META-INF/container.xml
    const containerEntry = lookup('META-INF/container.xml');
    if (!containerEntry) {
      throw new Error('Este archivo no parece un EPUB válido (falta container.xml).');
    }
    const containerDoc = parseXml(await containerEntry.async('string'));
    const rootfile = firstByLocalName(containerDoc, 'rootfile');
    const opfPath = rootfile?.getAttribute('full-path');
    if (!opfPath) throw new Error('No se encontró el archivo principal del libro (OPF).');

    const opfEntry = lookup(opfPath);
    if (!opfEntry) throw new Error('No se pudo abrir la estructura del libro (OPF).');
    const opfDoc = parseXml(await opfEntry.async('string'));

    // 2. Metadata
    const titleEl = firstByLocalName(opfDoc, 'title');
    const creatorEl = firstByLocalName(opfDoc, 'creator');
    const fallbackTitle = file.name.replace(/\.epub$/i, '').replace(/[_-]+/g, ' ').trim();
    const title = (titleEl?.textContent || fallbackTitle || 'Mi Libro').replace(/\s+/g, ' ').trim();
    const author = (creatorEl?.textContent || '').replace(/\s+/g, ' ').trim();

    // 3. Manifest
    const manifestById = new Map();
    const manifestByPath = new Map();
    allByLocalName(opfDoc, 'item').forEach((item) => {
      const id = item.getAttribute('id') || '';
      const href = item.getAttribute('href') || '';
      const mediaType = item.getAttribute('media-type') || '';
      const properties = item.getAttribute('properties') || '';
      const fullPath = resolvePath(opfPath, href);
      const info = { id, href, fullPath, mediaType, properties };
      if (id) manifestById.set(id, info);
      if (fullPath) manifestByPath.set(fullPath.toLowerCase(), info);
    });

    // 4. Cover image detection (4 strategies)
    let coverPath = null;
    for (const item of manifestById.values()) {
      if ((item.properties || '').split(/\s+/).includes('cover-image')) {
        coverPath = item.fullPath;
        break;
      }
    }
    if (!coverPath) {
      const metas = allByLocalName(opfDoc, 'meta');
      for (const m of metas) {
        if ((m.getAttribute('name') || '').toLowerCase() === 'cover') {
          const cid = m.getAttribute('content');
          if (cid && manifestById.has(cid)) {
            const candidate = manifestById.get(cid);
            if (candidate.mediaType.startsWith('image/')) {
              coverPath = candidate.fullPath;
            }
          }
          break;
        }
      }
    }
    if (!coverPath) {
      for (const item of manifestById.values()) {
        if (item.mediaType.startsWith('image/') && /(cover|portada)/i.test(`${item.id} ${item.href}`)) {
          coverPath = item.fullPath;
          break;
        }
      }
    }

    // 5. Spine & TOC
    const tocMap = await extractTocMap(lookup, opfPath, manifestById);
    const spineRefs = allByLocalName(opfDoc, 'itemref');

    // Strategy 4 for cover: inspect first spine file if still no cover
    if (!coverPath && spineRefs.length > 0) {
      const firstItem = manifestById.get(spineRefs[0].getAttribute('idref'));
      if (firstItem) {
        const fEntry = lookup(firstItem.fullPath);
        if (fEntry) {
          const html = await fEntry.async('string');
          const d = new DOMParser().parseFromString(html, 'text/html');
          const firstImg = d.querySelector('img[src], image[href], image[xlink\\:href]');
          const src = firstImg?.getAttribute('src') || firstImg?.getAttribute('href') || firstImg?.getAttribute('xlink:href');
          if (src) {
            coverPath = resolvePath(firstItem.fullPath, src);
          }
        }
      }
    }

    // Load cover image or generate typographic fallback
    let coverImg = null;
    if (coverPath) {
      const cEntry = lookup(coverPath);
      if (cEntry) {
        try {
          const cBytes = await cEntry.async('uint8array');
          const cMime = manifestByPath.get(coverPath.toLowerCase())?.mediaType || guessMime(coverPath);
          coverImg = await loadImageFromBlob(new Blob([cBytes], { type: cMime }));
        } catch {
          coverImg = null;
        }
      }
    }
    if (!coverImg) {
      coverImg = await generateTypographicCover(title, author);
    }

    // 6. Extract chapters in spine order
    const chapters = [];
    let totalWords = 0;

    for (let i = 0; i < spineRefs.length; i++) {
      const idref = spineRefs[i].getAttribute('idref');
      const item = manifestById.get(idref);
      if (!item) continue;
      if (item.mediaType && !/html|xml/i.test(item.mediaType)) continue;

      const entry = lookup(item.fullPath);
      if (!entry) continue;

      const raw = await entry.async('string');
      const cleaned = await sanitizeChapterHtml(raw, item.fullPath, lookup, manifestByPath);

      // Skip pure cover wrapper page at start so reader doesn't see cover twice
      if (i <= 1 && cleaned.text.length < 30 && cleaned.imgCount <= 1 && /(cover|portada)/i.test(item.fullPath)) {
        continue;
      }
      if (!cleaned.html || (cleaned.text.length < 2 && cleaned.imgCount === 0)) {
        continue;
      }

      const words = cleaned.text ? cleaned.text.split(/\s+/).filter(Boolean).length : 0;
      totalWords += words;

      const tocTitle = tocMap.get(item.fullPath.toLowerCase()) || '';
      const chTitle = tocTitle || cleaned.firstHeading || `Sección ${chapters.length + 1}`;

      // Avoid duplicating heading if body already starts with the exact same title
      const norm = (s) => s.toLowerCase().replace(/[^a-z0-9áéíóúñü]+/gi, '').trim();
      const hideHeading = Boolean(cleaned.firstHeading && norm(cleaned.firstHeading) === norm(chTitle));

      chapters.push({
        id: `ch-${chapters.length}`,
        title: chTitle,
        hideHeading,
        html: cleaned.html
      });
    }

    if (chapters.length === 0) {
      throw new Error('No se encontró texto legible dentro de este EPUB (puede tener candado DRM).');
    }

    const readingMinutes = Math.max(1, Math.round(totalWords / 220));
    return {
      title,
      shortTitle: suggestShortTitle(title),
      author,
      chapters,
      wordCount: totalWords,
      readingMinutes,
      coverImg
    };
  }

  // ---------- Optional PIN Encryption (AES-256-GCM) ----------

  async function encryptChaptersWithPin(chapters, pin) {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const iterations = 120000;

    const keyMaterial = await crypto.subtle.importKey(
      'raw',
      new TextEncoder().encode(pin),
      { name: 'PBKDF2' },
      false,
      ['deriveKey']
    );

    const key = await crypto.subtle.deriveKey(
      { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
      keyMaterial,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt']
    );

    const plaintext = new TextEncoder().encode(JSON.stringify({ chapters }));
    const encryptedBuf = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plaintext);

    return {
      alg: 'AES-GCM',
      kdf: 'PBKDF2',
      iterations,
      salt: uint8ToBase64(salt),
      iv: uint8ToBase64(iv),
      ciphertext: uint8ToBase64(new Uint8Array(encryptedBuf))
    };
  }

  // ---------- Build Final Book JSON & Updated App Files ----------

  async function buildBookPackageData() {
    const title = els.inputTitle.value.trim() || state.parsed.title || 'Mi Libro';
    const shortTitle = els.inputShort.value.trim() || suggestShortTitle(title);
    const author = els.inputAuthor.value.trim();
    const usePin = els.inputUsePin.checked;
    const pin = els.inputPin.value.trim();

    if (usePin && pin.length < 3) {
      throw new Error('Escribe una clave de al menos 3 caracteres (o desmarca la protección).');
    }

    const stamp = String(Date.now());
    const slug = shortTitle.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'libro';
    const bookId = `${slug}-${stamp}`;

    const bookJson = {
      version: 1,
      bookId,
      encrypted: usePin,
      title,
      shortTitle,
      author,
      chapterCount: state.parsed.chapters.length,
      wordCount: state.parsed.wordCount,
      readingMinutes: state.parsed.readingMinutes,
      updatedAt: new Date().toISOString()
    };

    if (usePin) {
      bookJson.crypto = await encryptChaptersWithPin(state.parsed.chapters, pin);
    } else {
      bookJson.chapters = state.parsed.chapters;
    }

    const manifestJson = {
      name: title,
      short_name: shortTitle,
      description: `${title}${author ? ` — ${author}` : ''}`,
      start_url: './',
      scope: './',
      display: 'standalone',
      background_color: '#1a2e2a',
      theme_color: '#fbfaf7',
      orientation: 'portrait-primary',
      icons: [
        {
          src: `./icons/icon-192.png?v=${stamp}`,
          sizes: '192x192',
          type: 'image/png',
          purpose: 'any'
        },
        {
          src: `./icons/icon-512.png?v=${stamp}`,
          sizes: '512x512',
          type: 'image/png',
          purpose: 'any'
        }
      ]
    };

    return { stamp, bookId, title, shortTitle, bookJson, manifestJson };
  }

  function patchIndexHtml(templateHtml, { title, shortTitle, stamp }) {
    const metaBlock = [
      '<!-- BOOK_META_START -->',
      `  <title>${escapeXmlAttr(title)}</title>`,
      `  <meta name="apple-mobile-web-app-title" content="${escapeXmlAttr(shortTitle)}" />`,
      `  <meta name="theme-color" content="#fbfaf7" id="meta-theme-color" />`,
      `  <link rel="apple-touch-icon" sizes="180x180" href="./icons/apple-touch-icon.png?v=${stamp}" />`,
      `  <link rel="icon" type="image/png" href="./icons/favicon.png?v=${stamp}" />`,
      `  <link rel="manifest" href="./manifest.json?v=${stamp}" />`,
      '  <!-- BOOK_META_END -->'
    ].join('\n');

    let updated = templateHtml.replace(
      /<!-- BOOK_META_START -->[\s\S]*?<!-- BOOK_META_END -->/,
      metaBlock
    );
    updated = updated.replace(
      /src="\.\/libro\/cover\.png(?:\?v=[^"]*)?"/,
      `src="./libro/cover.png?v=${stamp}"`
    );
    return updated;
  }

  function patchSwJs(templateSw, stamp) {
    return templateSw.replace(
      /const CACHE_NAME\s*=\s*['"][^'"]+['"];/,
      `const CACHE_NAME = 'mi-libro-v${stamp}';`
    );
  }

  // ---------- Local Instant Preview (IndexedDB) ----------

  function savePreviewToIDB(payload) {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(PREVIEW_DB, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(PREVIEW_STORE)) {
          req.result.createObjectStore(PREVIEW_STORE);
        }
      };
      req.onerror = () => reject(req.error);
      req.onsuccess = () => {
        const db = req.result;
        const tx = db.transaction(PREVIEW_STORE, 'readwrite');
        tx.objectStore(PREVIEW_STORE).put(payload, 'current');
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      };
    });
  }

  // ---------- GitHub Config & Atomic Publisher ----------

  function loadGhConfig() {
    try {
      const saved = JSON.parse(localStorage.getItem(GH_CONFIG_KEY) || '{}');
      state.gh = { ...state.gh, ...saved };
    } catch {}
    els.ghOwner.value = state.gh.owner;
    els.ghRepo.value = state.gh.repo;
    els.ghToken.value = state.gh.token;
    refreshGhConfigSummary();
  }

  function saveGhConfig() {
    state.gh.owner = els.ghOwner.value.trim() || 'karocris-design';
    state.gh.repo = els.ghRepo.value.trim() || 'mi-libro';
    state.gh.token = els.ghToken.value.trim();
    try {
      localStorage.setItem(GH_CONFIG_KEY, JSON.stringify(state.gh));
    } catch {}
    refreshGhConfigSummary();
  }

  function refreshGhConfigSummary() {
    if (state.gh.token) {
      els.ghConfigSummary.textContent = `✓ Conectado a ${state.gh.owner}/${state.gh.repo}`;
      els.ghConfigDetails.open = false;
    } else {
      els.ghConfigSummary.textContent = 'Conectar mi cuenta para publicar con 1 botón (solo 1 vez)';
      els.ghConfigDetails.open = true;
    }
  }

  async function ghApi(path, options = {}) {
    const res = await fetch(`https://api.github.com${path}`, {
      ...options,
      headers: {
        'Accept': 'application/vnd.github+json',
        'Authorization': `Bearer ${state.gh.token}`,
        'X-GitHub-Api-Version': '2022-11-28',
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
        ...(options.headers || {})
      }
    });
    if (!res.ok) {
      let detail = `Error ${res.status}`;
      try {
        const j = await res.json();
        if (j?.message) detail = j.message;
      } catch {}
      throw new Error(detail);
    }
    return res.json();
  }

  function setPublishProgress(pct, msg) {
    els.publishProgress.classList.remove('hidden');
    els.publishBarFill.style.width = `${pct}%`;
    els.publishStatusText.textContent = msg;
  }

  async function publishToGitHub() {
    saveGhConfig();
    if (!state.gh.token) {
      els.ghConfigDetails.open = true;
      els.ghToken.focus();
      throw new Error('Primero conecta tu llave de GitHub arriba (solo se hace 1 vez).');
    }

    const { owner, repo } = state.gh;
    els.publishDone.classList.add('hidden');
    setPublishProgress(10, 'Preparando tu libro, portada e iconos de iPhone…');

    const pkg = await buildBookPackageData();

    setPublishProgress(22, 'Leyendo versión actual del lector…');
    const repoInfo = await ghApi(`/repos/${owner}/${repo}`);
    const branch = repoInfo.default_branch || 'main';

    const refData = await ghApi(`/repos/${owner}/${repo}/git/ref/heads/${branch}`);
    const headSha = refData.object.sha;
    const commitData = await ghApi(`/repos/${owner}/${repo}/git/commits/${headSha}`);
    const baseTreeSha = commitData.tree.sha;

    // Fetch current index.html and sw.js from repo so we patch cleanly
    const [idxFile, swFile] = await Promise.all([
      ghApi(`/repos/${owner}/${repo}/contents/index.html?ref=${branch}`),
      ghApi(`/repos/${owner}/${repo}/contents/sw.js?ref=${branch}`)
    ]);

    const currentIndex = new TextDecoder().decode(dataUrlToBytes(`data:text/plain;base64,${idxFile.content.replace(/\n/g, '')}`));
    const currentSw = new TextDecoder().decode(dataUrlToBytes(`data:text/plain;base64,${swFile.content.replace(/\n/g, '')}`));

    const newIndex = patchIndexHtml(currentIndex, pkg);
    const newSw = patchSwJs(currentSw, pkg.stamp);

    const filesToCommit = [
      { path: 'libro/book.json', content: stringToBase64(JSON.stringify(pkg.bookJson)), encoding: 'base64' },
      { path: 'libro/cover.png', content: uint8ToBase64(state.renderedAssets.coverPngBytes), encoding: 'base64' },
      { path: 'icons/apple-touch-icon.png', content: uint8ToBase64(state.renderedAssets.icons[180]), encoding: 'base64' },
      { path: 'icons/icon-192.png', content: uint8ToBase64(state.renderedAssets.icons[192]), encoding: 'base64' },
      { path: 'icons/icon-512.png', content: uint8ToBase64(state.renderedAssets.icons[512]), encoding: 'base64' },
      { path: 'icons/favicon.png', content: uint8ToBase64(state.renderedAssets.icons[64]), encoding: 'base64' },
      { path: 'manifest.json', content: stringToBase64(JSON.stringify(pkg.manifestJson, null, 2)), encoding: 'base64' },
      { path: 'index.html', content: stringToBase64(newIndex), encoding: 'base64' },
      { path: 'sw.js', content: stringToBase64(newSw), encoding: 'base64' }
    ];

    setPublishProgress(45, 'Subiendo libro y portada…');
    const treeEntries = [];
    for (let i = 0; i < filesToCommit.length; i++) {
      const f = filesToCommit[i];
      const blob = await ghApi(`/repos/${owner}/${repo}/git/blobs`, {
        method: 'POST',
        body: JSON.stringify({ content: f.content, encoding: f.encoding })
      });
      treeEntries.push({
        path: f.path,
        mode: '100644',
        type: 'blob',
        sha: blob.sha
      });
      setPublishProgress(45 + Math.round(((i + 1) / filesToCommit.length) * 25), `Subiendo archivos (${i + 1}/${filesToCommit.length})…`);
    }

    setPublishProgress(74, 'Publicando cambio…');
    const newTree = await ghApi(`/repos/${owner}/${repo}/git/trees`, {
      method: 'POST',
      body: JSON.stringify({ base_tree: baseTreeSha, tree: treeEntries })
    });

    const newCommit = await ghApi(`/repos/${owner}/${repo}/git/commits`, {
      method: 'POST',
      body: JSON.stringify({
        message: `Publicar libro: ${pkg.title}`,
        tree: newTree.sha,
        parents: [headSha]
      })
    });

    await ghApi(`/repos/${owner}/${repo}/git/refs/heads/${branch}`, {
      method: 'PATCH',
      body: JSON.stringify({ sha: newCommit.sha })
    });

    setPublishProgress(84, 'Listo en GitHub — esperando unos segundos a que tu enlace se actualice…');

    // Poll live book.json on GitHub Pages until updated (max ~65s)
    const liveUrl = `https://${owner}.github.io/${repo}/`;
    const checkUrl = window.location.hostname.endsWith('github.io')
      ? '../libro/book.json'
      : `${liveUrl}libro/book.json`;

    let liveConfirmed = false;
    for (let attempt = 0; attempt < 15; attempt++) {
      await new Promise((r) => setTimeout(r, 4000));
      setPublishProgress(Math.min(97, 84 + attempt), 'Esperando a que tu libro quede disponible afuera…');
      try {
        const res = await fetch(`${checkUrl}?poll=${Date.now()}`, { cache: 'no-store' });
        if (res.ok) {
          const liveBook = await res.json();
          if (liveBook.bookId === pkg.bookId) {
            liveConfirmed = true;
            break;
          }
        }
      } catch {}
    }

    setPublishProgress(100, liveConfirmed
      ? '¡Actualizado en línea!'
      : 'Publicado correctamente (si aún ves el libro anterior, espera 15 segundos y recarga).');

    if (pkg.bookJson.encrypted && els.inputPin.value.trim()) {
      try { localStorage.setItem('mi_libro_saved_pin_v1', els.inputPin.value.trim()); } catch {}
    }

    els.doneOpenLink.href = window.location.hostname.endsWith('github.io')
      ? `../?v=${pkg.stamp}`
      : `${liveUrl}?v=${pkg.stamp}`;
    els.publishDone.classList.remove('hidden');
  }

  // ---------- Download ZIP Package (Plan B) ----------

  async function downloadZipPackage() {
    const pkg = await buildBookPackageData();
    const zip = new JSZip();

    // Fetch local templates so the ZIP is drop-in ready
    const [idxRes, swRes, appRes, cssRes] = await Promise.all([
      fetch('../index.html'),
      fetch('../sw.js'),
      fetch('../app.js'),
      fetch('../styles.css')
    ]);

    const idxHtml = patchIndexHtml(await idxRes.text(), pkg);
    const swJs = patchSwJs(await swRes.text(), pkg.stamp);

    zip.file('index.html', idxHtml);
    zip.file('sw.js', swJs);
    zip.file('app.js', await appRes.text());
    zip.file('styles.css', await cssRes.text());
    zip.file('manifest.json', JSON.stringify(pkg.manifestJson, null, 2));
    zip.file('libro/book.json', JSON.stringify(pkg.bookJson));
    zip.file('libro/cover.png', state.renderedAssets.coverPngBytes);
    zip.file('icons/apple-touch-icon.png', state.renderedAssets.icons[180]);
    zip.file('icons/icon-192.png', state.renderedAssets.icons[192]);
    zip.file('icons/icon-512.png', state.renderedAssets.icons[512]);
    zip.file('icons/favicon.png', state.renderedAssets.icons[64]);

    const blob = await zip.generateAsync({ type: 'blob' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${pkg.shortTitle.toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'mi-libro'}.zip`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }

  // ---------- UI Handlers ----------

  async function handleEpubSelected(file) {
    if (!file) return;
    els.publishDone.classList.add('hidden');
    els.publishProgress.classList.add('hidden');

    try {
      const parsed = await parseEpubFile(file);
      state.parsed = parsed;
      state.coverImage = parsed.coverImg;

      els.inputTitle.value = parsed.title;
      els.inputShort.value = parsed.shortTitle;
      els.inputAuthor.value = parsed.author;
      els.previewIconLabel.textContent = parsed.shortTitle;

      regenerateVisualAssets();

      const mins = parsed.readingMinutes;
      const timeLabel = mins >= 60
        ? `~${Math.floor(mins / 60)} h ${mins % 60 > 0 ? `${mins % 60} min` : ''}`.trim()
        : `~${mins} min`;

      els.bookStats.innerHTML = `
        <span class="stat-pill">${parsed.chapters.length} capítulos</span>
        <span class="stat-pill">${timeLabel}</span>
      `;

      els.dropzoneTitle.textContent = `✓ ${file.name}`;
      els.dropzoneSub.textContent = 'Toca aquí si quieres elegir otro .epub';
      showParseStatus('¡Listo! Revisa cómo se ve tu icono y portada abajo.', 'ok');

      els.stepPreview.classList.remove('hidden');
      els.stepPublish.classList.remove('hidden');
      els.stepPreview.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } catch (err) {
      showParseStatus(err?.message || 'No se pudo leer este archivo .epub.', 'err');
    }
  }

  function bindEvents() {
    els.epubInput.addEventListener('change', (e) => {
      handleEpubSelected(e.target.files?.[0]);
      e.target.value = '';
    });

    // Drag & drop support
    ['dragenter', 'dragover'].forEach((evt) => {
      els.dropzone.addEventListener(evt, (e) => {
        e.preventDefault();
        els.dropzone.classList.add('dragover');
      });
    });
    ['dragleave', 'drop'].forEach((evt) => {
      els.dropzone.addEventListener(evt, (e) => {
        e.preventDefault();
        els.dropzone.classList.remove('dragover');
      });
    });
    els.dropzone.addEventListener('drop', (e) => {
      const f = e.dataTransfer?.files?.[0];
      if (f) handleEpubSelected(f);
    });

    // Live icon short name update
    els.inputShort.addEventListener('input', () => {
      els.previewIconLabel.textContent = els.inputShort.value.trim() || 'Mi Libro';
    });

    // Framing toggle
    document.querySelectorAll('[data-framing]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.framing = btn.dataset.framing;
        document.querySelectorAll('[data-framing]').forEach((b) => {
          b.classList.toggle('active', b === btn);
        });
        regenerateVisualAssets();
      });
    });

    // Custom cover image override
    els.customCoverInput.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      try {
        state.coverImage = await loadImageFromBlob(file);
        regenerateVisualAssets();
      } catch {
        showParseStatus('No se pudo cargar esa imagen de portada.', 'err');
      }
      e.target.value = '';
    });

    // PIN toggle
    els.inputUsePin.addEventListener('change', () => {
      els.pinFieldWrap.classList.toggle('hidden', !els.inputUsePin.checked);
      if (els.inputUsePin.checked) els.inputPin.focus();
    });

    // Local preview button
    els.btnLocalPreview.addEventListener('click', async () => {
      if (!state.parsed) return;
      try {
        const title = els.inputTitle.value.trim() || state.parsed.title;
        const shortTitle = els.inputShort.value.trim() || suggestShortTitle(title);
        const author = els.inputAuthor.value.trim();
        await savePreviewToIDB({
          book: {
            version: 1,
            bookId: `preview-${Date.now()}`,
            encrypted: false,
            title,
            shortTitle,
            author,
            chapterCount: state.parsed.chapters.length,
            wordCount: state.parsed.wordCount,
            readingMinutes: state.parsed.readingMinutes,
            updatedAt: new Date().toISOString(),
            chapters: state.parsed.chapters
          },
          coverDataUrl: state.renderedAssets.coverDataUrl
        });
        window.location.href = '../?preview=1';
      } catch (err) {
        showParseStatus(err?.message || 'No se pudo abrir la vista previa.', 'err');
      }
    });

    // Save & test GitHub connection
    els.btnSaveGh.addEventListener('click', async () => {
      saveGhConfig();
      els.ghCheckMsg.textContent = 'Comprobando…';
      els.ghCheckMsg.className = 'inline-msg';
      try {
        const info = await ghApi(`/repos/${state.gh.owner}/${state.gh.repo}`);
        if (info.permissions && info.permissions.push === false) {
          throw new Error('La llave solo tiene permiso de lectura. Activa "Contents: Read and write".');
        }
        els.ghCheckMsg.textContent = `✓ Conectado a ${info.full_name}`;
        els.ghCheckMsg.className = 'inline-msg ok';
        refreshGhConfigSummary();
      } catch (err) {
        els.ghCheckMsg.textContent = `✕ ${err?.message || 'No se pudo conectar'}`;
        els.ghCheckMsg.className = 'inline-msg err';
      }
    });

    // Publish outside
    els.btnPublish.addEventListener('click', async () => {
      if (!state.parsed) return;
      els.btnPublish.disabled = true;
      try {
        await publishToGitHub();
      } catch (err) {
        setPublishProgress(0, `Error al publicar: ${err?.message || 'Revisa tu conexión.'}`);
      } finally {
        els.btnPublish.disabled = false;
      }
    });

    // Download ZIP fallback
    els.btnDownloadZip.addEventListener('click', async () => {
      if (!state.parsed) return;
      try {
        await downloadZipPackage();
      } catch (err) {
        showParseStatus(err?.message || 'No se pudo generar el paquete.', 'err');
      }
    });
  }

  loadGhConfig();
  bindEvents();
})();
