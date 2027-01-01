import {authorize, connected, driveConnected, driveBackup, uploadBackup, googleConfigured, shareConfigured, shareRequest} from './cloud.js?v=19';
import {folderImport} from './folder-import.js?v=13';
import {markdownDocument} from './markdown.js';
import {htmlArchive} from './html-zip.js';
import {createReaderTools, viewerBridgeScript} from './reader-tools.js?v=24';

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
let syncOperation;
let syncStage = '';
const driveIndexKey = 'pagekeep-drive-index';
let installEvent;
let backupMessage = '';
let selecting = false;
const selectedBooks = new Set();
const searchableText = new WeakMap();
let previewTimer;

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

function notify(message, undo) {
  $('notice-message').textContent = message;
  const button = $('undo-delete');
  button.hidden = !undo;
  button.onclick = undo ? run(async () => {
    clearTimeout(noticeTimer);
    button.disabled = true;
    try { await undo(); }
    finally { button.disabled = false; }
  }) : null;
  $('notice').hidden = false;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => { $('notice').hidden = true; }, undo ? 5000 : 4200);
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

function tagsOf(book) {
  return Array.isArray(book.tags) ? book.tags : [];
}

function parseTags(value) {
  return [...new Set(value.split(/[,，\n]+/).map(tag => tag.trim()).filter(Boolean))];
}

function bookText(book) {
  if (!searchableText.has(book)) {
    const doc = new DOMParser().parseFromString(book.html, 'text/html');
    doc.querySelectorAll('script, style, template, noscript, [hidden]').forEach(node => node.remove());
    const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
    const text = [];
    while (walker.nextNode()) text.push(walker.currentNode.data);
    searchableText.set(book, text.join(' ').replace(/\s+/g, ' ').trim());
  }
  return searchableText.get(book);
}

function highlightText(target, text, query) {
  const start = query ? text.toLocaleLowerCase().indexOf(query.toLocaleLowerCase()) : -1;
  if (start < 0) { target.textContent = text; return; }
  const hit = document.createElement('mark');
  hit.textContent = text.slice(start, start + query.length);
  target.append(text.slice(0, start), hit, text.slice(start + query.length));
}

function visibleBooks() {
  const query = $('search').value.trim().toLocaleLowerCase();
  const tag = $('tag-filter').value;
  const folder = $('folder-filter').value;
  $('rename-folder').hidden = !folder;
  $('folder-export').hidden = !folder;
  const favoritesOnly = $('favorites-filter').getAttribute('aria-pressed') === 'true';
  const books = loggedBooks.filter(book => !book.deleted && (!favoritesOnly || book.favorite) &&
    (!tag || tagsOf(book).includes(tag)) && (!folder || book.folder === folder) && (!query || book.title.toLocaleLowerCase().includes(query) ||
      bookText(book).toLocaleLowerCase().includes(query)));
  const compare = $('sort').value === 'title' ?
    (a, b) => a.title.localeCompare(b.title, 'zh-Hant') : (a, b) => b.updated.localeCompare(a.updated);
  books.sort((a, b) => Number(Boolean(b.favorite)) - Number(Boolean(a.favorite)) || compare(a, b));
  return books;
}

function refreshTags() {
  const filter = $('tag-filter');
  const previous = filter.value || new URLSearchParams(location.search).get('tag');
  const tags = [...new Set(loggedBooks.filter(book => !book.deleted).flatMap(tagsOf))].sort((a, b) => a.localeCompare(b, 'zh-Hant'));
  filter.replaceChildren(new Option('所有標籤', ''), ...tags.map(tag => new Option(tag, tag)));
  if (tags.includes(previous)) filter.value = previous;
}

function updateBatch() {
  $('batch-bar').hidden = !selecting;
  $('selected-count').textContent = '已選取 ' + selectedBooks.size + ' 本';
  for (const id of ['batch-export', 'batch-export-html', 'batch-folder', 'batch-tags', 'batch-delete']) $(id).disabled = !selectedBooks.size;
}

function drawBooks() {
  const books = visibleBooks();
  const query = $('search').value.trim();
  $('count').textContent = books.length + ' / ' + loggedBooks.filter(book => !book.deleted).length;
  updateBatch();
  $('books').replaceChildren();
  if (!books.length) {
    const empty = document.createElement('p');
    empty.className = 'empty';
    empty.textContent = $('folder-filter').value ? '這個資料夾目前沒有符合條件的書頁。' : query ? '找不到符合搜尋的書頁。' : '書庫目前是空的。新增書頁或匯入 HTML／Markdown 開始收藏。';
    if (!loggedBooks.some(book => !book.deleted)) {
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
    const automaticColor = (parseInt(book.id.slice(0, 2), 16) || 0) % colors.length;
    cover.style.setProperty('--paper', colors[book.coverColor] || colors[automaticColor]);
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
    const titleLink = document.createElement('a');
    titleLink.href = localLink(book);
    highlightText(titleLink, book.title, query);
    title.append(titleLink);
    const info = document.createElement('p');
    info.textContent = visibilityNames[book.visibility] + ' · ' + new Date(book.updated).toLocaleDateString('zh-TW');
    const buttons = document.createElement('div');
    buttons.className = 'book-actions';
    const favorite = action(book.favorite ? '★' : '☆', async () => save({...book, favorite: !book.favorite}));
    favorite.setAttribute('aria-label', (book.favorite ? '取消最愛 ' : '加入最愛 ') + book.title);
    favorite.setAttribute('aria-pressed', Boolean(book.favorite));
    const more = document.createElement('details');
    more.className = 'book-more';
    const trigger = document.createElement('summary');
    trigger.textContent = '⋯';
    trigger.setAttribute('aria-label', '更多操作 ' + book.title);
    const menu = document.createElement('div');
    menu.className = 'book-menu';
    menu.append(action('下載', () => download(book)), action('複製', () => duplicate(book)), action('刪除', () => deleteBooks([book])));
    menu.onclick = () => { more.open = false; };
    more.append(trigger, menu);
    buttons.append(favorite, action('編輯', () => edit(book)), action('分享', () => openShare(book)), more);
    body.append(title, info);
    if (book.folder) {
      const group = action(book.folder, () => selectFolder(book.folder));
      group.className = 'book-folder';
      group.setAttribute('aria-label', '開啟資料夾 ' + book.folder);
      body.append(group);
    }
    if (tagsOf(book).length) {
      const labels = document.createElement('div');
      labels.className = 'book-tags';
      labels.append(...tagsOf(book).map(tag => action(tag, () => {
        $('tag-filter').value = tag;
        updateFilters();
        $('tag-filter').focus();
      })));
      body.append(labels);
    }
    if (query) {
      const content = bookText(book);
      const index = content.toLocaleLowerCase().indexOf(query.toLocaleLowerCase());
      if (index >= 0) {
        const from = Math.max(0, index - 30);
        const to = Math.min(content.length, index + query.length + 55);
        const excerpt = document.createElement('p');
        excerpt.className = 'book-excerpt';
        highlightText(excerpt, (from ? '…' : '') + content.slice(from, to) + (to < content.length ? '…' : ''), query);
        body.append(excerpt);
      }
    }
    body.append(buttons);
    if (selecting) {
      const label = document.createElement('label');
      label.className = 'select-book';
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.checked = selectedBooks.has(book.id);
      checkbox.setAttribute('aria-label', '選取 ' + book.title);
      checkbox.onchange = () => {
        if (checkbox.checked) selectedBooks.add(book.id);
        else selectedBooks.delete(book.id);
        updateBatch();
      };
      label.append(checkbox, '選取');
      body.prepend(label);
    }
    article.append(cover, body);
    $('books').append(article);
  }
}

async function refresh() {
  loggedBooks = await records();
  refreshTags();
  refreshFolders();
  drawBooks();
  updateResume();
  updateBackupStatus();
}
function fresh() { return {id: crypto.randomUUID(), title: '', html: '', visibility: 'private', emails: []}; }

async function save(book) {
  await write([{...book, updated: new Date().toISOString()}]);
  await refresh();
  scheduleBackup();
}

function downloadFile(contents, type, name) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob(Array.isArray(contents) ? contents : [contents], {type}));
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

