import {authorize, connected, driveConnected, driveBackup, uploadBackup, googleConfigured, shareConfigured, shareRequest} from './cloud.js';

const $ = id => document.getElementById(id);
const colors = ['#4b6350', '#82674f', '#586477', '#84635f', '#68734b', '#594d68'];
const visibilityNames = {private: '私人', link: '連結可讀', restricted: '指定帳號'};
const database = new Promise((resolve, reject) => {
  const request = indexedDB.open('pagekeep', 1);
  request.onupgradeneeded = () => request.result.createObjectStore('books', {keyPath: 'id'});
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});
let loggedBooks = [];
let current;
let tab = 'visual';
let visualDirty = false;
let editorBaseline;
let readingBook;
let noticeTimer;
let syncTimer;
let syncQueue = Promise.resolve();
let installEvent;
let backupMessage = '';

async function records() {
  const db = await database;
  return new Promise((resolve, reject) => {
    const request = db.transaction('books').objectStore('books').getAll();
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function write(books, onlyNewer = false) {
  const db = await database;
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('books', 'readwrite');
    const store = transaction.objectStore('books');
    for (const book of books) {
      if (!onlyNewer) { store.put(book); continue; }
      const request = store.get(book.id);
      request.onsuccess = () => {
        if (!request.result || book.updated > request.result.updated) store.put(book);
      };
    }
    transaction.oncomplete = resolve;
    transaction.onabort = () => reject(transaction.error);
  });
}

function notify(message) {
  $('notice').textContent = message;
  $('notice').hidden = false;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => { $('notice').hidden = true; }, 4200);
}

function run(handler) {
  return async event => {
    try { await handler(event); }
    catch (error) { notify(error.message || '操作失敗'); }
  };
}

function action(label, handler) {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = label;
  button.onclick = run(handler);
  return button;
}

function visibleBooks() {
  const query = $('search').value.trim().toLocaleLowerCase();
  const books = loggedBooks.filter(book => !book.deleted && book.title.toLocaleLowerCase().includes(query));
  books.sort($('sort').value === 'title' ? (a, b) => a.title.localeCompare(b.title, 'zh-Hant') : (a, b) => b.updated.localeCompare(a.updated));
  return books;
}

function drawBooks() {
  const books = visibleBooks();
  const query = $('search').value.trim();
  $('count').textContent = books.length;
  $('books').replaceChildren();
  if (!books.length) {
    const empty = document.createElement('p');
    empty.className = 'empty';
    empty.textContent = query ? '找不到符合搜尋的書頁。' : '書庫目前是空的。新增書頁或匯入 HTML 開始收藏。';
    if (!query) {
      const sample = action('載入範例書頁', async () => {
        sample.disabled = true;
        try {
          await write([
            {...fresh(), title: '排版筆記', html: '<article><h1>排版筆記</h1><p>用標題、段落與引用整理想法。</p><blockquote>每次先記下一個觀察。</blockquote></article>'},
            {...fresh(), title: '互動計數器', html: '<h1>互動計數器</h1><button type="button" onclick="this.nextElementSibling.textContent = Number(this.nextElementSibling.textContent) + 1">加一</button> <output>0</output>'}
          ].map(book => ({...book, updated: new Date().toISOString()})));
          await refresh();
          scheduleBackup();
        } finally { sample.disabled = false; }
      });
      const message = document.createElement('p');
      message.textContent = empty.textContent;
      empty.replaceChildren(message, sample);
    }
    $('books').append(empty);
  }
  for (const book of books) {
    const article = document.createElement('article');
    article.className = 'book';
    const cover = action('', () => { location.href = localLink(book); });
    cover.className = 'cover';
    cover.style.setProperty('--paper', colors[parseInt(book.id.slice(0, 2), 16) % colors.length]);
    cover.setAttribute('aria-label', '閱讀 ' + book.title);
    const lettering = document.createElement('span');
    lettering.className = 'cover-inner';
    const coverText = document.createElement('span');
    coverText.className = 'cover-text';
    coverText.textContent = book.title;
    lettering.append(coverText);
    cover.append(lettering);
    const body = document.createElement('div');
    body.className = 'book-body';
    const title = document.createElement('h3');
    title.textContent = book.title;
    const info = document.createElement('p');
    info.textContent = visibilityNames[book.visibility] + ' · ' + new Date(book.updated).toLocaleDateString('zh-TW');
    const buttons = document.createElement('div');
    buttons.className = 'book-actions';
    buttons.append(action('編輯', () => edit(book)), action('分享', () => openShare(book)), action('下載', () => download(book)), action('刪除', () => remove(book)));
    body.append(title, info, buttons);
    article.append(cover, body);
    $('books').append(article);
  }
}

