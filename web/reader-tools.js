export const MIN_ZOOM = 10;
export const MAX_ZOOM = 200;
export const ZOOM_STEP = 10;
export const DEFAULT_ZOOM = 100;

export function normalizeZoom(value) {
  if (value === null || value === undefined || typeof value === 'boolean') return DEFAULT_ZOOM;
  if (typeof value === 'string' && value.trim() === '') return DEFAULT_ZOOM;
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return DEFAULT_ZOOM;
  const snapped = Math.round(numeric / ZOOM_STEP) * ZOOM_STEP;
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, snapped));
}

export function zoomKeyFor(bookId) {
  return 'pagekeep-zoom-' + bookId;
}

export function readBookZoom(bookId, storage = localStorage) {
  if (!bookId) return DEFAULT_ZOOM;
  try {
    const raw = storage.getItem(zoomKeyFor(bookId));
    return raw === null ? DEFAULT_ZOOM : normalizeZoom(raw);
  } catch {
    return DEFAULT_ZOOM;
  }
}

export function saveBookZoom(bookId, percent, storage = localStorage) {
  const value = normalizeZoom(percent);
  if (!bookId) return value;
  const key = zoomKeyFor(bookId);
  try {
    if (value === DEFAULT_ZOOM) storage.removeItem(key);
    else storage.setItem(key, String(value));
  } catch {}
  return value;
}