function download(book) {
  downloadFile(book.html, 'text/html;charset=utf-8', book.title.replace(/[\\/:*?"<>|]/g, '_') + '.html');
}

async function duplicate(book) {
  const copy = {...fresh(), title: (book.title.slice(0, 155) + '（副本）'), html: book.html,
    tags: tagsOf(book), coverColor: book.coverColor, folder: book.folder};
  await save(copy);
  notify('已複製書頁');
}

async function deleteBooks(books) {
  if (!books.length) return;
  const shared = books.some(book => book.visibility !== 'private');
  if (books.length > 1 || shared) {
    $('delete-description').textContent = '確定要刪除選取的 ' + books.length + ' 本書頁？' + (shared ? ' 已發布的分享連結也會關閉。' : '');
    const dialog = $('delete-confirmation');
    dialog.returnValue = '';
    const confirmed = new Promise(resolve => dialog.addEventListener('close', () => resolve(dialog.returnValue === 'delete'), {once: true}));
    dialog.showModal();
    if (!await confirmed) return;
  }
  const removed = [];
  let failure;
  for (const book of books) {
    try {
      if (book.visibility !== 'private') await shareRequest(book.id, {method: 'DELETE', authenticate: true});
      const updated = new Date().toISOString();
      await write([{id: book.id, deleted: true, updated}]);
      removed.push({book, updated});
      selectedBooks.delete(book.id);
    } catch (error) { failure = error; break; }
  }
  if (!removed.length && failure) throw failure;
  await refresh();
  scheduleBackup();
  notify('已刪除 ' + removed.length + ' 本' + (failure ? '。其餘未刪除：' + failure.message : ''), async () => {
    let restored = 0;
    let sharingFailed = 0;
    const currentRecords = new Map((await records()).map(book => [book.id, book]));
    for (const {book, updated} of removed) {
      if (currentRecords.get(book.id)?.updated !== updated || !currentRecords.get(book.id)?.deleted) continue;
      let restoredBook = book;
      if (book.visibility !== 'private') {
        try { await publish(book); }
        catch { restoredBook = {...book, visibility: 'private', emails: []}; sharingFailed++; }
      }
      await write([{...restoredBook, updated: new Date().toISOString()}]);
      restored++;
    }
    await refresh();
    scheduleBackup();
    notify('已復原 ' + restored + ' 本' + (sharingFailed ? '，其中 ' + sharingFailed + ' 本已復原為私人書頁' : ''));
  });
}

function exportBooks(books, name) {
  downloadFile(JSON.stringify({version: 1, books}), 'application/json;charset=utf-8', name + '.json');
}

function validBackupBook(book) {
  return book && typeof book.id === 'string' && book.id && typeof book.updated === 'string' &&
    Number.isFinite(Date.parse(book.updated)) && (book.deleted === true ||
      (typeof book.title === 'string' && book.title.trim() && typeof book.html === 'string' &&
        Object.hasOwn(visibilityNames, book.visibility) && Array.isArray(book.emails) &&
        (book.tags === undefined || (Array.isArray(book.tags) && book.tags.every(tag => typeof tag === 'string')))));
}

async function importBackup(file) {
  let backup;
  try { backup = JSON.parse(await file.text()); }
  catch { throw new Error('無法讀取 JSON 備份'); }
  if (backup?.version !== 1 || !Array.isArray(backup.books) || !backup.books.every(validBackupBook)) {
    throw new Error('備份格式不符，書庫未變更');
  }
  const local = new Map((await records()).map(book => [book.id, book]));
  const incoming = backup.books.filter(book => !book.deleted &&
    (!local.has(book.id) || (local.get(book.id).visibility === 'private' && local.get(book.id).updated < book.updated)))
    .map(book => ({...book, visibility: 'private', emails: []}));
  await write(incoming, true);
  await refresh();
  await renderStorage();
  scheduleBackup();
  notify('已合併 ' + incoming.length + ' 本書頁');
}

$('delete-confirm').onclick = () => $('delete-confirmation').close('delete');

const batchBooks = () => loggedBooks.filter(book => !book.deleted && selectedBooks.has(book.id));
$('select-books').onclick = () => {
  selecting = !selecting;
  selectedBooks.clear();
  $('select-books').setAttribute('aria-pressed', selecting);
  drawBooks();
};
$('select-visible').onclick = () => {
  visibleBooks().forEach(book => selectedBooks.add(book.id));
  drawBooks();
};
$('batch-export').onclick = () => exportBooks(batchBooks(), 'pagekeep-selection');
$('batch-delete').onclick = run(() => deleteBooks(batchBooks()));
$('batch-tags').onclick = () => {
  $('batch-tag-value').value = '';
  $('batch-tag-dialog').showModal();
};
$('batch-tag-form').onsubmit = run(async event => {
  event.preventDefault();
  const tags = parseTags($('batch-tag-value').value);
  if (!tags.length) return;
  const updated = new Date().toISOString();
  await write(batchBooks().map(book => ({...book, tags: [...new Set([...tagsOf(book), ...tags])], updated})));
  $('batch-tag-dialog').close();
  await refresh();
  scheduleBackup();
  notify('標籤已套用');
});

async function renderStorage() {
  const sizes = loggedBooks.filter(book => !book.deleted)
    .map(book => ({book, size: new Blob([book.html]).size}))
    .sort((a, b) => b.size - a.size);
  const format = size => size >= 1048576 ? (size / 1048576).toFixed(1) + ' MiB' : Math.ceil(size / 1024) + ' KiB';
  $('storage-total').textContent = sizes.length + ' 本書頁 · HTML 內容 ' + format(sizes.reduce((sum, item) => sum + item.size, 0));
  $('storage-largest').replaceChildren(...sizes.slice(0, 5).map(({book, size}) => {
    const item = document.createElement('li');
    item.textContent = book.title + ' · ' + format(size);
    return item;
  }));
  const estimate = await navigator.storage?.estimate?.();
  $('storage-quota').textContent = estimate?.quota ? '瀏覽器估計站點已用 ' + format(estimate.usage || 0) + '，可用配額 ' + format(estimate.quota) : '';
}

$('library-settings').onclick = run(async () => {
  $('catalog-settings').showModal();
  await renderStorage();
});
$('export-library').onclick = run(async () => exportBooks((await records()).filter(book => !book.deleted), 'pagekeep-library'));
$('import-library').onclick = () => $('backup-file').click();
$('backup-file').onchange = run(async () => {
  const file = $('backup-file').files[0];
  $('backup-file').value = '';
  if (file) await importBackup(file);
});

$('app-theme').value = localStorage.getItem('pagekeep-theme') || 'paper';
function applyAppTheme() {
  document.documentElement.dataset.theme = $('app-theme').value;
}
$('app-theme').onchange = () => {
  localStorage.setItem('pagekeep-theme', $('app-theme').value);
  applyAppTheme();
};
applyAppTheme();
function applyView() {
  const list = $('view-mode').getAttribute('aria-pressed') === 'true';
  $('books').classList.toggle('book-list', list);
  $('view-mode').textContent = list ? '封面檢視' : '清單檢視';
}
$('view-mode').setAttribute('aria-pressed', localStorage.getItem('pagekeep-view') === 'list');
$('view-mode').onclick = () => {
  const list = $('view-mode').getAttribute('aria-pressed') !== 'true';
  $('view-mode').setAttribute('aria-pressed', list);
  localStorage.setItem('pagekeep-view', list ? 'list' : 'covers');
  applyView();
};
applyView();

const allowed = new Set('p div span article section header footer main aside nav h1 h2 h3 h4 h5 h6 b strong i em u s small sub sup pre code blockquote br hr ul ol li table thead tbody tfoot tr th td a img figure figcaption'.split(' '));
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

function updateVisualAvailability() {
  const allowed = canEditVisually($('source').value);
  const button = $('visual-tab');
  button.disabled = !allowed;
  button.setAttribute('aria-disabled', String(!allowed));
  button.title = allowed ? '' : '請使用原始碼模式保留互動、樣式及結構';
  $('editor-mode-note').hidden = allowed;
  return allowed;
}

$('copy-source').onclick = run(async () => {
  try {
    const html = current.updated && $('source').value === editorBaseline.html ? current.html : $('source').value;
    await navigator.clipboard.writeText(html);
    $('source-feedback').textContent = '已複製原始碼';
  } catch {
    $('source').focus();
    $('source').select();
    $('source-feedback').textContent = '請按 Ctrl+C 或 Cmd+C 複製已選取的原始碼';
  }
});

function setEditorTab(mode) {
  tab = mode;
  $('visual-wrap').hidden = mode !== 'visual';
  $('source-wrap').hidden = mode !== 'source';
  $('source-tools').hidden = mode !== 'source';
  if (mode === 'source') queuePreview();
  $('visual-tab').setAttribute('aria-pressed', mode === 'visual');
  $('source-tab').setAttribute('aria-pressed', mode === 'source');
}

function showTab(mode) {
  if (mode === tab) return;
  if (mode === 'visual' && !canEditVisually($('source').value)) {
    $('editor-mode-note').hidden = false;
    return;
  }
  if (mode === 'source' && visualDirty) {
    $('source').value = visualHTML();
    updateVisualAvailability();
  }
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
  offlineHint($('editor-offline'), html);
  setFolderChoices($('book-folder'), book.folder || '');
  $('book-tags').value = tagsOf(book).join(', ');
  $('cover-color').value = book.coverColor ?? '';
  editorBaseline = {title: book.title, html: $('source').value, tags: $('book-tags').value, folder: $('book-folder').value, coverColor: $('cover-color').value};
  visualDirty = false;
  const visual = updateVisualAvailability();
  $('book-history').hidden = !snapshots(book).length;
  $('source-feedback').textContent = '';
  setEditorTab('source');
  if (mode !== 'source' && visual) showTab('visual');
  $('editor').showModal();
}

function closeDialog(dialog) {
  if (dialog === $('editor')) {
    if (dialog.querySelector('[type="submit"]').disabled) return;
    const changed = visualDirty || $('book-title').value !== editorBaseline.title || $('source').value !== editorBaseline.html ||
      $('book-tags').value !== editorBaseline.tags || $('book-folder').value !== editorBaseline.folder || $('cover-color').value !== editorBaseline.coverColor;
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
$('new').onclick = () => $('starter-dialog').showModal();

function libraryLink() {
  const url = new URL('./', location.href);
  if ($('search').value) url.searchParams.set('q', $('search').value);
  if ($('sort').value === 'title') url.searchParams.set('sort', 'title');
  if ($('tag-filter').value) url.searchParams.set('tag', $('tag-filter').value);
  if ($('folder-filter').value) url.searchParams.set('folder', $('folder-filter').value);
  if ($('favorites-filter').getAttribute('aria-pressed') === 'true') url.searchParams.set('favorite', '1');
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
$('tag-filter').onchange = updateFilters;
$('folder-filter').onchange = updateFilters;
$('favorites-filter').setAttribute('aria-pressed', filters.get('favorite') === '1');
$('favorites-filter').onclick = () => {
  const value = $('favorites-filter').getAttribute('aria-pressed') === 'true';
  $('favorites-filter').setAttribute('aria-pressed', !value);
  updateFilters();
};
document.addEventListener('keydown', event => {
  if ($('editor').open && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
    event.preventDefault();
    const form = $('edit-form');
    const submit = form.querySelector('[type="submit"]');
    if (!submit.disabled) form.requestSubmit(submit);
    return;
  }
  if (document.querySelector('dialog[open]') || event.altKey) return;
  const shortcut = (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k';
  if (shortcut) {
    event.preventDefault();
    run(openCommands)();
    return;
  }
  if ($('library').hidden || event.key !== '/' || event.ctrlKey || event.metaKey || event.target.closest?.('input, textarea, select, [contenteditable]')) return;
  event.preventDefault();
  $('search').focus();
});

$('import').onclick = () => $('files').click();
$('files').onchange = run(async () => {
  const selected = [...$('files').files];
  $('files').value = '';
  await importFiles(selected);
});

let dragDepth = 0;
const fileDrag = event => !$('library').hidden && !document.querySelector('dialog[open]') && event.dataTransfer?.types.includes('Files');
window.addEventListener('dragenter', event => {
  if (!fileDrag(event)) return;
  event.preventDefault();
  dragDepth++;
  $('drop-hint').hidden = false;
});
window.addEventListener('dragover', event => {
  if (!fileDrag(event)) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = 'copy';
  $('drop-hint').hidden = false;
});
window.addEventListener('dragleave', () => {
  dragDepth = Math.max(0, dragDepth - 1);
  if (!dragDepth) $('drop-hint').hidden = true;
});
window.addEventListener('drop', run(async event => {
  dragDepth = 0;
  $('drop-hint').hidden = true;
  if (!fileDrag(event)) return;
  event.preventDefault();
  await importFiles([...event.dataTransfer.files]);
}));

function importedBook(text, filename) {
  const fallback = filename.replace(/\.(?:html?|txt|md|markdown)$/i, '') || '未命名';
  if (/\.(?:md|markdown)$/i.test(filename)) {
    return {...fresh(), title: fallback.slice(0, 160), html: markdownDocument(text)};
  }
  const cleaned = text.replace(/^\s*```(?:html)?\s*\n([\s\S]*?)\n```\s*$/i, '$1');
  if (!/<(?:!doctype\s|[a-z][\w:-]*(?:\s|\/?>))/i.test(cleaned)) {
    const pre = document.createElement('pre');
    pre.textContent = cleaned;
    return {...fresh(), title: fallback.slice(0, 160), html: pre.outerHTML};
  }
  const doc = new DOMParser().parseFromString(cleaned, 'text/html');
  return {...fresh(), title: (doc.title.trim() || fallback).slice(0, 160), html: cleaned};
}

async function importFiles(selected) {
  const books = [];
  const rejected = [];
  for (const file of selected) {
    if (!/\.(?:html?|txt|md|markdown)$/i.test(file.name)) { rejected.push(file.name); continue; }
    const book = importedBook(await file.text(), file.name);
    books.push({...book, folder: $('folder-filter').value, updated: new Date().toISOString()});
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
    const draft = tab === 'visual' && visualDirty ? visualHTML() : $('source').value;
    const html = current.updated && draft === editorBaseline.html ? current.html : draft;
    if (!title) throw new Error('請輸入書名');
    const book = {...current, title, html, tags: parseTags($('book-tags').value), folder: $('book-folder').value, coverColor: $('cover-color').value};
    if (current.updated && (title !== current.title || html !== current.html)) {
      book.snapshots = [{title: current.title, html: current.html, updated: current.updated}, ...snapshots(current)].slice(0, 5);
    }
    if (book.visibility !== 'private' && (book.title !== current.title || book.html !== current.html)) await publish(book);
    await save(book);
    $('editor').close();
    if (readingBook && readingBook.id === book.id) showBook(book, true);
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

function pendingBackup() {
  let versions;
  try { versions = new Map(JSON.parse(localStorage.getItem(driveIndexKey) || '[]')); }
  catch { versions = new Map(); }
  return loggedBooks.filter(book => {
    const saved = versions.get(book.id);
    const revision = book.deleted ? '' : readPageState('pagekeep-book-storage-' + book.id).revision;
    const bookmark = book.deleted ? '' : readBookmark(bookmarkKeyFor(book.id))?.revision || '';
    return Array.isArray(saved) ? saved[0] !== book.updated || saved[1] !== revision || (saved[2] || '') !== bookmark :
      saved !== book.updated || Boolean(revision || bookmark);
  });
}

function updateBackupStatus() {
  const ready = driveConnected();
  const pending = pendingBackup();
  const books = pending.filter(book => !book.deleted).length;
  const deletions = pending.length - books;
  const lastBackup = localStorage.getItem('pagekeep-last-backup');
  const timestamp = lastBackup ? new Date(lastBackup).toLocaleString('zh-TW') : '尚無成功備份紀錄';
  $('backup-status').textContent = syncStage || backupMessage || (ready ? 'Google Drive 已連接' :
    googleConfigured ? '請連接 Google Drive' : '此網站尚未設定 Google OAuth');
  $('backup-pending').textContent = books || deletions
    ? '待同步 ' + books + ' 本書頁' + (deletions ? '、' + deletions + ' 筆刪除' : '')
    : '書庫沒有待同步變更';
  $('backup-time').textContent = lastBackup ? '上次成功備份 ' + timestamp : timestamp;
  $('connect').hidden = ready;
  $('connect').disabled = !googleConfigured || Boolean(syncStage);
  $('connect').textContent = localStorage.getItem('pagekeep-drive-owner') ? '重新授權 Google Drive' : '連接 Google';
  $('sync').disabled = $('restore').disabled = !ready || Boolean(syncStage);
  $('summary').textContent = loggedBooks.filter(book => !book.deleted).length + ' 本 · ' +
    (pending.length ? '待同步 ' + pending.length + ' 筆' : lastBackup ? '上次備份 ' + timestamp : '本機儲存');
}

function rememberRemote(books, pageStates, bookmarks) {
  const revisions = new Map(pageStates.map(([id, state]) => [id, state.revision]));
  const bookmarkVersions = new Map(bookmarks.map(([id, bookmark]) => [id, bookmark.revision]));
  localStorage.setItem(driveIndexKey, JSON.stringify(books.map(book => [
    book.id, [book.updated, book.deleted ? '' : revisions.get(book.id) || '', book.deleted ? '' : bookmarkVersions.get(book.id) || '']
  ])));
}

function mergePageStates(states) {
  if (!Array.isArray(states) || !states.every(item => Array.isArray(item) && typeof item[0] === 'string' && validPageState(item[1]))) {
    throw new Error('雲端書頁作答紀錄格式不符');
  }
  for (const [id, remote] of states) {
    const key = 'pagekeep-book-storage-' + id;
    const local = readPageState(key);
    if (remote.updated > local.updated ||
        (remote.updated === local.updated && remote.revision > local.revision && local.revision !== 'legacy')) {
      localStorage.setItem(key, JSON.stringify(remote));
    }
  }
}

function sync(restoreOnly = false) {
  if (syncOperation) return syncOperation;
  const stage = message => { syncStage = message; updateBackupStatus(); };
  syncOperation = (async () => {
    backupMessage = '';
    stage('正在讀取 Google Drive 備份…');
    const remote = await driveBackup();
    if (!remote.books.every(validBackupBook)) throw new Error('備份包含無效的書頁資料');
    stage('正在合併 ' + remote.books.length + ' 筆雲端紀錄…');
    mergeBookmarks(remote.bookmarks);
    mergePageStates(remote.pageStates);
    await write(remote.books, true);
    if (restoreOnly) {
      rememberRemote(remote.books, remote.pageStates, remote.bookmarks);
      backupMessage = '已合併雲端備份';
    } else {
      const snapshot = await records();
      stage('正在上傳 ' + snapshot.length + ' 筆書庫紀錄…');
      const states = snapshot.filter(book => !book.deleted)
        .map(book => [book.id, readPageState('pagekeep-book-storage-' + book.id)])
        .filter(([, state]) => state.revision);
      const bookmarks = snapshot.filter(book => !book.deleted)
        .map(book => [book.id, readBookmark(bookmarkKeyFor(book.id))])
        .filter(([, bookmark]) => bookmark);
      await uploadBackup(remote.id, snapshot, states, bookmarks);
      rememberRemote(snapshot, states, bookmarks);
      localStorage.setItem('pagekeep-last-backup', new Date().toISOString());
      backupMessage = '備份完成';
    }
    await refresh();
  })().catch(error => {
    backupMessage = '同步未完成：' + error.message;
    throw error;
  }).finally(() => {
    syncStage = '';
    syncOperation = undefined;
    updateBackupStatus();
    if (['備份完成', '已合併雲端備份'].includes(backupMessage) && pendingBackup().length) scheduleBackup();
  });
  return syncOperation;
}

function scheduleBackup() {
  clearTimeout(syncTimer);
  if ($('auto').checked && driveConnected() && navigator.onLine && pendingBackup().length) {
    syncTimer = setTimeout(() => sync().catch(error => notify(error.message)), 1200);
  }
}

$('auto').checked = localStorage.getItem('pagekeep-auto') !== 'off';
$('auto').onchange = () => { localStorage.setItem('pagekeep-auto', $('auto').checked ? 'on' : 'off'); scheduleBackup(); };
$('cloud').onclick = run(async () => {
  loggedBooks = await records();
  updateBackupStatus();
  $('backup').showModal();
});
$('connect').onclick = run(async () => {
  $('connect').disabled = true;
  try {
    await authorize(true);
    backupMessage = '';
    if ($('auto').checked && navigator.onLine) await sync(!pendingBackup().length);
  }
  finally { updateBackupStatus(); }
});
$('sync').onclick = run(() => sync());
$('restore').onclick = run(() => sync(true));
window.addEventListener('online', scheduleBackup);
window.addEventListener('focus', updateBackupStatus);
window.addEventListener('storage', event => {
  if ([driveIndexKey, 'pagekeep-last-backup'].includes(event.key)) updateBackupStatus();
});
setInterval(updateBackupStatus, 30000);

const reader = $('reader');
const readerTools = createReaderTools({
  elements: {
    findToggle: $('reader-find-toggle'),
    findBar: $('reader-find-bar'),
    findInput: $('reader-find-input'),
    findCount: $('reader-find-count'),
    findPrev: $('reader-find-prev'),
    findNext: $('reader-find-next'),
    findClose: $('reader-find-close'),
    zoomToggle: $('reader-zoom-toggle'),
    zoomBar: $('reader-zoom-bar'),
    zoomOut: $('reader-zoom-out'),
    zoomRange: $('reader-zoom-range'),
    zoomIn: $('reader-zoom-in'),
    zoomReset: $('reader-zoom-reset'),
    zoomClose: $('reader-zoom-close'),
    settingsZoom: $('reader-settings-zoom'),
    settingsZoomValue: $('reader-settings-zoom-value')
  },
  getSession: () => readingSession,
  getFrame: () => $('reading-frame'),
  isReaderActive: () => !reader.hidden
});
const fullscreen = $('reading-fullscreen');
function updateFullscreenButton() {
  const active = Boolean(document.fullscreenElement);
  fullscreen.hidden = !active && !(document.fullscreenEnabled && document.documentElement.requestFullscreen);
  fullscreen.textContent = active ? '退出全螢幕' : '進入全螢幕';
}
fullscreen.onclick = run(async () => {
  fullscreen.disabled = true;
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await document.documentElement.requestFullscreen();
  } catch {
    throw new Error('此瀏覽器目前無法切換全螢幕');
  } finally {
    fullscreen.disabled = false;
    updateFullscreenButton();
  }
});
document.addEventListener('fullscreenchange', updateFullscreenButton);
updateFullscreenButton();

$('reader-back').href = libraryLink().href;
$('reader-edit').onclick = () => edit(readingBook);
$('reader-source').onclick = () => edit(readingBook, 'source');
$('reader-download').onclick = () => download(readingBook);
$('reader-share').onclick = () => openShare(readingBook);
$('reader-duplicate').onclick = run(() => duplicate(readingBook));
$('reading-clean').onclick = event => {
  if (!readingBook) { event.preventDefault(); return; }
  const html = frameHTML(readingBook.html, readingStyle(), false);
  const url = URL.createObjectURL(new Blob([html], {type: 'text/html;charset=utf-8'}));
  event.currentTarget.href = url;
  setTimeout(() => URL.revokeObjectURL(url), 60000);
  notify('可在純淨分頁使用瀏覽器列印或另存 PDF');
};
$('reader-tools').addEventListener('click', event => {
  if (event.target.closest('nav button, nav a')) $('reader-tools').open = false;
});
document.addEventListener('pointerdown', event => {
  if (!$('reader-tools').contains(event.target)) $('reader-tools').open = false;
});

function frameHTML(html, style = '', interactive = true, bridge = '') {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const policy = doc.createElement('meta');
  policy.httpEquiv = 'Content-Security-Policy';
  policy.content = "default-src 'none'; img-src https: data: blob:; style-src 'unsafe-inline' https:; font-src https: data:; media-src https: data: blob:; base-uri 'none'; form-action 'none'" +
    (interactive ? "; script-src 'unsafe-inline' https: blob:; worker-src blob:" : "; script-src 'none'");
  doc.querySelectorAll('base, meta[http-equiv="refresh" i], meta[name="referrer" i], a[ping]').forEach(element => {
    if (element.matches('a')) element.removeAttribute('ping'); else element.remove();
  });
  const referrer = doc.createElement('meta');
  referrer.name = 'referrer';
  referrer.content = 'no-referrer';
  doc.head.prepend(policy, referrer);
  if (style) {
    const settings = doc.createElement('style');
    settings.setAttribute('data-pagekeep-reading-style', '');
    settings.textContent = style;
    doc.head.append(settings);
  }
  if (bridge) {
    const script = doc.createElement('script');
    script.textContent = bridge;
    referrer.after(script);
  }
  return (doc.doctype ? new XMLSerializer().serializeToString(doc.doctype) : '') + doc.documentElement.outerHTML;
}

const readingPreferences = ['reader-theme', 'reader-font', 'reader-leading', 'reader-width'];
for (const id of readingPreferences) {
  const saved = localStorage.getItem('pagekeep-' + id);
  if (saved !== null) $(id).value = saved;
  $(id).oninput = () => {
    localStorage.setItem('pagekeep-' + id, $(id).value);
    updateTypography();
    if (readingSession) {
      $('reading-frame').contentWindow?.postMessage({
        pagekeep: readingSession.token, request: 'reading-style', css: readingStyle()
      }, '*');
    }
  };
}
function updateTypography() {
  $('reading-typography').hidden = ['original', 'light', 'gray', 'contrast'].includes($('reader-theme').value);
}
$('reading-settings').onclick = () => {
  updateTypography();
  $('reader-settings').showModal();
};
function readingStyle() {
  const palettes = {paper: ['#f8f7f3','#262d26','#254631'], warm: ['#f3e5c7','#342b1c','#435e31'], dark: ['#1d231f','#e8ebe5','#a4c5af']};
  const theme = $('reader-theme').value;
  if (theme === 'gray') return 'html { filter: grayscale(1) !important; }';
  if (theme === 'light' || theme === 'contrast') {
    const highContrast = theme === 'contrast';
    const ink = highContrast ? '#fff' : '#171717';
    const surface = highContrast ? '#000' : '#fff';
    const alternateRow = highContrast ? '#191919' : '#f2f4f6';
    return `html { color-scheme: only ${highContrast ? 'dark' : 'light'} !important; ${highContrast ? 'filter: grayscale(1) !important;' : ''} }
html, body { background: ${surface} !important; color: ${ink} !important; }
body *, body *::before, body *::after { color: ${ink} !important; background-color: transparent !important; text-shadow: none !important; }
/* Imported gradients can obscure the forced text color. Keep media elements intact. */
html, body, body :not(img, canvas, video, svg), body *::before, body *::after { background-image: none !important; }
/* Sticky cells need an opaque surface as the table scrolls underneath them. */
body :is(table, th, td),
body tbody > tr:hover > :is(th, td) { background-color: ${surface} !important; color: ${ink} !important; }
body tbody > tr:nth-child(even) > :is(th, td) { background-color: ${alternateRow} !important; }
body :is(button, input, select, textarea, summary) { background-color: ${surface} !important; border-color: ${ink} !important; }
body a { color: ${highContrast ? '#fff' : '#0645ad'} !important; text-decoration: underline !important; }
${highContrast ? 'body *, body *::before, body *::after { border-color: #fff !important; box-shadow: none !important; }' : ''}`;
  }
  if (!Object.hasOwn(palettes, theme)) return '';
  const [background, text, link] = palettes[theme];
  const font = $('reader-font').valueAsNumber;
  const leading = $('reader-leading').valueAsNumber;
  const width = $('reader-width').valueAsNumber;
  return `html { background: ${background} !important; color-scheme: ${theme === 'dark' ? 'dark' : 'light'}; }
body { background: ${background} !important; color: ${text} !important; font-size: ${font}px !important;
  line-height: ${leading} !important; max-width: ${width}ch !important; margin: 2rem auto !important;
  box-sizing: border-box; padding: 0 1rem; }
a { color: ${link} !important; }`;
}

function updateSourceScroll() {
  const source = $('source');
  $('source-highlight').scrollTop = source.scrollTop;
  $('source-highlight').scrollLeft = source.scrollLeft;
  $('source-lines').scrollTop = source.scrollTop;
}

function queuePreview() {
  clearTimeout(previewTimer);
  previewTimer = setTimeout(() => {
    if (!$('editor').open || tab !== 'source') return;
    const source = $('source');
    const text = source.value;
    const preview = $('preview-theme').getAttribute('aria-pressed') === 'true';
    const dark = document.documentElement.dataset.theme === 'dark';
    const warm = document.documentElement.dataset.theme === 'warm';
    const palette = dark ? ['#26322a','#e8ebe5'] : warm ? ['#f3e5c7','#342b1c'] : ['#fffef9','#262d26'];
    $('source-preview').srcdoc = frameHTML(text, preview ? 'html,body{background:' + palette[0] + ';color:' + palette[1] + '}' : '');
    offlineHint($('editor-offline'), text);
    const painting = $('source-highlight');
    const overlay = text.length <= 262144;
    source.classList.toggle('syntax-overlay', overlay);
    painting.hidden = !overlay;
    $('source-lines').hidden = !overlay;
    if (!overlay) return;
    const highlight = document.createDocumentFragment();
    let last = 0;
    for (const token of text.matchAll(/<!--[\s\S]*?(?:-->|$)|<\/?[a-zA-Z!][^>]*>|&(?:#\w+|\w+);/g)) {
      highlight.append(text.slice(last, token.index));
      const span = document.createElement('span');
      span.className = token[0].startsWith('<!--') ? 'syntax-comment' : 'syntax-markup';
      span.textContent = token[0];
      highlight.append(span);
      last = token.index + token[0].length;
    }
    highlight.append(text.slice(last), '\n');
    painting.replaceChildren(highlight);
    $('source-lines').textContent = text.split('\n').map((_, index) => index + 1).join('\n');
    updateSourceScroll();
  }, 180);
}

let editorValidationTimer;
$('source').addEventListener('input', () => {
  clearTimeout(editorValidationTimer);
  editorValidationTimer = setTimeout(updateVisualAvailability, 200);
  $('source-feedback').textContent = '';
  queuePreview();
});
$('source').addEventListener('scroll', updateSourceScroll);
$('editor').addEventListener('close', () => {
  clearTimeout(previewTimer);
  clearTimeout(editorValidationTimer);
  $('source-preview').removeAttribute('srcdoc');
});

function setReadingProgress(percent, stage) {
  $('reading-status').textContent = percent + '% · ' + stage;
}

function showBook(book, local = false) {
  setReadingProgress(75, '繪製書頁');
  $('reading-book-name').textContent = book.title;
  $('reader-history').hidden = !local || !snapshots(book).length;
  offlineHint($('reader-offline'), book.html);
  readingBook = book;
  $('reading-clean').hidden = false;
  for (const id of ['reader-edit', 'reader-source', 'reader-download', 'reader-share', 'reader-duplicate', 'reader-new-tab']) $(id).hidden = !local;
  if (local) {
    const books = visibleBooks();
    const index = books.findIndex(item => item.id === book.id);
    for (const [id, other] of [['reader-prev', index > 0 && books[index - 1]], ['reader-next', index >= 0 && books[index + 1]]]) {
      $(id).hidden = !other;
      if (other) $(id).href = localLink(other);
    }
    $('reader-new-tab').href = localLink(book);
  }
  const frame = $('reading-frame');
  frame.setAttribute('sandbox', 'allow-scripts');
  frame.onload = () => {
    frame.onload = null;
    frame.hidden = false;
    setReadingProgress(100, '已載入該 HTML');
    setTimeout(() => {
      if ($('reading-status').textContent.startsWith('100%')) $('reading-status').textContent = '';
    }, 1000);
  };
  frame.srcdoc = readingDocument(book, local);
  readerTools.setEnabled(true);
  refreshBookmarkMenu();
  $('reader-login').hidden = true;
}

async function showRoute() {
  const params = new URLSearchParams(location.search);
  const local = params.get('local');
  const shared = params.get('read');
  if (!local && !shared) {
    await refresh();
    if ($('auto').checked && driveConnected() && navigator.onLine) {
      if (pendingBackup().length) scheduleBackup();
      else sync(true).catch(error => notify(error.message));
    }
    return;
  }
  $('library').hidden = true;
  document.body.classList.add('reading');
  reader.hidden = false;
  $('reading-clean').hidden = true;
  setReadingProgress(0, '準備書頁');
  try {
    if (local) {
      setReadingProgress(20, '讀取本機書頁');
      if ($('auto').checked && driveConnected() && navigator.onLine) {
        setReadingProgress(40, '合併 Google Drive 的書頁紀錄');
        try { await sync(true); } catch (error) { notify('使用本機紀錄：' + error.message); }
      }
      loggedBooks = await records();
      refreshTags();
      $('reader-back').href = libraryLink().href;
      const book = loggedBooks.find(book => book.id === local && !book.deleted);
      if (!book) throw new Error('在這台裝置上找不到書頁');
      return showBook(book, true);
    }
    setReadingProgress(20, '讀取分享書頁');
    try { showBook(await shareRequest(shared)); }
    catch (error) {
      if (error.message === '請使用 Google 登入') {
        $('reader-login').hidden = false;
        $('reader-login').onclick = run(async () => {
          setReadingProgress(20, '授權並讀取分享書頁');
          try { showBook(await shareRequest(shared, {authenticate: true})); }
          catch (failure) { $('reading-status').textContent = failure.message; }
        });
      }
      throw error;
    }
  } catch (error) {
    readerTools.setEnabled(false);
    $('reading-status').textContent = error.message;
  }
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

function snapshots(book) {
  if (!Array.isArray(book.snapshots)) return [];
  return book.snapshots.filter(entry => entry && typeof entry.title === 'string' &&
    typeof entry.html === 'string' && Number.isFinite(Date.parse(entry.updated))).slice(0, 5);
}

$('book-history').onclick = () => {
  const versions = snapshots(current).map(entry => action(new Date(entry.updated).toLocaleString('zh-TW') + ' · ' + entry.title, () => {
    $('book-title').value = entry.title;
    $('source').value = entry.html;
    visualDirty = false;
    updateVisualAvailability();
    setEditorTab('source');
    $('history-dialog').close();
  }));
  $('history-versions').replaceChildren(...versions);
  $('history-dialog').showModal();
};

function refreshTagManagement() {
  const tags = [...new Set(loggedBooks.filter(book => !book.deleted).flatMap(tagsOf))].sort((a, b) => a.localeCompare(b, 'zh-Hant'));
  $('managed-tag').replaceChildren(...tags.map(tag => new Option(tag, tag)));
  $('tag-delete').disabled = $('tag-rename').disabled = !tags.length;
}

$('manage-tags').onclick = () => {
  refreshTagManagement();
  $('managed-tag-name').value = '';
  $('tag-status').textContent = $('managed-tag').options.length ? '' : '書庫目前沒有標籤。';
  $('tag-management').showModal();
};

async function changeTag(replacement) {
  const original = $('managed-tag').value;
  if (!original || replacement === original) return;
  const books = (await records()).filter(book => !book.deleted && tagsOf(book).includes(original));
  const updated = new Date().toISOString();
  const changed = books.map(book => {
    const tags = tagsOf(book).map(tag => tag === original ? replacement : tag).filter(Boolean);
    return {...book, tags: [...new Set(tags)], updated};
  });
  await write(changed);
  const active = $('tag-filter').value === original;
  if (active) {
    const locationUrl = new URL(location.href);
    if (replacement) locationUrl.searchParams.set('tag', replacement);
    else locationUrl.searchParams.delete('tag');
    history.replaceState(null, '', locationUrl);
    $('tag-filter').value = '';
  }
  await refresh();
  refreshTagManagement();
  $('managed-tag-name').value = '';
  $('tag-status').textContent = '已更新 ' + changed.length + ' 本書頁的標籤。';
  scheduleBackup();
}

$('tag-form').onsubmit = run(async event => {
  event.preventDefault();
  const value = $('managed-tag-name').value.trim();
  if (!value || /[,，]/.test(value)) {
    $('tag-status').textContent = '請輸入一個標籤名稱。';
    return;
  }
  await changeTag(value);
});
$('tag-delete').onclick = run(() => changeTag(''));

function exportHTML(books) {
  if (!books.length) throw new Error('沒有可匯出的書頁');
  downloadFile(htmlArchive(books), 'application/zip', 'pagekeep-html.zip');
}
$('export-html').onclick = run(async () => exportHTML((await records()).filter(book => !book.deleted)));
$('batch-export-html').onclick = run(() => exportHTML(batchBooks()));

async function savePasted(text) {
  if (!text.trim()) throw new Error('請先貼上 HTML');
  const book = {...importedBook(text, '貼上的書頁'), folder: $('folder-filter').value};
  await save(book);
  location.href = localLink(book);
}

function showPasteDialog() {
  $('paste-source').value = '';
  $('paste-dialog').showModal();
}

$('paste-html').onclick = run(async () => {
  let text = '';
  try { text = await navigator.clipboard.readText(); }
  catch { showPasteDialog(); return; }
  if (!text.trim()) { showPasteDialog(); return; }
  await savePasted(text);
});
$('paste-form').onsubmit = run(async event => {
  event.preventDefault();
  const saveButton = event.submitter;
  saveButton.disabled = true;
  try { await savePasted($('paste-source').value); }
  finally { saveButton.disabled = false; }
});

function goToLibrary(search) {
  const url = libraryLink();
  if (search !== undefined) {
    if (search) url.searchParams.set('q', search);
    else url.searchParams.delete('q');
  }
  location.href = url.href;
}

function renderCommands() {
  const q = $('command-search').value.trim().toLocaleLowerCase();
  const routeIsReader = !$('reader').hidden;
  const choices = [
    ['搜尋書庫', () => routeIsReader ? goToLibrary(q) : $('search').focus()],
    ['切換深色主題', () => {
      $('app-theme').value = $('app-theme').value === 'dark' ? 'paper' : 'dark';
      $('app-theme').onchange();
    }],
    ['書庫設定', () => $('library-settings').onclick()],
    ['匯入 HTML／Markdown', () => $('files').click()],
    ['貼上 HTML', showPasteDialog],
    ['匯出整庫 JSON', () => $('export-library').onclick()]
  ].filter(([label]) => !q || label.toLocaleLowerCase().includes(q));
  const books = loggedBooks.filter(book => !book.deleted && book.title.toLocaleLowerCase().includes(q)).slice(0, 20);
  const items = [...choices, ...books.map(book => ['閱讀 ' + book.title, () => { location.href = localLink(book); }])];
  $('command-results').replaceChildren(...items.map(([label, handler]) => action(label, () => {
    $('command-dialog').close();
    return handler();
  })));
  if (!items.length) $('command-results').textContent = '找不到相符的指令或書頁。';
}

async function openCommands() {
  if ($('reader').hidden || !loggedBooks.length) loggedBooks = await records();
  $('command-search').value = '';
  renderCommands();
  $('command-dialog').showModal();
  $('command-search').focus();
}
$('command-search').oninput = renderCommands;
$('command-search').onkeydown = event => {
  if (event.key === 'Enter') {
    event.preventDefault();
    $('command-results').querySelector('button')?.click();
  }
};

document.addEventListener('pointerdown', event => {
  for (const menu of document.querySelectorAll('.book-more[open]')) {
    if (!menu.contains(event.target)) menu.open = false;
  }
});

let savedFolders;
try { savedFolders = JSON.parse(localStorage.getItem('pagekeep-folders') || '[]'); } catch { savedFolders = []; }
const ownFolders = new Set(Array.isArray(savedFolders) ? savedFolders : []);
function setFolderChoices(select, value = '', empty = '未分類') {
  const names = new Set([...ownFolders, ...loggedBooks.filter(book => !book.deleted).map(book => book.folder).filter(Boolean)]);
  if (value) names.add(value);
  select.replaceChildren(new Option(empty, ''), ...[...names].sort((a, b) => a.localeCompare(b, 'zh-Hant')).map(name => new Option(name, name)));
  select.value = value;
}
function refreshFolders() {
  const filter = $('folder-filter');
  setFolderChoices(filter, new URLSearchParams(location.search).get('folder') || '', '所有資料夾');
}
function selectFolder(name) {
  $('folder-filter').value = name;
  updateFilters();
}
let folderBeingRenamed = '';
function openFolderForm(name = '') {
  folderBeingRenamed = name;
  $('folder-title').textContent = name ? '重新命名資料夾' : '新增資料夾';
  $('folder-submit').textContent = name ? '儲存名稱' : '建立';
  $('folder-name').value = name;
  $('folder-dialog').showModal();
}
$('new-folder').onclick = () => openFolderForm();
$('rename-folder').onclick = () => openFolderForm($('folder-filter').value);

async function renameBookFolder(previous, name) {
  const db = await database;
  await new Promise((resolve, reject) => {
    const tx = db.transaction('books', 'readwrite');
    const request = tx.objectStore('books').openCursor();
    const updated = new Date().toISOString();
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) return;
      const book = cursor.value;
      if (!book.deleted && book.folder === previous) cursor.update({...book, folder: name, updated});
      cursor.continue();
    };
    tx.oncomplete = resolve;
    tx.onabort = () => reject(tx.error);
  });
}

$('folder-form').onsubmit = run(async event => {
  event.preventDefault();
  const input = $('folder-name');
  input.setCustomValidity('');
  const name = input.value.trim();
  const previous = folderBeingRenamed;
  if (previous && previous === name) { $('folder-dialog').close(); return; }
  if (!name || [...$('folder-filter').options].some(option => option.value === name)) {
    input.setCustomValidity(name ? '已有同名資料夾' : '請輸入資料夾名稱');
    input.reportValidity();
    return;
  }
  const submit = $('folder-submit');
  submit.disabled = true;
  try {
    if (previous) {
      await renameWatchedDestination(previous, name);
      await renameBookFolder(previous, name);
      ownFolders.delete(previous);
    }
    ownFolders.add(name);
    localStorage.setItem('pagekeep-folders', JSON.stringify([...ownFolders]));
    setFolderChoices($('folder-filter'), name, '所有資料夾');
    selectFolder(name);
    $('folder-dialog').close();
    if (previous) {
      await refresh();
      scheduleBackup();
      notify('資料夾已重新命名');
    }
  } finally { submit.disabled = false; }
});
$('folder-name').oninput = event => event.target.setCustomValidity('');
$('folder-dialog').addEventListener('close', () => $('folder-name').setCustomValidity(''));
$('batch-folder').onclick = () => {
  setFolderChoices($('move-folder'), $('folder-filter').value);
  $('move-dialog').showModal();
};
$('move-form').onsubmit = run(async event => {
  event.preventDefault();
  const ids = new Set(selectedBooks);
  const destination = $('move-folder').value;
  const updated = new Date().toISOString();
  const books = (await records()).filter(book => !book.deleted && ids.has(book.id) && book.folder !== destination);
  await write(books.map(book => ({...book, folder: destination, updated})));
  selectedBooks.clear();
  $('move-dialog').close();
  await refresh();
  scheduleBackup();
  notify('已移動 ' + books.length + ' 本書頁');
});

async function watchKeys() {
  const db = await database;
  return new Promise((resolve, reject) => {
    const request = db.transaction('books').objectStore('books').getAllKeys();
    request.onsuccess = () => resolve(new Set(request.result));
    request.onerror = () => reject(request.error);
  });
}
async function addWatchedBook(book) {
  const db = await database;
  return new Promise((resolve, reject) => {
    const tx = db.transaction('books', 'readwrite');
    const request = tx.objectStore('books').add(book);
    let added = true;
    request.onerror = event => {
      if (request.error.name === 'ConstraintError') {
        event.preventDefault();
        added = false;
      }
    };
    tx.oncomplete = () => resolve(added);
    tx.onabort = () => reject(tx.error);
  });
}
const renameWatchedDestination = folderImport({
  elements: Object.fromEntries(['open','dialog','folder','status','choose','scan','stop'].map(key => [key, $('watch-' + key)])),
  setChoices: setFolderChoices,
  existingKeys: watchKeys,
  addBook: (id, text, name, folder) => addWatchedBook({
    ...importedBook(text, name), id, folder, updated: new Date().toISOString()
  }),
  onImport: async () => {
    await refresh();
    scheduleBackup();
  }
});

$('mobile-tools').onclick = event => {
  const button = event.currentTarget;
  button.setAttribute('aria-expanded', String(button.getAttribute('aria-expanded') !== 'true'));
};
$('watch-open').hidden = typeof window.showDirectoryPicker !== 'function';
$('preview-theme').onclick = event => {
  const button = event.currentTarget;
  const follow = button.getAttribute('aria-pressed') !== 'true';
  button.setAttribute('aria-pressed', String(follow));
  button.textContent = follow ? '還原預覽原色' : '預覽底色跟隨主題';
  queuePreview();
};

const starters = [
  ['空白筆記', '<p></p>'],
  ['文章排版', '<article><h1>文章標題</h1><p>引言</p><h2>小節</h2><p>正文</p><blockquote>引文</blockquote></article>'],
  ['互動計數器', '<h1>計數器</h1><button onclick="this.nextElementSibling.value++">加一</button><input type="number" value="0" aria-label="計數">'],
  ['簡報卡片', '<style>main{margin:15vh auto;max-width:35rem;padding:2rem;border:1px solid;border-radius:1rem;font-family:system-ui}</style><main><h1>簡報主題</h1><p>在這裡放入簡報摘要。</p></main>']
];
$('starter-options').append(...starters.map(([label, html]) => action(label, () => {
  $('starter-dialog').close();
  edit({...fresh(), html, folder: $('folder-filter').value});
})));

$('reader-history').onclick = () => {
  edit(readingBook, 'source');
  $('book-history').click();
};
const folderBooks = () => loggedBooks.filter(book => !book.deleted && book.folder === $('folder-filter').value);
$('folder-export').onclick = () => {
  $('folder-export-name').textContent = $('folder-filter').value + ' · ' + folderBooks().length + ' 本';
  $('folder-zip').disabled = $('folder-json').disabled = !folderBooks().length;
  $('folder-export-dialog').showModal();
};
$('folder-json').onclick = () => exportBooks(folderBooks(), 'pagekeep-folder');
$('folder-zip').onclick = run(() => exportHTML(folderBooks()));

function offlineHint(target, html) {
  const parsed = new DOMParser().parseFromString(html, 'text/html');
  const external = [...parsed.querySelectorAll('[src],[srcset],link[href],video[poster],object[data]')].some(node =>
    ['src','srcset','href','poster','data'].some(key => {
      const value = node.getAttribute(key)?.trim();
      return value && !/^(?:data:|#)/i.test(value);
    })) || /(?:url\(\s*|@import\s+)['"]?(?!data:|#)[^\s'")]+/i.test(html);
  target.hidden = !external;
  target.textContent = external ? '此頁引用外部或相對路徑資源，離線時部分內容可能無法顯示。' : '';
}
let readingSession;
const readerHead = $('reader').querySelector('.reader-head');

function storedPosition(key) {
  const value = localStorage.getItem(key);
  const position = Number(value);
  return value !== null && Number.isFinite(position) && position >= 0 ? position : null;
}

function bookmarkKeyFor(id) {
  return 'pagekeep-bookmark-' + id;
}

function validBookmark(bookmark) {
  return bookmark && Number.isFinite(bookmark.updated) && bookmark.updated >= 0 &&
    typeof bookmark.revision === 'string' && bookmark.revision.length > 0 &&
    (bookmark.position === null || (Number.isFinite(bookmark.position) && bookmark.position >= 0));
}

function readBookmark(key) {
  const stored = localStorage.getItem(key);
  if (stored === null) return null;
  try {
    const bookmark = JSON.parse(stored);
    if (validBookmark(bookmark)) return bookmark;
    if (typeof bookmark === 'number' && Number.isFinite(bookmark) && bookmark >= 0) {
      return {position: bookmark, updated: 0, revision: 'legacy-' + bookmark};
    }
  } catch {}
  return null;
}

function mergeBookmarks(bookmarks) {
  if (!Array.isArray(bookmarks) || !bookmarks.every(item =>
    Array.isArray(item) && typeof item[0] === 'string' && validBookmark(item[1]))) {
    throw new Error('雲端書籤格式不符');
  }
  for (const [id, remote] of bookmarks) {
    const key = bookmarkKeyFor(id);
    const local = readBookmark(key);
    if (!local || remote.updated > local.updated ||
        (remote.updated === local.updated && remote.revision > local.revision)) {
      localStorage.setItem(key, JSON.stringify(remote));
    }
  }
}

function saveBookmark(key, position) {
  const updated = Math.max(Date.now(), (readBookmark(key)?.updated ?? 0) + 1);
  localStorage.setItem(key, JSON.stringify({position, updated, revision: crypto.randomUUID()}));
  updateBackupStatus();
  scheduleBackup();
}

function refreshBookmarkMenu() {
  const marked = readingSession?.local && readBookmark(readingSession.bookmarkKey)?.position != null;
  $('reader-bookmark').hidden = !readingSession?.local;
  $('reader-bookmark').textContent = marked ? '更新書籤位置' : '加入書籤';
  $('reader-bookmark-remove').hidden = !marked;
}

$('reader-bookmark').onclick = run(async () => {
  const session = readingSession;
  if (!session?.local || session.bookmarkRequest) return;
  const position = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      session.bookmarkRequest = undefined;
      reject(new Error('目前無法取得書頁位置，請等書頁載入後再試'));
    }, 1500);
    session.bookmarkRequest = value => {
      clearTimeout(timeout);
      session.bookmarkRequest = undefined;
      resolve(value);
    };
    $('reading-frame').contentWindow.postMessage({pagekeep: session.token, request: 'bookmark'}, '*');
  });
  if (readingSession !== session) return;
  saveBookmark(session.bookmarkKey, Math.round(position));
  refreshBookmarkMenu();
  notify('已儲存書籤，下次開啟會回到這裡');
});
$('reader-bookmark-remove').onclick = run(() => {
  if (!readingSession?.local) return;
  saveBookmark(readingSession.bookmarkKey, null);
  refreshBookmarkMenu();
  notify('已移除書籤');
});

function validPageState(state) {
  return state && Number.isFinite(state.updated) && typeof state.revision === 'string' &&
    Array.isArray(state.entries) && state.entries.every(entry => Array.isArray(entry) && entry.length === 2 &&
      typeof entry[0] === 'string' && typeof entry[1] === 'string');
}

function readPageState(key) {
  try {
    const state = JSON.parse(localStorage.getItem(key));
    if (validPageState(state)) return state;
    if (Array.isArray(state) && state.length) return {entries: state, revision: 'legacy', updated: 0};
  } catch {}
  return {entries: [], revision: '', updated: 0};
}

function pageStorageEntries(key) {
  return new Map(readPageState(key).entries);
}

function savePageStorage(key, change) {
  if (!change || !['set', 'remove', 'clear'].includes(change.operation)) return;
  if (change.operation !== 'clear' && typeof change.key !== 'string') return;
  if (change.operation === 'set' && typeof change.value !== 'string') return;
  try {
    const entries = pageStorageEntries(key);
    if (change.operation === 'set') entries.set(change.key, change.value);
    else if (change.operation === 'remove') entries.delete(change.key);
    else {
      const view = entries.get(alcptViewKey);
      entries.clear();
      if (view) entries.set(alcptViewKey, view);
    }
    const previous = readPageState(key);
    const updated = Math.max(Date.now(), previous.updated + 1);
    localStorage.setItem(key, JSON.stringify({entries: [...entries], updated, revision: crypto.randomUUID()}));
    updateBackupStatus();
    scheduleBackup();
  } catch {
    notify('書頁紀錄無法儲存，請先用書頁內的備份功能匯出紀錄');
  }
}
function turnPage(direction) {
  const link = $(direction < 0 ? 'reader-prev' : 'reader-next');
  if (!link.hidden && link.href) location.href = link.href;
}
window.addEventListener('keydown', event => {
  if ($('reader').hidden || document.querySelector('dialog[open]') || !event.altKey || !['ArrowLeft','ArrowRight'].includes(event.key)) return;
  event.preventDefault();
  turnPage(event.key === 'ArrowLeft' ? -1 : 1);
});
window.addEventListener('message', event => {
  if (!readingSession || event.source !== $('reading-frame').contentWindow ||
      event.data?.pagekeep !== readingSession.token) return;
  if (event.data.readerScroll === 'up') {
    readerHead.hidden = false;
    return;
  }
  if (event.data.readerScroll === 'down') {
    if (!readerHead.matches(':focus-within') &&
        !$('reader-tools').open && $('reader-find-bar').hidden && $('reader-zoom-bar').hidden &&
        !document.querySelector('dialog[open]')) readerHead.hidden = true;
    return;
  }
  if (readerTools.handleMessage(event.data)) return;
  if (!readingSession.local) return;
  if (event.data.alcptView) {
    saveAlcptView(readingSession.storageKey, event.data.alcptView);
  } else if (event.data.bookmark === true && Number.isFinite(event.data.y) && event.data.y >= 0) {
    readingSession.bookmarkRequest?.(event.data.y);
  } else if (event.data.storage) {
    savePageStorage(readingSession.storageKey, event.data.storage);
  } else if (event.data.direction === -1 || event.data.direction === 1) {
    if (!document.querySelector('dialog[open]')) turnPage(event.data.direction);
  } else if (Number.isFinite(event.data.y) && event.data.y >= 0) {
    try { localStorage.setItem(readingSession.key, String(Math.round(event.data.y))); } catch {}
  }
});
function installAlcptResume(saved, send) {
  const form = document.getElementById('formSelect');
  const expand = document.getElementById('btnToggleExpandAll');
  if (!form || !expand) return;
  const questionPattern = /^qcard-\d{3}-\d{3}$/;
  const expanded = () => /收合|收起|摺疊|折疊/.test(expand.textContent);
  let restoring = true;
  let last = '';
  function capture() {
    const cards = [...document.querySelectorAll('[id^="qcard-"]')].filter(card => questionPattern.test(card.id));
    const question = cards.find(card => card.getBoundingClientRect().bottom > 8) || cards.at(-1);
    return {form: form.value, question: question?.id || '', expanded: expanded()};
  }
  function save() {
    if (restoring) return;
    const state = capture();
    const serialized = JSON.stringify(state);
    if (serialized === last) return;
    last = serialized;
    send({alcptView: state});
  }
  function frame() { return new Promise(resolve => requestAnimationFrame(resolve)); }
  async function restore() {
    try {
      if (saved && Array.from(form.options).some(option => option.value === saved.form)) {
        if (form.value !== saved.form) {
          form.value = saved.form;
          form.dispatchEvent(new Event('change', {bubbles: true}));
        }
        await frame();
        if (expanded() !== saved.expanded) expand.click();
        if (questionPattern.test(saved.question)) {
          for (let page = 0; page < 4; page++) {
            await frame();
            const card = document.getElementById(saved.question);
            if (card) { card.scrollIntoView({block: 'start'}); break; }
            const next = document.getElementById('btnNextPage');
            if (!next || next.disabled || page === 3) break;
            next.click();
          }
        }
        await frame();
        last = JSON.stringify(capture());
      } else {
        last = JSON.stringify(capture());
      }
    } finally { restoring = false; }
  }
  let queued = false;
  function queueSave() {
    if (restoring || queued) return;
    queued = true;
    requestAnimationFrame(() => { queued = false; save(); });
  }
  document.addEventListener('change', queueSave);
  document.addEventListener('click', queueSave);
  addEventListener('scroll', queueSave, {passive: true});
  addEventListener('pagehide', save);
  restore();
}

const alcptViewKey = 'pagekeep:alcpt-reading-view';

function saveAlcptView(key, state) {
  if (!state || typeof state.form !== 'string' || state.form.length > 100 ||
      typeof state.question !== 'string' || (state.question && !/^qcard-\d{3}-\d{3}$/.test(state.question)) ||
      typeof state.expanded !== 'boolean') return;
  const value = JSON.stringify({form: state.form, question: state.question, expanded: state.expanded});
  if (pageStorageEntries(key).get(alcptViewKey) !== value) {
    savePageStorage(key, {operation: 'set', key: alcptViewKey, value});
  }
}

function readingDocument(book, local) {
  readerHead.hidden = false;
  readingSession = undefined;
  const token = crypto.randomUUID();
  const initialZoom = readerTools.prepareBook(book, local);
  const toolsScript = viewerBridgeScript(token, initialZoom);
  if (!local) {
    readingSession = {token, local: false};
    return frameHTML(book.html, readingStyle(), true, toolsScript);
  }
  const key = 'pagekeep-scroll-' + book.id;
  const storageKey = 'pagekeep-book-storage-' + book.id;
  const bookmarkKey = bookmarkKeyFor(book.id);
  readingSession = {token, local: true, key, storageKey, bookmarkKey};
  const pageEntries = pageStorageEntries(storageKey);
  const alcptView = pageEntries.get(alcptViewKey) || 'null';
  pageEntries.delete(alcptViewKey);
  const entries = JSON.stringify([...pageEntries]).replace(/</g, '\\u003c');
  const savedAlcptView = JSON.stringify(alcptView).replace(/</g, '\\u003c');
  rememberBookOpened(book.id);
  localStorage.setItem('pagekeep-last-read', book.id);
  const saved = readBookmark(bookmarkKey)?.position ?? storedPosition(key) ?? 0;
  const script = `(() => {
    const send = (data) => parent.postMessage({pagekeep: ${JSON.stringify(token)}, ...data}, '*');
    const entries = new Map(${entries});
    const persist = (operation, key, value) => send({storage: {operation, key, value}});
    const methods = {
      get length() { return entries.size; },
      key(index) { return [...entries.keys()][Number(index) >>> 0] ?? null; },
      getItem(key) { return entries.get(String(key)) ?? null; },
      setItem(key, value) {
        key = String(key);
        value = String(value);
        entries.set(key, value);
        persist('set', key, value);
      },
      removeItem(key) {
        key = String(key);
        entries.delete(key);
        persist('remove', key);
      },
      clear() {
        entries.clear();
        persist('clear');
      }
    };
    const storage = new Proxy(Object.create(null), {
      get(_, property) {
        if (Object.hasOwn(methods, property)) return methods[property];
        return entries.get(property);
      },
      set(_, property, value) {
        if (typeof property !== 'string') return false;
        methods.setItem(property, value);
        return true;
      },
      deleteProperty(_, property) {
        if (typeof property === 'string') methods.removeItem(property);
        return true;
      },
      has(_, property) { return Object.hasOwn(methods, property) || entries.has(property); },
      ownKeys() { return [...entries.keys()]; },
      getOwnPropertyDescriptor(_, property) {
        if (entries.has(property)) return {configurable:true, enumerable:true, writable:true, value:entries.get(property)};
      }
    });
    Object.defineProperty(window, 'localStorage', {configurable:true, get: () => storage});
    addEventListener('message', event => {
      if (event.source === parent && event.data?.pagekeep === ${JSON.stringify(token)} && event.data.request === 'bookmark') {
        send({bookmark: true, y: scrollY});
      }
    });
    let timer;
    addEventListener('scroll', () => {
      clearTimeout(timer);
      timer = setTimeout(() => send({y: scrollY}), 120);
    }, {passive:true});
    addEventListener('keydown', event => {
      if (!event.altKey || !['ArrowLeft','ArrowRight'].includes(event.key)) return;
      event.preventDefault();
      send({y:scrollY});
      send({direction:event.key === 'ArrowLeft' ? -1 : 1});
    });
    addEventListener('load', () => {
      let state;
      try { state = JSON.parse(${savedAlcptView}); } catch {}
      const isAlcpt = document.getElementById('formSelect') && document.getElementById('btnToggleExpandAll');
      if (isAlcpt) (${installAlcptResume.toString()})(state, send);
      if (!isAlcpt || !state) requestAnimationFrame(() => scrollTo(0, ${Number.isFinite(saved) ? saved : 0}));
    });
  })();`;
  return frameHTML(book.html, readingStyle(), true, toolsScript + '\n' + script);
}

const readingHistoryPrefix = 'pagekeep-opened-';
const resumeShelf = $('resume-shelf');
const resumeFoldKey = 'pagekeep-resume-folded';
resumeShelf.open = localStorage.getItem(resumeFoldKey) !== '1';
resumeShelf.addEventListener('toggle', () => {
  localStorage.setItem(resumeFoldKey, resumeShelf.open ? '0' : '1');
});

function rememberBookOpened(id) {
  const previous = localStorage.getItem('pagekeep-last-read');
  if (previous && !localStorage.getItem(readingHistoryPrefix + previous)) {
    localStorage.setItem(readingHistoryPrefix + previous, '1');
  }
  localStorage.setItem(readingHistoryPrefix + id, String(Date.now()));
}

function resumeBooks(books) {
  const lastRead = localStorage.getItem('pagekeep-last-read');
  const recent = [];
  for (const book of books) {
    if (book.deleted) continue;
    const raw = localStorage.getItem(readingHistoryPrefix + book.id);
    const opened = Number(raw);
    if (raw && Number.isFinite(opened) && opened > 0) {
      recent.push({book, opened});
    } else if (book.id === lastRead) {
      recent.push({book, opened: 1});
    } else if (localStorage.getItem('pagekeep-scroll-' + book.id) !== null ||
               localStorage.getItem('pagekeep-book-storage-' + book.id) !== null ||
               readBookmark(bookmarkKeyFor(book.id))?.position != null) {
      recent.push({book, opened: 0});
    }
  }
  return recent.sort((a, b) => b.opened - a.opened || a.book.title.localeCompare(b.book.title, 'zh-Hant'));
}

function updateResume() {
  const recent = resumeBooks(loggedBooks);
  resumeShelf.hidden = !recent.length;
  $('resume-count').textContent = recent.length ? '（' + recent.length + '）' : '';
  const items = recent.map(({book}) => {
    const item = document.createElement('li');
    const link = document.createElement('a');
    link.href = localLink(book);
    link.textContent = book.title;
    item.append(link);
    return item;
  });
  $('resume-list').replaceChildren(...items);
}

window.addEventListener('storage', event => {
  if (event.key?.startsWith(readingHistoryPrefix) || event.key === 'pagekeep-last-read') updateResume();
});

run(showRoute)();