async function refresh() { loggedBooks = await records(); drawBooks(); }
function fresh() { return {id: crypto.randomUUID(), title: '', html: '', visibility: 'private', emails: []}; }

async function save(book) {
  await write([{...book, updated: new Date().toISOString()}]);
  await refresh();
  scheduleBackup();
}

function download(book) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([book.html], {type: 'text/html;charset=utf-8'}));
  link.download = book.title.replace(/[\\/:*?"<>|]/g, '_') + '.html';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

async function remove(book) {
  if (!confirm('刪除〈' + book.title + '〉？已分享的連結也會關閉。')) return;
  if (book.visibility !== 'private') await shareRequest(book.id, {method:'DELETE', authenticate:true});
  await save({id: book.id, deleted: true});
  notify('書頁已刪除');
}

const allowed = new Set('p div span h1 h2 h3 h4 h5 h6 b strong i em u s small sub sup pre code blockquote br hr ul ol li table thead tbody tfoot tr th td a img figure figcaption'.split(' '));
const removed = new Set('script style iframe object embed template noscript svg math form input button select textarea base link meta'.split(' '));

function safeBody(html) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const output = document.createDocumentFragment();
  function copy(parent, result) {
    for (const child of parent.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) { result.append(child.textContent); continue; }
      if (child.nodeType !== Node.ELEMENT_NODE || removed.has(child.localName)) continue;
      const tag = child.localName;
      if (!allowed.has(tag)) { copy(child, result); continue; }
      const clean = document.createElement(tag);
      if (tag === 'img') {
        const source = child.getAttribute('src') || '';
        if (/^data:image\/(?:png|jpeg|gif|webp);base64,/i.test(source)) clean.src = source;
        else { result.append(child.getAttribute('alt') || ''); continue; }
        clean.alt = child.getAttribute('alt') || '';
      }
      if (tag === 'a') {
        const href = child.getAttribute('href') || '';
        if (/^(https?:\/\/|mailto:|#)/i.test(href)) clean.setAttribute('href', href);
      }
      copy(child, clean);
      result.append(clean);
    }
  }
  copy(doc.body, output);
  return output;
}

function canEditVisually(html) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  if (doc.querySelector('script, style, link, form, button, input, select, textarea, [contenteditable]')) return false;
  const clean = document.createElement('div');
  clean.append(safeBody(html));
  return doc.body.innerHTML === clean.innerHTML;
}

function setEditorTab(mode) {
  tab = mode;
  $('visual-wrap').hidden = mode !== 'visual';
  $('source').hidden = mode !== 'source';
  $('visual-tab').setAttribute('aria-pressed', mode === 'visual');
  $('source-tab').setAttribute('aria-pressed', mode === 'source');
}

function showTab(mode) {
  if (mode === tab) return;
  if (mode === 'visual' && !canEditVisually($('source').value)) {
    $('editor-mode-note').hidden = false;
    return;
  }
  if (mode === 'source' && visualDirty) $('source').value = visualHTML();
  if (mode === 'visual') {
    $('visual').replaceChildren(safeBody($('source').value));
    visualDirty = false;
  }
  visualDirty = false;
  $('editor-mode-note').hidden = true;
  setEditorTab(mode);
}

function visualHTML() {
  const original = $('source').value;
  const clean = document.createElement('div');
  clean.append(safeBody($('visual').innerHTML));
  if (!/<(?:!doctype|html|head|body)\b/i.test(original)) return clean.innerHTML;
  const doc = new DOMParser().parseFromString(original, 'text/html');
  doc.body.innerHTML = clean.innerHTML;
  return (doc.doctype ? '<!DOCTYPE html>\n' : '') + doc.documentElement.outerHTML;
}

function edit(book, mode) {
  current = book;
  $('editor-title').textContent = book.updated ? '編輯書頁' : '新增書頁';
  const html = book.html || (book.updated ? '' : '<p></p>');
  $('book-title').value = book.title;
  $('source').value = html;
  editorBaseline = {title: book.title, html};
  visualDirty = false;
  const visual = canEditVisually(html);
  $('editor-mode-note').hidden = visual;
  setEditorTab('source');
  if (mode !== 'source' && visual) showTab('visual');
  $('editor').showModal();
}

function closeDialog(dialog) {
  if (dialog === $('editor')) {
    if (dialog.querySelector('[type="submit"]').disabled) return;
    const changed = visualDirty || $('book-title').value !== editorBaseline.title || $('source').value !== editorBaseline.html;
    if (changed) { $('editor-discard').showModal(); return; }
  }
  dialog.close();
}

document.querySelectorAll('[data-close]').forEach(button => button.onclick = () => closeDialog(button.closest('dialog')));
document.querySelectorAll('dialog').forEach(dialog => {
  dialog.addEventListener('cancel', event => { event.preventDefault(); closeDialog(dialog); });
  let onBackdrop = false;
  const outside = event => {
    if (event.target !== dialog) return false;
    const box = dialog.getBoundingClientRect();
    return event.clientX < box.left || event.clientX >= box.right || event.clientY < box.top || event.clientY >= box.bottom;
  };
  dialog.addEventListener('pointerdown', event => { onBackdrop = outside(event); });
  dialog.addEventListener('click', event => { if (onBackdrop && outside(event)) closeDialog(dialog); });
});
$('discard-edits').onclick = () => {
  $('editor-discard').close();
  $('editor').close();
};
$('new').onclick = () => edit(fresh());

function libraryLink() {
  const url = new URL('./', location.href);
  if ($('search').value) url.searchParams.set('q', $('search').value);
  if ($('sort').value === 'title') url.searchParams.set('sort', 'title');
  return url;
}

function localLink(book) {
  const url = libraryLink();
  url.searchParams.set('local', book.id);
  return url.href;
}

function updateFilters() {
  history.replaceState(null, '', libraryLink());
  drawBooks();
}

const filters = new URLSearchParams(location.search);
$('search').value = filters.get('q') || '';
$('sort').value = filters.get('sort') === 'title' ? 'title' : 'recent';
$('search').oninput = updateFilters;
$('sort').onchange = updateFilters;
document.addEventListener('keydown', event => {
  if ($('editor').open && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
    event.preventDefault();
    const form = $('edit-form');
    const submit = form.querySelector('[type="submit"]');
    if (!submit.disabled) form.requestSubmit(submit);
    return;
  }
  if ($('library').hidden || document.querySelector('dialog[open]') || event.altKey) return;
  const shortcut = (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k';
  if (!shortcut && (event.key !== '/' || event.ctrlKey || event.metaKey || event.target.closest?.('input, textarea, select, [contenteditable]'))) return;
  event.preventDefault();
  $('search').focus();
});

$('import').onclick = () => $('files').click();
$('files').onchange = run(async () => {
  const selected = [...$('files').files];
  $('files').value = '';
  await importFiles(selected);
});

for (const type of ['dragover', 'drop']) {
  window.addEventListener(type, run(async event => {
    if ($('library').hidden || document.querySelector('dialog[open]') || !event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    $('drop-hint').hidden = type === 'drop';
    if (type === 'dragover') event.dataTransfer.dropEffect = 'copy';
    else await importFiles([...event.dataTransfer.files]);
  }));
}
window.addEventListener('dragleave', event => { if (!event.relatedTarget) $('drop-hint').hidden = true; });

async function importFiles(selected) {
  const books = [];
  const rejected = [];
  for (const file of selected) {
    if (!/\.html?$/i.test(file.name)) { rejected.push(file.name); continue; }
    const html = await file.text();
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const title = (doc.title.trim() || file.name.replace(/\.html?$/i, '') || '未命名').slice(0, 160);
    books.push({...fresh(), html, title, updated: new Date().toISOString()});
  }
  if (books.length) {
    await write(books);
    await refresh();
    scheduleBackup();
  }
  notify('已匯入 ' + books.length + ' 本' + (rejected.length ? '，略過 ' + rejected.length + ' 個格式不符的檔案' : ''));
}
$('visual-tab').onclick = () => showTab('visual');
$('source-tab').onclick = () => showTab('source');
$('visual').oninput = () => { visualDirty = true; };
$('visual').onpaste = event => {
  event.preventDefault();
  document.execCommand('insertText', false, event.clipboardData.getData('text/plain'));
  visualDirty = true;
};
$('visual').ondrop = event => event.preventDefault();
document.querySelectorAll('[data-format]').forEach(button => {
  button.onmousedown = event => event.preventDefault();
  button.onclick = () => {
    $('visual').focus();
    document.execCommand(button.dataset.format, false, button.dataset.value || null);
    visualDirty = true;
  };
});

$('edit-form').onsubmit = run(async event => {
  event.preventDefault();
  const submit = event.submitter;
  submit.disabled = true;
  try {
    const title = $('book-title').value.trim();
    const html = tab === 'visual' && visualDirty ? visualHTML() : $('source').value;
    if (!title) throw new Error('請輸入書名');
    const book = {...current, title, html};
    if (book.visibility !== 'private') await publish(book);
    await save(book);
    $('editor').close();
    if (readingBook?.id === book.id) showBook(book, true);
    notify('書頁已儲存');
  } finally { submit.disabled = false; }
});

function linkFor(book) {
  const url = new URL('./', location.href);
  url.searchParams.set('read', book.id);
  return url.href;
}

function openShare(book) {
  current = book;
  $('share-description').textContent = book.title;
  $('share-status').textContent = '';
  $('visibility').value = book.visibility;
  $('emails').value = book.emails.join('\n');
  shareFields();
  $('sharing').showModal();
}

function shareFields() {
  const ready = shareConfigured && connected();
  $('share-connect').hidden = !shareConfigured || ready;
  $('visibility').disabled = !ready;
  $('emails').disabled = !ready;
  $('share-save').disabled = !ready;
  $('share-hint').textContent = !shareConfigured ? '分享服務尚未設定。' :
    ready ? '' : '請先登入 Google 帳號，即可發布或變更分享權限。';
  $('emails-label').hidden = $('visibility').value !== 'restricted';
  const live = current.visibility !== 'private' && current.visibility === $('visibility').value;
  $('link-label').hidden = !live;
  $('copy').hidden = !live;
  $('share-url').value = live ? linkFor(current) : '';
}

$('visibility').onchange = shareFields;
$('share-connect').onclick = async () => {
  const button = $('share-connect');
  button.disabled = true;
  $('share-status').textContent = '正在開啟 Google 登入…';
  try {
    await authorize();
    $('share-status').textContent = '已登入 Google，可以設定分享權限。';
  } catch (error) {
    $('share-status').textContent = error.message;
  } finally {
    button.disabled = false;
    shareFields();
    if (connected()) $('visibility').focus();
  }
};
$('copy').onclick = run(async () => { await navigator.clipboard.writeText($('share-url').value); notify('已複製閱讀連結'); });
function publish(book) {
  return shareRequest(book.id, {method: 'PUT', authenticate: true, book: {title: book.title, html: book.html, visibility: book.visibility, emails: book.emails}});
}

$('share-form').onsubmit = run(async event => {
  event.preventDefault();
  const submit = $('share-save');
  if (submit.disabled || !connected()) { shareFields(); return; }
  submit.disabled = true;
  $('share-status').textContent = '正在儲存分享權限…';
  try {
    const visibility = $('visibility').value;
    const emails = visibility === 'restricted' ? [...new Set($('emails').value.toLowerCase().split(/[\s,;]+/).filter(Boolean))] : [];
    if (visibility === 'restricted' && (!emails.length || emails.length > 100 || emails.some(email => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)))) {
      throw new Error('請輸入 1 至 100 個有效的 Google 電子郵件地址');
    }
    const book = {...current, visibility, emails};
    if (visibility !== 'private') await publish(book);
    else if (current.visibility !== 'private') await shareRequest(book.id, {method: 'DELETE', authenticate: true});
    await save(book);
    current = book;
    if (readingBook?.id === book.id) readingBook = book;
    $('share-status').textContent = '分享權限已儲存。';
  } catch (error) {
    $('share-status').textContent = error.message;
  } finally { shareFields(); }
});

function updateBackupStatus() {
  $('backup-status').textContent = backupMessage || (driveConnected() ? 'Google Drive 已連接。' : googleConfigured ? '連接 Google Drive 後即可備份。' : '此網站尚未設定 Google OAuth。');
  $('connect').disabled = !googleConfigured;
  $('sync').disabled = $('restore').disabled = !driveConnected();
  $('summary').textContent = driveConnected() ? 'Google Drive 已連接' : '本機儲存';
}

function sync(restoreOnly = false) {
  const operation = syncQueue.catch(() => {}).then(async () => {
    const remote = await driveBackup();
    const valid = remote.books.filter(book => book && typeof book.id === 'string' && typeof book.updated === 'string' &&
      (book.deleted || (typeof book.title === 'string' && typeof book.html === 'string' &&
      Object.hasOwn(visibilityNames, book.visibility) && Array.isArray(book.emails))));
    if (valid.length !== remote.books.length) throw new Error('備份包含無效的書頁資料');
    await write(valid, true);
    if (!restoreOnly) await uploadBackup(remote.id, await records());
    await refresh();
    backupMessage = (restoreOnly ? '已合併備份 · ' : '上次備份 · ') + new Date().toLocaleString('zh-TW');
    updateBackupStatus();
  });
  syncQueue = operation;
  return operation;
}

function scheduleBackup() {
  clearTimeout(syncTimer);
  if ($('auto').checked && driveConnected() && navigator.onLine) {
    syncTimer = setTimeout(() => {
      sync().catch(error => { backupMessage = error.message; updateBackupStatus(); notify(error.message); });
    }, 1200);
  }
}

$('auto').checked = localStorage.getItem('pagekeep-auto') !== 'off';
$('auto').onchange = () => { localStorage.setItem('pagekeep-auto', $('auto').checked ? 'on' : 'off'); scheduleBackup(); };
$('cloud').onclick = () => { updateBackupStatus(); $('backup').showModal(); };
$('connect').onclick = run(async () => { await authorize(true); backupMessage = ''; updateBackupStatus(); scheduleBackup(); });
$('sync').onclick = run(() => sync());
$('restore').onclick = run(() => sync(true));
window.addEventListener('online', scheduleBackup);
window.addEventListener('focus', () => { updateBackupStatus(); });

const reader = $('reader');
const fullscreen = $('reading-fullscreen');
if (document.fullscreenEnabled && reader.requestFullscreen) {
  fullscreen.hidden = false;
  fullscreen.onclick = run(async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await document.documentElement.requestFullscreen();
    } catch {
      throw new Error('此瀏覽器目前無法切換全螢幕');
    }
  });
  document.addEventListener('fullscreenchange', () => {
    fullscreen.textContent = document.fullscreenElement ? '離開全螢幕' : '全螢幕';
  });
}

