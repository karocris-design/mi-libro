/* ==========================================================================
   Mi Libro — Reader Logic (Cover-first + Smooth Vertical Scroll)
   ========================================================================== */

(() => {
  const PREFS_KEY = 'mi_libro_prefs_v1';
  const PROGRESS_PREFIX = 'mi_libro_progress_';
  const PIN_CACHE_KEY = 'mi_libro_saved_pin_v1';
  const GH_CONFIG_KEY = 'mi_libro_gh_config_v1';
  const SYNC_BRANCH = 'sync';
  const SYNC_FILE = 'progress.json';
  const DEFAULT_GH_OWNER = 'karocris-design';
  const DEFAULT_GH_REPO = 'mi-libro';
  const PREVIEW_DB = 'mi_libro_preview_db';
  const PREVIEW_STORE = 'preview';

  const THEME_COLORS = {
    light: '#fbfaf7',
    sepia: '#f4ecd8',
    dark: '#121417'
  };

  const DEFAULT_PREFS = {
    theme: 'light',
    fontSize: 19,
    lineHeight: '1.75',
    font: 'serif',
    openOnCover: true
  };

  const state = {
    book: null,
    chapters: [],
    prefs: { ...DEFAULT_PREFS },
    inReader: false,
    hudVisible: true,
    activeChapterIdx: 0,
    isScrubbing: false,
    suppressProgressSave: false,
    lastScrollY: 0,
    saveTimer: null,
    toastTimer: null,
    isPreview: new URLSearchParams(window.location.search).get('preview') === '1',
    sync: {
      owner: DEFAULT_GH_OWNER,
      repo: DEFAULT_GH_REPO,
      token: '',
      remoteSha: null,
      remoteData: null,
      dirty: false,
      inFlight: false,
      pushTimer: null,
      lastSyncedAt: 0,
      lastPullAt: 0,
      editing: false
    }
  };

  const $ = (id) => document.getElementById(id);

  const els = {
    metaTheme: $('meta-theme-color'),
    topProgressTrack: $('top-progress-track'),
    topProgressFill: $('top-progress-fill'),
    coverView: $('cover-view'),
    coverImg: $('cover-img'),
    coverOpenBtn: $('cover-open-btn'),
    coverTitle: $('cover-title'),
    coverAuthor: $('cover-author'),
    coverProgressWrap: $('cover-progress-wrap'),
    coverProgressFill: $('cover-progress-fill'),
    coverProgressLabel: $('cover-progress-label'),
    coverReadCta: $('cover-read-cta'),
    coverReadCtaText: $('cover-read-cta-text'),
    coverMetaSub: $('cover-meta-sub'),
    coverTocBtn: $('cover-toc-btn'),
    coverSettingsBtn: $('cover-settings-btn'),
    readerView: $('reader-view'),
    readerTopbar: $('reader-topbar'),
    readerBottombar: $('reader-bottombar'),
    backCoverBtn: $('back-cover-btn'),
    topbarChapter: $('topbar-chapter'),
    readerTocBtn: $('reader-toc-btn'),
    readerSettingsBtn: $('reader-settings-btn'),
    bookContent: $('book-content'),
    bottomChapterName: $('bottom-chapter-name'),
    bottomPercent: $('bottom-percent'),
    progressScrubber: $('progress-scrubber'),
    sheetBackdrop: $('sheet-backdrop'),
    tocSheet: $('toc-sheet'),
    tocCloseBtn: $('toc-close-btn'),
    tocList: $('toc-list'),
    settingsSheet: $('settings-sheet'),
    settingsCloseBtn: $('settings-close-btn'),
    fontDecBtn: $('font-dec-btn'),
    fontIncBtn: $('font-inc-btn'),
    fontSizeVal: $('font-size-val'),
    toggleOpenCover: $('toggle-open-cover'),
    syncSection: $('sync-section'),
    syncBadge: $('sync-badge'),
    syncConnectedBox: $('sync-connected-box'),
    syncLastText: $('sync-last-text'),
    syncNowBtn: $('sync-now-btn'),
    syncEditBtn: $('sync-edit-btn'),
    syncFormBox: $('sync-form-box'),
    syncTokenInput: $('sync-token-input'),
    syncSaveBtn: $('sync-save-btn'),
    syncEditActions: $('sync-edit-actions'),
    syncCancelBtn: $('sync-cancel-btn'),
    syncDisconnectBtn: $('sync-disconnect-btn'),
    syncMsg: $('sync-msg'),
    syncToast: $('sync-toast'),
    pinOverlay: $('pin-overlay'),
    pinForm: $('pin-form'),
    pinInput: $('pin-input'),
    pinError: $('pin-error'),
    previewPill: $('preview-pill')
  };

  // ---------- Preferences ----------

  function loadPrefs() {
    try {
      const saved = JSON.parse(localStorage.getItem(PREFS_KEY) || '{}');
      state.prefs = { ...DEFAULT_PREFS, ...saved };
    } catch {
      state.prefs = { ...DEFAULT_PREFS };
    }
    applyPrefs();
  }

  function savePrefs() {
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify(state.prefs));
    } catch {}
  }

  function applyPrefs() {
    const { theme, fontSize, lineHeight, font, openOnCover } = state.prefs;
    document.documentElement.setAttribute('data-theme', theme);
    document.documentElement.setAttribute('data-font', font);
    document.documentElement.style.setProperty('--font-size', `${fontSize}px`);
    document.documentElement.style.setProperty('--line-height', String(lineHeight));

    if (els.metaTheme) {
      els.metaTheme.setAttribute('content', THEME_COLORS[theme] || THEME_COLORS.light);
    }

    els.fontSizeVal.textContent = `${fontSize} px`;
    els.toggleOpenCover.checked = Boolean(openOnCover);

    document.querySelectorAll('[data-set-theme]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.setTheme === theme);
    });
    document.querySelectorAll('[data-set-lh]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.setLh === String(lineHeight));
    });
    document.querySelectorAll('[data-set-font]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.setFont === font);
    });
  }

  // Keep user's exact reading paragraph anchored when changing typography
  function withAnchorPreserved(mutator) {
    if (!state.inReader) {
      mutator();
      return;
    }
    const anchor = captureReadingAnchor();
    mutator();
    requestAnimationFrame(() => {
      if (anchor) scrollToAnchor(anchor, false);
    });
  }

  // ---------- Progress Persistence ----------

  function progressKey() {
    const id = state.book?.bookId || 'default';
    return `${PROGRESS_PREFIX}${id}`;
  }

  function loadProgress() {
    try {
      return JSON.parse(localStorage.getItem(progressKey()) || 'null');
    } catch {
      return null;
    }
  }

  function saveProgress(data, { fromRemote = false } = {}) {
    const entry = fromRemote
      ? { ...data }
      : {
          chapterIdx: data.chapterIdx || 0,
          blockIdx: data.blockIdx || 0,
          offsetInBlock: Number((data.offsetInBlock || 0).toFixed(4)),
          percent: Number((data.percent || 0).toFixed(2)),
          updatedAt: Date.now(),
          device: detectDeviceName()
        };
    try {
      localStorage.setItem(progressKey(), JSON.stringify(entry));
    } catch {}
    if (!fromRemote && !state.isPreview) {
      scheduleCloudPush();
    }
    return entry;
  }

  // ---------- Cross-Device Sync (GitHub `sync` branch) ----------

  function detectDeviceName() {
    const ua = navigator.userAgent || '';
    if (/iPhone/i.test(ua)) return 'iPhone';
    if (/iPad/i.test(ua) || (/Macintosh/i.test(ua) && navigator.maxTouchPoints > 1)) return 'iPad';
    if (/Macintosh|Mac OS X/i.test(ua)) return 'Mac';
    if (/Android/i.test(ua)) return 'Android';
    if (/Windows/i.test(ua)) return 'Windows';
    return 'otro dispositivo';
  }

  function utf8ToBase64(str) {
    const bytes = new TextEncoder().encode(str);
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin);
  }

  function base64ToUtf8(b64) {
    const bin = atob(String(b64 || '').replace(/\s+/g, ''));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder().decode(bytes);
  }

  function showSyncToast(text) {
    if (!els.syncToast) return;
    els.syncToast.textContent = text;
    els.syncToast.classList.remove('hidden');
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => {
      els.syncToast.classList.add('hidden');
    }, 3000);
  }

  function setSyncMsg(text, kind = '') {
    if (!els.syncMsg) return;
    if (!text) {
      els.syncMsg.textContent = '';
      els.syncMsg.className = 'sync-msg hidden';
      return;
    }
    els.syncMsg.textContent = text;
    els.syncMsg.className = `sync-msg${kind ? ` ${kind}` : ''}`;
  }

  function loadSyncConfig() {
    try {
      const saved = JSON.parse(localStorage.getItem(GH_CONFIG_KEY) || '{}');
      state.sync.owner = saved.owner || DEFAULT_GH_OWNER;
      state.sync.repo = saved.repo || DEFAULT_GH_REPO;
      state.sync.token = saved.token || '';
    } catch {
      state.sync.owner = DEFAULT_GH_OWNER;
      state.sync.repo = DEFAULT_GH_REPO;
      state.sync.token = '';
    }
    refreshSyncUI();
  }

  function saveSyncToken(newToken) {
    let existing = {};
    try {
      existing = JSON.parse(localStorage.getItem(GH_CONFIG_KEY) || '{}');
    } catch {}
    const merged = {
      owner: existing.owner || DEFAULT_GH_OWNER,
      repo: existing.repo || DEFAULT_GH_REPO,
      branch: existing.branch || 'main',
      ...existing,
      token: newToken
    };
    state.sync.owner = merged.owner;
    state.sync.repo = merged.repo;
    state.sync.token = merged.token;
    try {
      localStorage.setItem(GH_CONFIG_KEY, JSON.stringify(merged));
    } catch {}
    refreshSyncUI();
  }

  function formatLastSynced(ts) {
    if (!ts) return 'Tu progreso se guarda automáticamente entre iPhone y Mac.';
    const diffSec = Math.max(0, Math.round((Date.now() - ts) / 1000));
    if (diffSec < 15) return 'Sincronizado hace un momento.';
    if (diffSec < 60) return `Sincronizado hace ${diffSec} s.`;
    const mins = Math.round(diffSec / 60);
    if (mins < 60) return `Sincronizado hace ${mins} min.`;
    const d = new Date(ts);
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    return `Última sincronización: ${hh}:${mm}.`;
  }

  function refreshSyncUI() {
    if (!els.syncSection) return;
    const connected = Boolean(state.sync.token);

    els.syncBadge.textContent = connected ? 'Activa' : 'Solo este dispositivo';
    els.syncBadge.classList.toggle('connected', connected);

    if (connected && !state.sync.editing) {
      els.syncConnectedBox.classList.remove('hidden');
      els.syncFormBox.classList.add('hidden');
      els.syncLastText.textContent = formatLastSynced(state.sync.lastSyncedAt);
    } else {
      els.syncConnectedBox.classList.add('hidden');
      els.syncFormBox.classList.remove('hidden');
      els.syncEditActions.classList.toggle('hidden', !connected);
      els.syncTokenInput.value = '';
    }
  }

  async function ghSyncFetch(path, options = {}) {
    const res = await fetch(`https://api.github.com${path}`, {
      cache: 'no-store',
      ...options,
      headers: {
        'Accept': 'application/vnd.github+json',
        'Authorization': `Bearer ${state.sync.token}`,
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
      const err = new Error(detail);
      err.status = res.status;
      throw err;
    }
    return res.json();
  }

  async function fetchRemoteSyncFile() {
    const { owner, repo } = state.sync;
    const file = await ghSyncFetch(
      `/repos/${owner}/${repo}/contents/${SYNC_FILE}?ref=${encodeURIComponent(SYNC_BRANCH)}&_=${Date.now()}`
    );
    let parsed = { version: 1, books: {} };
    try {
      const text = base64ToUtf8(file.content);
      const obj = JSON.parse(text);
      if (obj && typeof obj === 'object') {
        parsed = { version: 1, books: obj.books && typeof obj.books === 'object' ? obj.books : {} };
      }
    } catch {}
    state.sync.remoteSha = file.sha;
    state.sync.remoteData = parsed;
    return { sha: file.sha, data: parsed };
  }

  function mergeSyncBooks(remoteData, bookId, localEntry) {
    const books = { ...(remoteData?.books || {}) };
    const remoteEntry = books[bookId];
    if (localEntry && (!remoteEntry || (localEntry.updatedAt || 0) >= (remoteEntry.updatedAt || 0))) {
      books[bookId] = {
        chapterIdx: localEntry.chapterIdx || 0,
        blockIdx: localEntry.blockIdx || 0,
        offsetInBlock: Number((localEntry.offsetInBlock || 0).toFixed(4)),
        percent: Number((localEntry.percent || 0).toFixed(2)),
        updatedAt: localEntry.updatedAt || Date.now(),
        device: localEntry.device || detectDeviceName()
      };
    }
    return { version: 1, books };
  }

  async function pushRemoteSync(localEntry, { keepalive = false } = {}) {
    if (!state.sync.token || !state.book || state.isPreview || !localEntry) return false;
    const { owner, repo } = state.sync;
    const bookId = state.book.bookId || 'default';

    const sendPut = async (sha, dataObj) => {
      const payload = {
        message: `Sync progreso (${localEntry.device || detectDeviceName()})`,
        branch: SYNC_BRANCH,
        content: utf8ToBase64(JSON.stringify(dataObj))
      };
      if (sha) payload.sha = sha;
      const result = await ghSyncFetch(`/repos/${owner}/${repo}/contents/${SYNC_FILE}`, {
        method: 'PUT',
        body: JSON.stringify(payload),
        keepalive
      });
      state.sync.remoteSha = result?.content?.sha || sha;
      state.sync.remoteData = dataObj;
      state.sync.lastSyncedAt = Date.now();
      state.sync.dirty = false;
      refreshSyncUI();
      return true;
    };

    if (!state.sync.remoteSha) {
      if (keepalive) return false;
      await fetchRemoteSyncFile();
    }

    const merged = mergeSyncBooks(state.sync.remoteData, bookId, localEntry);
    try {
      return await sendPut(state.sync.remoteSha, merged);
    } catch (err) {
      if (!keepalive && (err?.status === 409 || err?.status === 422)) {
        const fresh = await fetchRemoteSyncFile();
        const remerged = mergeSyncBooks(fresh.data, bookId, localEntry);
        return await sendPut(fresh.sha, remerged);
      }
      throw err;
    }
  }

  function positionsDiffer(a, b) {
    if (!a || !b) return true;
    if ((a.chapterIdx || 0) !== (b.chapterIdx || 0)) return true;
    if (Math.abs((a.blockIdx || 0) - (b.blockIdx || 0)) >= 1) return true;
    if (Math.abs((a.percent || 0) - (b.percent || 0)) > 0.35) return true;
    return false;
  }

  function applyRemoteProgress(remoteEntry) {
    const prevLocal = loadProgress();
    saveProgress(remoteEntry, { fromRemote: true });
    refreshCoverProgress();

    if (state.inReader && positionsDiffer(remoteEntry, prevLocal)) {
      clearTimeout(state.saveTimer);
      state.suppressProgressSave = true;
      scrollToAnchor(remoteEntry, false);
      updateReadingMetrics();
      setTimeout(() => {
        state.suppressProgressSave = false;
      }, 450);

      const pct = Math.round(remoteEntry.percent || 0);
      const from = remoteEntry.device ? ` desde tu ${remoteEntry.device}` : '';
      showSyncToast(`Retomado${from} · ${pct}%`);
    }
  }

  async function syncProgress({ reason = 'auto', silent = true } = {}) {
    if (!state.sync.token || !state.book || state.isPreview) return false;
    if (state.sync.inFlight) return false;
    if (reason === 'resume' && Date.now() - state.sync.lastPullAt < 8000) return false;

    state.sync.inFlight = true;
    state.sync.lastPullAt = Date.now();
    try {
      const { data } = await fetchRemoteSyncFile();
      const bookId = state.book.bookId || 'default';
      const remoteEntry = data.books?.[bookId] || null;
      const localEntry = loadProgress();

      const remoteTs = remoteEntry?.updatedAt || 0;
      const localTs = localEntry?.updatedAt || 0;

      if (remoteEntry && remoteTs > localTs + 1500) {
        applyRemoteProgress(remoteEntry);
        state.sync.lastSyncedAt = Date.now();
        state.sync.dirty = false;
        refreshSyncUI();
      } else if (localEntry && (localTs > remoteTs + 1500 || state.sync.dirty)) {
        await pushRemoteSync(localEntry, { keepalive: false });
      } else {
        state.sync.lastSyncedAt = Date.now();
        state.sync.dirty = false;
        refreshSyncUI();
      }

      if (!silent) {
        setSyncMsg('✓ Progreso sincronizado', 'ok');
      }
      return true;
    } catch (err) {
      if (!silent) {
        setSyncMsg(`No se pudo sincronizar: ${err?.message || 'revisa tu conexión'}`, 'err');
      }
      return false;
    } finally {
      state.sync.inFlight = false;
    }
  }

  function scheduleCloudPush() {
    if (!state.sync.token || state.isPreview) return;
    state.sync.dirty = true;
    clearTimeout(state.sync.pushTimer);
    state.sync.pushTimer = setTimeout(() => {
      flushCloudPush({ keepalive: false });
    }, 4000);
  }

  function flushCloudPush({ keepalive = false } = {}) {
    clearTimeout(state.sync.pushTimer);
    if (!state.sync.dirty || !state.sync.token || !state.book || state.isPreview) return;
    const localEntry = loadProgress();
    if (!localEntry) return;
    pushRemoteSync(localEntry, { keepalive }).catch(() => {});
  }

  // ---------- Crypto (Optional PIN Protection) ----------

  function base64ToBytes(b64) {
    const bin = atob(b64);
    const arr = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
    return arr;
  }

  async function decryptChapters(cryptoObj, pin) {
    const enc = new TextEncoder();
    const keyMaterial = await crypto.subtle.importKey(
      'raw',
      enc.encode(pin),
      { name: 'PBKDF2' },
      false,
      ['deriveKey']
    );
    const key = await crypto.subtle.deriveKey(
      {
        name: 'PBKDF2',
        salt: base64ToBytes(cryptoObj.salt),
        iterations: cryptoObj.iterations || 120000,
        hash: 'SHA-256'
      },
      keyMaterial,
      { name: 'AES-GCM', length: 256 },
      false,
      ['decrypt']
    );
    const decrypted = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: base64ToBytes(cryptoObj.iv) },
      key,
      base64ToBytes(cryptoObj.ciphertext)
    );
    const jsonStr = new TextDecoder().decode(decrypted);
    const parsed = JSON.parse(jsonStr);
    return parsed.chapters || [];
  }

  function promptForPin(book) {
    return new Promise((resolve) => {
      els.pinOverlay.classList.remove('hidden');
      els.pinError.classList.add('hidden');
      els.pinInput.value = '';
      setTimeout(() => els.pinInput.focus(), 60);

      const onSubmit = async (e) => {
        e.preventDefault();
        const pin = els.pinInput.value.trim();
        if (!pin) return;
        try {
          const chapters = await decryptChapters(book.crypto, pin);
          try {
            localStorage.setItem(PIN_CACHE_KEY, pin);
          } catch {}
          els.pinForm.removeEventListener('submit', onSubmit);
          els.pinOverlay.classList.add('hidden');
          resolve(chapters);
        } catch {
          els.pinError.classList.remove('hidden');
          els.pinInput.select();
        }
      };

      els.pinForm.addEventListener('submit', onSubmit);
    });
  }

  // ---------- Preview IndexedDB loader (from /armar/) ----------

  function loadPreviewFromIDB() {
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
        const tx = db.transaction(PREVIEW_STORE, 'readonly');
        const getReq = tx.objectStore(PREVIEW_STORE).get('current');
        getReq.onsuccess = () => resolve(getReq.result || null);
        getReq.onerror = () => reject(getReq.error);
      };
    });
  }

  // ---------- Book Loading & Rendering ----------

  async function loadBook() {
    let bookData = null;
    let coverUrl = './libro/cover.png';

    if (state.isPreview) {
      try {
        const preview = await loadPreviewFromIDB();
        if (preview && preview.book) {
          bookData = preview.book;
          if (preview.coverDataUrl) coverUrl = preview.coverDataUrl;
          els.previewPill.classList.remove('hidden');
        }
      } catch {}
    }

    if (!bookData) {
      const res = await fetch('./libro/book.json', { cache: 'no-cache' });
      if (!res.ok) throw new Error('No se pudo cargar el libro');
      bookData = await res.json();
      const ver = encodeURIComponent(bookData.updatedAt || bookData.bookId || '1');
      coverUrl = `./libro/cover.png?v=${ver}`;
    }

    state.book = bookData;
    document.title = bookData.title || 'Mi Libro';
    els.coverImg.src = coverUrl;
    els.coverTitle.textContent = bookData.title || 'Mi Libro';
    els.coverAuthor.textContent = bookData.author || '';

    const mins = bookData.readingMinutes || 0;
    const chCount = bookData.chapterCount || (bookData.chapters ? bookData.chapters.length : 0);
    const metaParts = [];
    if (chCount) metaParts.push(`${chCount} ${chCount === 1 ? 'capítulo' : 'capítulos'}`);
    if (mins >= 60) {
      const h = Math.floor(mins / 60);
      const m = mins % 60;
      metaParts.push(`~${h} h ${m > 0 ? `${m} min` : ''}`.trim());
    } else if (mins > 0) {
      metaParts.push(`~${mins} min de lectura`);
    }
    els.coverMetaSub.textContent = metaParts.join(' · ');

    if (bookData.encrypted && bookData.crypto) {
      let unlocked = null;
      try {
        const savedPin = localStorage.getItem(PIN_CACHE_KEY);
        if (savedPin) {
          unlocked = await decryptChapters(bookData.crypto, savedPin);
        }
      } catch {
        unlocked = null;
      }
      state.chapters = unlocked || (await promptForPin(bookData));
    } else {
      state.chapters = bookData.chapters || [];
    }

    renderBookContent();
    renderToc();
    refreshCoverProgress();

    const saved = loadProgress();
    if (!state.prefs.openOnCover && saved && saved.percent > 0 && !state.isPreview) {
      openReader(true);
    }

    if (!state.isPreview && state.sync.token) {
      syncProgress({ reason: 'load', silent: true });
    }
  }

  function renderBookContent() {
    const frag = document.createDocumentFragment();

    state.chapters.forEach((ch, idx) => {
      const sec = document.createElement('section');
      sec.className = 'chapter-section';
      sec.id = ch.id || `ch-${idx}`;
      sec.dataset.chapterIndex = String(idx);

      if (ch.title && !ch.hideHeading) {
        const h = document.createElement('h2');
        h.className = 'chapter-heading';
        h.textContent = ch.title;
        sec.appendChild(h);
      }

      const body = document.createElement('div');
      body.className = 'chapter-body';
      body.innerHTML = ch.html || '';
      sec.appendChild(body);
      frag.appendChild(sec);
    });

    const endCard = document.createElement('div');
    endCard.className = 'book-end-card';
    endCard.innerHTML = `
      <div class="book-end-ornament">✦ ✦ ✦</div>
      <p class="book-end-title">Fin de la lectura</p>
      <p class="book-end-sub">${escapeHtml(state.book?.title || '')}</p>
      <button type="button" class="book-end-btn" id="end-back-cover">Volver a la portada</button>
    `;
    frag.appendChild(endCard);

    els.bookContent.innerHTML = '';
    els.bookContent.appendChild(frag);

    const endBtn = document.getElementById('end-back-cover');
    if (endBtn) endBtn.addEventListener('click', showCover);
  }

  function escapeHtml(str) {
    return String(str).replace(/[&<>"']/g, (m) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[m]));
  }

  function renderToc() {
    els.tocList.innerHTML = '';
    const frag = document.createDocumentFragment();
    state.chapters.forEach((ch, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'toc-item';
      btn.dataset.chapterIndex = String(idx);
      btn.innerHTML = `
        <span>${escapeHtml(ch.title || `Capítulo ${idx + 1}`)}</span>
        <span class="toc-item-num">${idx + 1}</span>
      `;
      btn.addEventListener('click', () => {
        closeSheets();
        jumpToChapter(idx);
      });
      frag.appendChild(btn);
    });
    els.tocList.appendChild(frag);
  }

  function updateTocActive(idx) {
    els.tocList.querySelectorAll('.toc-item').forEach((item) => {
      item.classList.toggle('active', Number(item.dataset.chapterIndex) === idx);
    });
  }

  function refreshCoverProgress() {
    const saved = loadProgress();
    if (saved && typeof saved.percent === 'number' && saved.percent > 0.5) {
      const pct = Math.min(100, Math.round(saved.percent));
      const chName = state.chapters[saved.chapterIdx]?.title || '';
      els.coverProgressWrap.classList.remove('hidden');
      els.coverProgressFill.style.width = `${pct}%`;
      els.coverProgressLabel.textContent = chName ? `${pct}% leído · ${chName}` : `${pct}% leído`;
      els.coverReadCtaText.textContent = pct >= 99 ? 'Volver a leer' : 'Continuar leyendo';
    } else {
      els.coverProgressWrap.classList.add('hidden');
      els.coverReadCtaText.textContent = 'Empezar a leer';
    }
  }

  // ---------- Reading Position & Scroll Tracking ----------

  function captureReadingAnchor() {
    const sections = els.bookContent.querySelectorAll('.chapter-section');
    if (!sections.length) return null;

    const probeY = 96;
    let activeSec = sections[0];
    for (const sec of sections) {
      const rect = sec.getBoundingClientRect();
      if (rect.top <= probeY) {
        activeSec = sec;
      } else {
        break;
      }
    }

    const chapterIdx = Number(activeSec.dataset.chapterIndex) || 0;
    const blocks = activeSec.querySelectorAll('.chapter-body > *');
    let blockIdx = 0;
    let offsetInBlock = 0;

    for (let i = 0; i < blocks.length; i++) {
      const r = blocks[i].getBoundingClientRect();
      if (r.bottom >= probeY) {
        blockIdx = i;
        offsetInBlock = Math.max(0, Math.min(1, (probeY - r.top) / Math.max(1, r.height)));
        break;
      }
      blockIdx = i;
    }

    const maxScroll = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
    const percent = Math.max(0, Math.min(100, (window.scrollY / maxScroll) * 100));

    return { chapterIdx, blockIdx, offsetInBlock, percent };
  }

  function scrollToAnchor(anchor, smooth = false) {
    state.suppressAutoHide = true;
    const sec = els.bookContent.querySelector(`.chapter-section[data-chapter-index="${anchor.chapterIdx}"]`);
    if (!sec) {
      const maxScroll = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
      window.scrollTo({ top: (anchor.percent / 100) * maxScroll, behavior: smooth ? 'smooth' : 'auto' });
    } else {
      const blocks = sec.querySelectorAll('.chapter-body > *');
      const target = blocks[anchor.blockIdx] || sec;
      const rect = target.getBoundingClientRect();
      const extra = (anchor.offsetInBlock || 0) * rect.height;
      const top = Math.max(0, window.scrollY + rect.top + extra - 88);
      window.scrollTo({ top, behavior: smooth ? 'smooth' : 'auto' });
    }
    state.lastScrollY = window.scrollY;
    requestAnimationFrame(() => {
      state.lastScrollY = window.scrollY;
      setTimeout(() => { state.suppressAutoHide = false; }, 120);
    });
  }

  function updateReadingMetrics() {
    if (!state.inReader) return;
    const maxScroll = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
    const ratio = Math.max(0, Math.min(1, window.scrollY / maxScroll));
    const percent = ratio * 100;

    els.topProgressFill.style.width = `${percent.toFixed(2)}%`;
    els.bottomPercent.textContent = `${Math.round(percent)}%`;
    if (!state.isScrubbing) {
      els.progressScrubber.value = String(Math.round(ratio * 1000));
    }

    const anchor = captureReadingAnchor();
    if (anchor) {
      state.activeChapterIdx = anchor.chapterIdx;
      const chTitle = state.chapters[anchor.chapterIdx]?.title || state.book?.title || '';
      els.topbarChapter.textContent = chTitle;
      els.bottomChapterName.textContent = chTitle;
      updateTocActive(anchor.chapterIdx);

      if (!state.suppressProgressSave) {
        clearTimeout(state.saveTimer);
        state.saveTimer = setTimeout(() => {
          saveProgress(anchor);
        }, 280);
      }
    }
  }

  // ---------- View Transitions ----------

  function setHudVisible(visible) {
    state.hudVisible = visible;
    els.readerTopbar.classList.toggle('hud-hidden', !visible);
    els.readerBottombar.classList.toggle('hud-hidden', !visible);
  }

  function openReader(restoreSaved = true) {
    state.inReader = true;
    if (restoreSaved) state.suppressProgressSave = true;
    els.coverView.classList.add('hidden');
    els.readerView.classList.remove('hidden');
    els.topProgressTrack.classList.remove('hidden');
    setHudVisible(true);

    requestAnimationFrame(() => {
      if (restoreSaved) {
        const saved = loadProgress();
        if (saved && saved.percent > 0.5 && saved.percent < 99.2) {
          scrollToAnchor(saved, false);
        } else {
          window.scrollTo(0, 0);
        }
      }
      state.lastScrollY = window.scrollY;
      updateReadingMetrics();
      if (restoreSaved) {
        setTimeout(() => {
          state.suppressProgressSave = false;
        }, 450);
      }
    });
  }

  function showCover() {
    if (state.inReader) {
      if (!state.suppressProgressSave && state.sync.dirty) {
        const anchor = captureReadingAnchor();
        if (anchor) saveProgress(anchor);
      }
      flushCloudPush({ keepalive: false });
    }
    state.inReader = false;
    els.readerView.classList.add('hidden');
    els.topProgressTrack.classList.add('hidden');
    els.coverView.classList.remove('hidden');
    window.scrollTo(0, 0);
    refreshCoverProgress();
  }

  function jumpToChapter(idx) {
    if (!state.inReader) {
      openReader(false);
    }
    requestAnimationFrame(() => {
      const sec = els.bookContent.querySelector(`.chapter-section[data-chapter-index="${idx}"]`);
      if (sec) {
        const top = Math.max(0, window.scrollY + sec.getBoundingClientRect().top - 64);
        window.scrollTo({ top, behavior: 'smooth' });
      }
      setHudVisible(false);
    });
  }

  // ---------- Sheets ----------

  function openSheet(sheetEl) {
    els.sheetBackdrop.classList.remove('hidden');
    els.tocSheet.classList.add('hidden');
    els.settingsSheet.classList.add('hidden');
    sheetEl.classList.remove('hidden');
    if (sheetEl === els.settingsSheet) {
      refreshSyncUI();
    }
  }

  function closeSheets() {
    els.sheetBackdrop.classList.add('hidden');
    els.tocSheet.classList.add('hidden');
    els.settingsSheet.classList.add('hidden');
  }

  // ---------- Event Wiring ----------

  function bindEvents() {
    els.coverOpenBtn.addEventListener('click', () => openReader(true));
    els.coverReadCta.addEventListener('click', () => openReader(true));
    els.backCoverBtn.addEventListener('click', showCover);

    els.coverTocBtn.addEventListener('click', () => openSheet(els.tocSheet));
    els.readerTocBtn.addEventListener('click', () => openSheet(els.tocSheet));
    els.coverSettingsBtn.addEventListener('click', () => openSheet(els.settingsSheet));
    els.readerSettingsBtn.addEventListener('click', () => openSheet(els.settingsSheet));

    els.tocCloseBtn.addEventListener('click', closeSheets);
    els.settingsCloseBtn.addEventListener('click', closeSheets);
    els.sheetBackdrop.addEventListener('click', closeSheets);

    // Tap text to toggle HUD gently (ignore text selection or links)
    let pointerDownPos = null;
    els.bookContent.addEventListener('pointerdown', (e) => {
      pointerDownPos = { x: e.clientX, y: e.clientY };
    });
    els.bookContent.addEventListener('click', (e) => {
      if (e.target.closest('a, button')) return;
      const sel = window.getSelection();
      if (sel && sel.toString().trim().length > 0) return;
      if (pointerDownPos) {
        const dx = Math.abs(e.clientX - pointerDownPos.x);
        const dy = Math.abs(e.clientY - pointerDownPos.y);
        if (dx > 10 || dy > 10) return;
      }
      setHudVisible(!state.hudVisible);
    });

    // Auto-hide HUD when scrolling downward comfortably
    let scrollTick = false;
    window.addEventListener('scroll', () => {
      if (!state.inReader) return;
      if (!scrollTick) {
        scrollTick = true;
        requestAnimationFrame(() => {
          scrollTick = false;
          const y = window.scrollY;
          const delta = y - state.lastScrollY;
          const sheetOpen = !els.sheetBackdrop.classList.contains('hidden');
          if (y < 40) {
            setHudVisible(true);
          } else if (delta > 18 && state.hudVisible && !state.isScrubbing && !state.suppressAutoHide && !sheetOpen) {
            setHudVisible(false);
          }
          state.lastScrollY = y;
          updateReadingMetrics();
        });
      }
    }, { passive: true });

    // Bottom progress scrubber
    els.progressScrubber.addEventListener('pointerdown', () => { state.isScrubbing = true; });
    els.progressScrubber.addEventListener('pointerup', () => { state.isScrubbing = false; });
    els.progressScrubber.addEventListener('input', () => {
      const ratio = Number(els.progressScrubber.value) / 1000;
      const maxScroll = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
      window.scrollTo(0, ratio * maxScroll);
      updateReadingMetrics();
    });

    // Settings controls
    document.querySelectorAll('[data-set-theme]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.prefs.theme = btn.dataset.setTheme;
        applyPrefs();
        savePrefs();
      });
    });

    els.fontDecBtn.addEventListener('click', () => {
      withAnchorPreserved(() => {
        state.prefs.fontSize = Math.max(15, state.prefs.fontSize - 1);
        applyPrefs();
        savePrefs();
      });
    });

    els.fontIncBtn.addEventListener('click', () => {
      withAnchorPreserved(() => {
        state.prefs.fontSize = Math.min(28, state.prefs.fontSize + 1);
        applyPrefs();
        savePrefs();
      });
    });

    document.querySelectorAll('[data-set-lh]').forEach((btn) => {
      btn.addEventListener('click', () => {
        withAnchorPreserved(() => {
          state.prefs.lineHeight = btn.dataset.setLh;
          applyPrefs();
          savePrefs();
        });
      });
    });

    document.querySelectorAll('[data-set-font]').forEach((btn) => {
      btn.addEventListener('click', () => {
        withAnchorPreserved(() => {
          state.prefs.font = btn.dataset.setFont;
          applyPrefs();
          savePrefs();
        });
      });
    });

    els.toggleOpenCover.addEventListener('change', () => {
      state.prefs.openOnCover = els.toggleOpenCover.checked;
      savePrefs();
    });

    // Cross-device sync controls inside Settings
    if (els.syncSaveBtn) {
      els.syncSaveBtn.addEventListener('click', async () => {
        const token = els.syncTokenInput.value.trim();
        if (!token) {
          setSyncMsg('Pega tu llave privada de GitHub primero.', 'err');
          els.syncTokenInput.focus();
          return;
        }
        els.syncSaveBtn.disabled = true;
        setSyncMsg('Comprobando llave…');
        const prevToken = state.sync.token;
        state.sync.token = token;
        try {
          const info = await ghSyncFetch(`/repos/${state.sync.owner}/${state.sync.repo}`);
          if (info.permissions && info.permissions.push === false) {
            throw new Error('La llave solo tiene permiso de lectura. Activa "Contents: Read and write".');
          }
          state.sync.editing = false;
          state.sync.remoteSha = null;
          saveSyncToken(token);
          await syncProgress({ reason: 'connect', silent: false });
        } catch (err) {
          state.sync.token = prevToken;
          setSyncMsg(`No se pudo conectar: ${err?.message || 'revisa tu llave'}`, 'err');
        } finally {
          els.syncSaveBtn.disabled = false;
          refreshSyncUI();
        }
      });
    }

    if (els.syncNowBtn) {
      els.syncNowBtn.addEventListener('click', async () => {
        els.syncNowBtn.disabled = true;
        setSyncMsg('Sincronizando…');
        try {
          if (state.inReader && !state.suppressProgressSave) {
            const anchor = captureReadingAnchor();
            if (anchor && positionsDiffer(anchor, loadProgress())) {
              saveProgress(anchor);
            }
          }
          await syncProgress({ reason: 'manual', silent: false });
        } finally {
          els.syncNowBtn.disabled = false;
          refreshSyncUI();
        }
      });
    }

    if (els.syncEditBtn) {
      els.syncEditBtn.addEventListener('click', () => {
        state.sync.editing = true;
        setSyncMsg('');
        refreshSyncUI();
        els.syncTokenInput.focus();
      });
    }

    if (els.syncCancelBtn) {
      els.syncCancelBtn.addEventListener('click', () => {
        state.sync.editing = false;
        setSyncMsg('');
        refreshSyncUI();
      });
    }

    if (els.syncDisconnectBtn) {
      els.syncDisconnectBtn.addEventListener('click', () => {
        state.sync.editing = false;
        state.sync.remoteSha = null;
        state.sync.remoteData = null;
        state.sync.dirty = false;
        state.sync.lastSyncedAt = 0;
        saveSyncToken('');
        setSyncMsg('Sincronización desconectada en este dispositivo.');
      });
    }

    // Save & sync immediately when app backgrounds or returns to foreground on iOS/Mac
    const flushOnExit = () => {
      if (state.inReader && !state.suppressProgressSave) {
        const anchor = captureReadingAnchor();
        if (anchor && positionsDiffer(anchor, loadProgress())) {
          saveProgress(anchor);
        }
      }
      flushCloudPush({ keepalive: true });
    };

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        flushOnExit();
      } else if (document.visibilityState === 'visible') {
        syncProgress({ reason: 'resume', silent: true });
      }
    });

    window.addEventListener('pagehide', flushOnExit);
    window.addEventListener('online', () => {
      syncProgress({ reason: 'online', silent: true });
    });

    // Keyboard escape to close sheets
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') closeSheets();
    });
  }

  // ---------- Register Service Worker ----------

  function registerSW() {
    if ('serviceWorker' in navigator && !state.isPreview) {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    }
  }

  // ---------- Init ----------

  loadPrefs();
  loadSyncConfig();
  bindEvents();
  registerSW();
  loadBook().catch((err) => {
    els.coverTitle.textContent = 'No se pudo abrir el libro';
    els.coverAuthor.textContent = err?.message || 'Revisa tu conexión e intenta de nuevo.';
  });
})();