export function viewerBridgeScript(token, initialZoom = DEFAULT_ZOOM) {
  const safeToken = JSON.stringify(token).replace(/</g, '\\u003c');
  const safeZoom = normalizeZoom(initialZoom);
  return `(() => {
    const token = ${safeToken};
    const send = data => parent.postMessage({pagekeep: token, ...data}, '*');
    const MIN_ZOOM = ${MIN_ZOOM};
    const MAX_ZOOM = ${MAX_ZOOM};
    const MAX_MATCHES = 2000;
    const SCROLL_THRESHOLD = 16;
    const FIND_STYLE_ATTR = 'data-pagekeep-find-style';
    const FIND_MARK_ATTR = 'data-pagekeep-find';
    const FIND_CURRENT_ATTR = 'data-pagekeep-find-current';
    const SKIP_SELECTOR = 'script,style,noscript,template,textarea,input,select,option,iframe,object,canvas,svg,math';
    const supportsCustomHighlight = typeof CSS !== 'undefined' && Boolean(CSS.highlights) && typeof Highlight === 'function';
    const supportsCssZoom = typeof CSS !== 'undefined' && typeof CSS.supports === 'function' && CSS.supports('zoom', '0.5');
    const scrollPositions = new WeakMap();
    let viewportY = 0;
    // Changing the toolbar height can clamp scroll at the end of a book.
    addEventListener('resize', () => { viewportY = Math.max(0, scrollY); });
    addEventListener('scroll', event => {
      const target = event.target;
      const viewport = target === document || target === window;
      if (!viewport && (!(target instanceof HTMLElement) || target.scrollHeight <= target.clientHeight)) return;
      const y = Math.max(0, viewport ? scrollY : target.scrollTop);
      const previous = viewport ? viewportY : (scrollPositions.get(target) ?? 0);
      if (y === previous || (y !== 0 && Math.abs(y - previous) < SCROLL_THRESHOLD)) return;
      if (viewport) viewportY = y;
      else scrollPositions.set(target, y);
      send({readerScroll: y < previous ? 'up' : 'down'});
    }, {capture: true, passive: true});
    addEventListener('keydown', event => {
      if (event.key === 'Escape') send({readerScroll: 'up'});
    });
    let activeQuery = '';
    let activeMatches = [];
    let currentIndex = -1;
    let activeTruncated = false;

    function clampZoom(value) {
      const numeric = Number(value);
      if (!Number.isFinite(numeric)) return 100;
      return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.round(numeric / ${ZOOM_STEP}) * ${ZOOM_STEP}));
    }

    function applyZoom(percent) {
      const value = clampZoom(percent);
      const root = document.documentElement;
      if (!root) return;
      if (supportsCssZoom) {
        root.style.zoom = value === 100 ? '' : String(value / 100);
        root.style.transform = '';
        root.style.transformOrigin = '';
        root.style.width = '';
      } else {
        root.style.zoom = '';
        if (value === 100) {
          root.style.transform = '';
          root.style.transformOrigin = '';
          root.style.width = '';
        } else {
          root.style.transformOrigin = '0 0';
          root.style.transform = 'scale(' + (value / 100) + ')';
          root.style.width = (10000 / value) + '%';
        }
      }
    }

    function ensureFindStyle() {
      if (document.querySelector('style[' + FIND_STYLE_ATTR + ']')) return;
      const style = document.createElement('style');
      style.setAttribute(FIND_STYLE_ATTR, '');
      style.textContent = '::highlight(pagekeep-find){background-color:#fde047;color:#111}' +
        '::highlight(pagekeep-find-current){background-color:#fb923c;color:#111}' +
        'mark[' + FIND_MARK_ATTR + ']{background:#fde047;color:#111;border-radius:2px;padding:0}' +
        'mark[' + FIND_CURRENT_ATTR + ']{background:#fb923c;color:#111;outline:2px solid #c2410c}';
      (document.head || document.documentElement).append(style);
    }

    function hasHighlights() {
      return activeMatches.length > 0;
    }

    function isConnectedTarget(target) {
      if (!target) return false;
      if (supportsCustomHighlight) {
        return Boolean(target.startContainer && target.startContainer.isConnected &&
          target.endContainer && target.endContainer.isConnected);
      }
      return Boolean(target.isConnected);
    }

    function clearHighlights(resetQuery = false) {
      if (supportsCustomHighlight) {
        CSS.highlights.delete('pagekeep-find');
        CSS.highlights.delete('pagekeep-find-current');
      } else if (activeMatches.length) {
        const parents = new Set();
        for (const mark of activeMatches) {
          const parent = mark.parentNode;
          if (!parent) continue;
          parents.add(parent);
          while (mark.firstChild) parent.insertBefore(mark.firstChild, mark);
          parent.removeChild(mark);
        }
        for (const parent of parents) {
          try { parent.normalize(); } catch {}
        }
      }
      activeMatches = [];
      currentIndex = -1;
      activeTruncated = false;
      if (resetQuery) activeQuery = '';
    }

    function reportFind() {
      send({
        findResult: {
          total: activeMatches.length,
          current: activeMatches.length ? currentIndex + 1 : 0,
          truncated: activeTruncated
        }
      });
    }

    function scrollMatchIntoView(target) {
      if (!target) return;
      const el = target.nodeType === 1 ? target : target.startContainer?.parentElement;
      try {
        if (el && el.getBoundingClientRect().height <= window.innerHeight * 0.9) {
          el.scrollIntoView({block: 'center', inline: 'nearest'});
          return;
        }
        const rect = target.getBoundingClientRect();
        if (rect && (rect.width || rect.height || rect.top || rect.left)) {
          window.scrollBy(0, rect.top - window.innerHeight / 2 + rect.height / 2);
          return;
        }
      } catch {}
      el?.scrollIntoView?.({block: 'center', inline: 'nearest'});
    }

    function paintCurrentMatch(shouldScroll = true) {
      if (!activeMatches.length) return;
      const target = activeMatches[currentIndex];
      if (supportsCustomHighlight) {
        const all = new Highlight(...activeMatches);
        CSS.highlights.set('pagekeep-find', all);
        if (target) {
          CSS.highlights.set('pagekeep-find-current', new Highlight(target));
        } else {
          CSS.highlights.delete('pagekeep-find-current');
        }
      } else {
        for (let i = 0; i < activeMatches.length; i++) {
          if (i === currentIndex) activeMatches[i].setAttribute(FIND_CURRENT_ATTR, '');
          else activeMatches[i].removeAttribute(FIND_CURRENT_ATTR);
        }
      }
      if (shouldScroll) scrollMatchIntoView(target);
    }

    function collectMatches(query) {
      const results = [];
      let truncated = false;
      if (!document.body) return {results, truncated};
      const needle = query.toLocaleLowerCase();
      if (!needle) return {results, truncated};
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
        acceptNode(node) {
          if (!node.nodeValue || !node.nodeValue.trim()) return NodeFilter.FILTER_REJECT;
          const parent = node.parentElement;
          if (!parent || parent.closest(SKIP_SELECTOR)) return NodeFilter.FILTER_REJECT;
          if (parent.hasAttribute('data-pagekeep-find')) return NodeFilter.FILTER_REJECT;
          const style = getComputedStyle(parent);
          if (style.display === 'none' || style.visibility === 'hidden') return NodeFilter.FILTER_REJECT;
          if (parent.getClientRects().length === 0) return NodeFilter.FILTER_REJECT;
          return NodeFilter.FILTER_ACCEPT;
        }
      });
      while (walker.nextNode()) {
        const node = walker.currentNode;
        const text = node.nodeValue;
        const lower = text.toLocaleLowerCase();
        let pos = 0;
        while (pos <= lower.length - needle.length) {
          const idx = lower.indexOf(needle, pos);
          if (idx < 0) break;
          if (results.length >= MAX_MATCHES) {
            truncated = true;
            return {results, truncated};
          }
          const end = Math.min(text.length, idx + needle.length);
          results.push({node, start: idx, end});
          pos = Math.max(idx + needle.length, idx + 1);
        }
      }
      return {results, truncated};
    }

    function runFind(query) {
      const cleaned = typeof query === 'string' ? query.trim() : '';
      clearHighlights(false);
      activeQuery = cleaned;
      if (!cleaned) {
        reportFind();
        return;
      }
      ensureFindStyle();
      const {results, truncated} = collectMatches(cleaned);
      activeTruncated = truncated;
      if (!results.length) {
        reportFind();
        return;
      }
      if (supportsCustomHighlight) {
        activeMatches = results.map(({node, start, end}) => {
          const range = document.createRange();
          range.setStart(node, start);
          range.setEnd(node, end);
          return range;
        });
      } else {
        const marks = new Array(results.length);
        for (let i = results.length - 1; i >= 0; i--) {
          const {node, start, end} = results[i];
          const matchNode = node.splitText(start);
          matchNode.splitText(end - start);
          const mark = document.createElement('mark');
          mark.setAttribute(FIND_MARK_ATTR, '');
          matchNode.parentNode.insertBefore(mark, matchNode);
          mark.appendChild(matchNode);
          marks[i] = mark;
        }
        activeMatches = marks;
      }
      currentIndex = 0;
      paintCurrentMatch(true);
      reportFind();
    }

    function stepFind(delta) {
      if (!activeQuery) return;
      if (!activeMatches.length || !isConnectedTarget(activeMatches[currentIndex])) {
        runFind(activeQuery);
        return;
      }
      const step = Number(delta) < 0 ? -1 : 1;
      currentIndex = (currentIndex + step + activeMatches.length) % activeMatches.length;
      paintCurrentMatch(true);
      reportFind();
    }

    applyZoom(${safeZoom});

    addEventListener('message', event => {
      if (event.source !== parent || event.data?.pagekeep !== token) return;
      const request = event.data.request;
      if (request === 'reading-style' && typeof event.data.css === 'string') {
        let style = document.head.querySelector('style[data-pagekeep-reading-style]');
        if (!style) {
          style = document.createElement('style');
          style.setAttribute('data-pagekeep-reading-style', '');
          document.head.append(style);
        }
        style.textContent = event.data.css;
      } else if (request === 'zoom') {
        const raw = event.data.percent ?? (Number.isFinite(Number(event.data.scale)) ? Number(event.data.scale) * 100 : undefined);
        applyZoom(raw);
      } else if (request === 'find') {
        runFind(event.data.query);
      } else if (request === 'find-step') {
        stepFind(event.data.delta);
      } else if (request === 'find-clear') {
        clearHighlights(true);
        reportFind();
      }
    });

    addEventListener('keydown', event => {
      const mod = event.ctrlKey || event.metaKey;
      if (mod && !event.altKey) {
        const key = event.key.toLowerCase();
        if (key === 'f') {
          event.preventDefault();
          send({shortcut: 'find'});
        } else if (key === '+' || key === '=') {
          event.preventDefault();
          send({shortcut: 'zoom-in'});
        } else if (key === '-' || key === '_') {
          event.preventDefault();
          send({shortcut: 'zoom-out'});
        } else if (key === '0') {
          event.preventDefault();
          send({shortcut: 'zoom-reset'});
        }
        return;
      }
      if (event.key === 'Escape' && hasHighlights()) {
        send({shortcut: 'escape'});
      }
    });
  })();`;
}