$('reader-back').href = libraryLink().href;
$('reader-edit').onclick = () => edit(readingBook);
$('reader-source').onclick = () => edit(readingBook, 'source');
$('reader-download').onclick = () => download(readingBook);
$('reader-share').onclick = () => openShare(readingBook);

function showBook(book, local = false) {
  readingBook = book;
  $('reader-tools').hidden = !local;
  if (local) {
    const books = visibleBooks();
    const index = books.findIndex(item => item.id === book.id);
    for (const [id, other] of [['reader-prev', index > 0 && books[index - 1]], ['reader-next', index >= 0 && books[index + 1]]]) {
      $(id).hidden = !other;
      if (other) $(id).href = localLink(other);
    }
    $('reader-new-tab').href = localLink(book);
  }
  $('reading-title').textContent = book.title;
  const doc = new DOMParser().parseFromString(book.html, 'text/html');
  const policy = doc.createElement('meta');
  policy.httpEquiv = 'Content-Security-Policy';
  policy.content = "default-src 'none'; img-src https: data: blob:; style-src 'unsafe-inline' https:; font-src https: data:; media-src https: data: blob:; base-uri 'none'; form-action 'none'" +
    (local ? "; script-src 'unsafe-inline' https: blob:; worker-src blob:" : "");
  doc.querySelectorAll('base, meta[http-equiv="refresh" i], meta[name="referrer" i], a[ping]').forEach(element => {
    if (element.matches('a')) element.removeAttribute('ping'); else element.remove();
  });
  const referrer = doc.createElement('meta');
  referrer.name = 'referrer';
  referrer.content = 'no-referrer';
  doc.head.prepend(policy, referrer);
  const frame = $('reading-frame');
  frame.setAttribute('sandbox', local ? 'allow-scripts' : '');
  frame.srcdoc = (doc.doctype ? new XMLSerializer().serializeToString(doc.doctype) : '') + doc.documentElement.outerHTML;
  frame.hidden = false;
  $('reading-status').textContent = '';
  $('reader-login').hidden = true;
}

