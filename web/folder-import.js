const interval = 30000;

function settingsStore() {
  const db = new Promise((resolve, reject) => {
    const request = indexedDB.open('pagekeep-folder-import', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('settings');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return async (value) => {
    const database = await db;
    return new Promise((resolve, reject) => {
      const tx = database.transaction('settings', value ? 'readwrite' : 'readonly');
      const store = tx.objectStore('settings');
      const request = value ? store.put(value, 'watch') : store.get('watch');
      tx.oncomplete = () => resolve(request.result);
      tx.onabort = () => reject(tx.error);
    });
  };
}

export async function watchedId(source, name) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify([source, name]))));
  digest[6] = (digest[6] & 15) | 64;
  digest[8] = (digest[8] & 63) | 128;
  const hex = Array.from(digest.slice(0,16), byte => byte.toString(16).padStart(2, '0')).join('');
  return [hex.slice(0,8), hex.slice(8,12), hex.slice(12,16), hex.slice(16,20), hex.slice(20)].join('-');
}

export function folderImport({elements, setChoices, existingKeys, addBook, onImport}) {
  const {open, dialog, folder, status, choose, scan, stop} = elements;
  const supported = typeof window.showDirectoryPicker === 'function';
  const settings = supported ? settingsStore() : null;
  let config;
  let busy = false;
  let changing = false;
  let message = '';
  const show = () => {
    status.textContent = supported ? message || (config?.active ? '正在監看 ' + config.active.handle.name : '尚未選擇本機目錄。') :
      '此瀏覽器不支援持續讀取本機目錄。可改用桌面版 Chrome 或 Edge，或手動匯入。';
    choose.disabled = !supported || busy || changing;
    scan.disabled = !config?.active || busy || changing;
    stop.disabled = !config?.active || changing;
    folder.disabled = busy || changing;
  };
  function report(error) {
    message = '無法完成本機目錄操作：' + error.message;
    show();
  }

  async function check(manual = false) {
    if (!supported || busy || changing || (!manual && document.hidden)) return;
    busy = true;
    let imported = 0;
    let failure;
    show();
    try {
      config = await settings();
      const active = config?.active;
      if (!active) { message = ''; return; }
      const handle = active.handle;
      let permission = await handle.queryPermission({mode: 'read'});
      if (manual && permission !== 'granted') permission = await handle.requestPermission({mode: 'read'});
      if (permission !== 'granted') {
        message = '請按「立即檢查」重新授權讀取 ' + handle.name + '。';
        return;
      }
      const keys = await existingKeys();
      for await (const [name, entry] of handle.entries()) {
        if (changing || config?.active?.id !== active.id) break;
        if (entry.kind !== 'file' || !/\.html?$/i.test(name)) continue;
        const id = await watchedId(active.id, name);
        if (keys.has(id)) continue;
        try {
          const file = await entry.getFile();
          const text = await file.text();
          if (changing || config?.active?.id !== active.id) break;
          const destination = (await settings())?.active;
          if (changing || destination?.id !== active.id) break;
          if (await addBook(id, text, name.replace(/\.html?$/i, ''), destination.folder)) imported++;
        } catch (error) {
          if (error.name !== 'NotFoundError') throw error;
        }
      }
      message = handle.name + ' · ' + (imported ? '已匯入 ' + imported + ' 本' : '沒有新書頁') + ' · ' + new Date().toLocaleTimeString('zh-TW');
    } catch (error) { failure = error; }
    finally {
      try {
        if (imported) await onImport();
      } catch (error) { failure ??= error; }
      busy = false;
      if (failure) report(failure);
      else show();
    }
  }

  open.onclick = async () => {
    setChoices(folder, config?.active?.folder || '');
    show();
    dialog.showModal();
    if (!settings || busy || changing) return;
    try {
      config = await settings();
      setChoices(folder, config?.active?.folder || '');
      show();
    } catch (error) { report(error); }
  };
  choose.onclick = async () => {
    changing = true;
    show();
    try {
      const handle = await window.showDirectoryPicker({id: 'pagekeep-import', mode: 'read'});
      const saved = await settings() || {sources: []};
      let source;
      for (const item of saved.sources) {
        if (await item.handle.isSameEntry(handle)) { source = item; break; }
      }
      const id = source?.id || crypto.randomUUID();
      const active = {id, handle, folder: folder.value};
      config = {active, sources: [...saved.sources.filter(item => item.id !== id), {id, handle}]};
      await settings(config);
      message = '';
    } catch (error) {
      if (error.name !== 'AbortError') report(error);
      return;
    } finally { changing = false; show(); }
    await check();
  };
  folder.onchange = async () => {
    if (!config?.active || changing || busy) return;
    config = {...config, active: {...config.active, folder: folder.value}};
    try { await settings(config); }
    catch (error) { report(error); }
  };
  scan.onclick = () => check(true);
  stop.onclick = async () => {
    changing = true;
    show();
    try {
      const saved = await settings();
      config = {...saved, active: null};
      await settings(config);
      message = '已停止監看。已匯入的書頁保留在書庫。';
    } catch (error) { report(error); }
    finally { changing = false; show(); }
  };
  show();
  if (supported) {
    check();
    setInterval(() => check(), interval);
    document.addEventListener('visibilitychange', () => check());
  }
  return async (previous, name) => {
    if (!settings) return;
    const saved = await settings();
    if (saved?.active?.folder !== previous) return;
    config = {...saved, active: {...saved.active, folder: name}};
    await settings(config);
    if (dialog.open) setChoices(folder, name);
  };
}