export function createReaderTools({elements, getSession, getFrame, isReaderActive}) {
  const {
    findToggle, findBar, findInput, findCount, findPrev, findNext, findClose,
    zoomToggle, zoomBar, zoomOut, zoomRange, zoomIn, zoomReset, zoomClose,
    settingsZoom, settingsZoomValue
  } = elements;

  let bookId = null;
  let isLocal = false;
  let sharedBookId = null;
  let zoom = DEFAULT_ZOOM;
  let findQuery = '';
  let lastSentQuery = '';
  let findTotal = 0;
  let findCurrent = 0;
  let findTruncated = false;
  let findDebounceTimer;
  let enabled = false;

  function post(payload) {
    const session = getSession();
    const frame = getFrame();
    if (!session?.token || !frame?.contentWindow) return;
    frame.contentWindow.postMessage({pagekeep: session.token, ...payload}, '*');
  }

  function renderFindStatus() {
    if (!findQuery.trim()) {
      findCount.textContent = '';
      findPrev.disabled = true;
      findNext.disabled = true;
      return;
    }
    if (!findTotal) {
      findCount.textContent = '0 / 0';
      findPrev.disabled = true;
      findNext.disabled = true;
      return;
    }
    findCount.textContent = findCurrent + ' / ' + findTotal + (findTruncated ? '+' : '');
    findPrev.disabled = false;
    findNext.disabled = false;
  }

  function renderZoom() {
    const label = zoom + '%';
    zoomToggle.textContent = label;
    zoomToggle.setAttribute('aria-label', '縮放比例 ' + label);
    zoomRange.value = String(zoom);
    settingsZoom.value = String(zoom);
    settingsZoomValue.textContent = label;
    zoomOut.disabled = !enabled || zoom <= MIN_ZOOM;
    zoomIn.disabled = !enabled || zoom >= MAX_ZOOM;
    zoomReset.disabled = !enabled || zoom === DEFAULT_ZOOM;
    zoomRange.disabled = !enabled;
    settingsZoom.disabled = !enabled;
  }

  function applyZoom(nextPercent) {
    zoom = normalizeZoom(nextPercent);
    if (isLocal && bookId) saveBookZoom(bookId, zoom);
    renderZoom();
    post({request: 'zoom', percent: zoom});
  }

  function sendFind(query) {
    clearTimeout(findDebounceTimer);
    findQuery = query;
    const trimmed = query.trim();
    lastSentQuery = trimmed;
    if (!trimmed) {
      findTotal = 0;
      findCurrent = 0;
      findTruncated = false;
      renderFindStatus();
      post({request: 'find-clear'});
      return;
    }
    post({request: 'find', query: trimmed});
  }

  function closeFindBar(restoreFocus = false) {
    clearTimeout(findDebounceTimer);
    const wasOpen = !findBar.hidden;
    findBar.hidden = true;
    findToggle.setAttribute('aria-expanded', 'false');
    if (wasOpen || lastSentQuery) {
      findQuery = '';
      lastSentQuery = '';
      findTotal = 0;
      findCurrent = 0;
      findTruncated = false;
      findInput.value = '';
      renderFindStatus();
      post({request: 'find-clear'});
    }
    if (restoreFocus && !findToggle.disabled) findToggle.focus();
  }

  function closeZoomBar(restoreFocus = false) {
    zoomBar.hidden = true;
    zoomToggle.setAttribute('aria-expanded', 'false');
    if (restoreFocus && !zoomToggle.disabled) zoomToggle.focus();
  }

  function openFindBar() {
    if (!enabled) return;
    closeZoomBar(false);
    findBar.hidden = false;
    findToggle.setAttribute('aria-expanded', 'true');
    findInput.focus();
    findInput.select();
  }

  function openZoomBar() {
    if (!enabled) return;
    closeFindBar(false);
    zoomBar.hidden = false;
    zoomToggle.setAttribute('aria-expanded', 'true');
  }

  function prepareBook(book, local) {
    isLocal = Boolean(local);
    if (isLocal) {
      bookId = book?.id || null;
      sharedBookId = null;
      zoom = readBookZoom(bookId);
    } else {
      bookId = null;
      const nextSharedId = book?.id || null;
      if (sharedBookId !== nextSharedId) {
        sharedBookId = nextSharedId;
        zoom = DEFAULT_ZOOM;
      }
    }
    clearTimeout(findDebounceTimer);
    findBar.hidden = true;
    zoomBar.hidden = true;
    findToggle.setAttribute('aria-expanded', 'false');
    zoomToggle.setAttribute('aria-expanded', 'false');
    findQuery = '';
    lastSentQuery = '';
    findTotal = 0;
    findCurrent = 0;
    findTruncated = false;
    findInput.value = '';
    renderFindStatus();
    renderZoom();
    return zoom;
  }

  function setEnabled(nextEnabled) {
    enabled = Boolean(nextEnabled);
    findToggle.disabled = !enabled;
    zoomToggle.disabled = !enabled;
    if (!enabled) {
      closeFindBar(false);
      closeZoomBar(false);
    }
    renderZoom();
  }

  function handleShortcut(shortcut) {
    if (!enabled || !isReaderActive() || document.querySelector('dialog[open]')) return false;
    if (shortcut === 'find') {
      openFindBar();
      return true;
    }
    if (shortcut === 'zoom-in') {
      applyZoom(zoom + ZOOM_STEP);
      return true;
    }
    if (shortcut === 'zoom-out') {
      applyZoom(zoom - ZOOM_STEP);
      return true;
    }
    if (shortcut === 'zoom-reset') {
      applyZoom(DEFAULT_ZOOM);
      return true;
    }
    if (shortcut === 'escape') {
      if (!findBar.hidden) closeFindBar(true);
      else if (!zoomBar.hidden) closeZoomBar(true);
      return true;
    }
    return false;
  }

  function handleMessage(data) {
    if (data?.findResult && typeof data.findResult === 'object') {
      findTotal = Math.max(0, Number(data.findResult.total) || 0);
      findCurrent = Math.max(0, Number(data.findResult.current) || 0);
      findTruncated = Boolean(data.findResult.truncated);
      renderFindStatus();
      return true;
    }
    if (typeof data?.shortcut === 'string') {
      return handleShortcut(data.shortcut);
    }
    return false;
  }

  findToggle.addEventListener('click', () => {
    if (!findBar.hidden) closeFindBar(true);
    else openFindBar();
  });
  zoomToggle.addEventListener('click', () => {
    if (!zoomBar.hidden) closeZoomBar(true);
    else openZoomBar();
  });
  findClose.addEventListener('click', () => closeFindBar(true));
  zoomClose.addEventListener('click', () => closeZoomBar(true));

  findInput.addEventListener('input', () => {
    findQuery = findInput.value;
    clearTimeout(findDebounceTimer);
    if (!findQuery.trim()) {
      sendFind('');
      return;
    }
    findDebounceTimer = setTimeout(() => sendFind(findInput.value), 120);
  });
  findInput.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
      event.preventDefault();
      closeFindBar(true);
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      const trimmed = findInput.value.trim();
      if (!trimmed) {
        sendFind('');
      } else if (trimmed !== lastSentQuery) {
        sendFind(trimmed);
      } else {
        post({request: 'find-step', delta: event.shiftKey ? -1 : 1});
      }
    }
  });
  findPrev.addEventListener('click', () => post({request: 'find-step', delta: -1}));
  findNext.addEventListener('click', () => post({request: 'find-step', delta: 1}));

  zoomOut.addEventListener('click', () => applyZoom(zoom - ZOOM_STEP));
  zoomIn.addEventListener('click', () => applyZoom(zoom + ZOOM_STEP));
  zoomReset.addEventListener('click', () => applyZoom(DEFAULT_ZOOM));
  zoomRange.addEventListener('input', () => applyZoom(zoomRange.value));
  settingsZoom.addEventListener('input', () => applyZoom(settingsZoom.value));

  window.addEventListener('keydown', event => {
    if (!enabled || !isReaderActive() || document.querySelector('dialog[open]') || event.altKey) return;
    const mod = event.ctrlKey || event.metaKey;
    if (mod) {
      const key = event.key.toLowerCase();
      if (key === 'f') {
        event.preventDefault();
        openFindBar();
      } else if (key === '+' || key === '=') {
        event.preventDefault();
        applyZoom(zoom + ZOOM_STEP);
      } else if (key === '-' || key === '_') {
        event.preventDefault();
        applyZoom(zoom - ZOOM_STEP);
      } else if (key === '0') {
        event.preventDefault();
        applyZoom(DEFAULT_ZOOM);
      }
      return;
    }
    if (event.key === 'Escape' && (!findBar.hidden || !zoomBar.hidden)) {
      event.preventDefault();
      if (!findBar.hidden) closeFindBar(true);
      else closeZoomBar(true);
    }
  });

  renderFindStatus();
  renderZoom();

  return {prepareBook, setEnabled, handleMessage, applyZoom, openFindBar, closeFindBar};
}