async function showRoute() {
  const params = new URLSearchParams(location.search);
  const local = params.get('local');
  const shared = params.get('read');
  if (!local && !shared) return refresh();
  $('library').hidden = true;
  document.body.classList.add('reading');
  reader.hidden = false;
  $('reading-status').textContent = '正在載入書頁…';
  try {
    if (local) {
      loggedBooks = await records();
      const book = loggedBooks.find(book => book.id === local && !book.deleted);
      if (!book) throw new Error('在這台裝置上找不到書頁');
      return showBook(book, true);
    }
    try { showBook(await shareRequest(shared)); }
    catch (error) {
      if (error.message === '請使用 Google 登入') {
        $('reader-login').hidden = false;
        $('reader-login').onclick = run(async () => {
          try { showBook(await shareRequest(shared, {authenticate: true})); }
          catch (failure) { $('reading-status').textContent = failure.message; }
        });
      }
      throw error;
    }
  } catch (error) { $('reading-status').textContent = error.message; }
}

window.addEventListener('beforeinstallprompt', event => {
  event.preventDefault();
  installEvent = event;
  $('install').hidden = false;
});
$('install').onclick = async () => {
  await installEvent.prompt();
  installEvent = undefined;
  $('install').hidden = true;
};
if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(console.error);
run(showRoute)();
