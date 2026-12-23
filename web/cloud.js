const config = window.PAGEKEEP_CONFIG;
const credentialKey = 'pagekeep-drive-session';
let credential;
try {
  const saved = JSON.parse(sessionStorage.getItem(credentialKey));
  if (saved?.client === config.googleClientId && saved.owner === localStorage.getItem('pagekeep-drive-owner') &&
      saved.drive === true && typeof saved.token === 'string' && Number.isFinite(saved.expires) && saved.expires > Date.now()) credential = saved;
  else sessionStorage.removeItem(credentialKey);
} catch {}
let clientLoader;
let pendingLogin;

function loadGoogle() {
  clientLoader ??= new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://accounts.google.com/gsi/client';
    script.onload = resolve;
    script.onerror = () => { clientLoader = undefined; script.remove(); reject(new Error('無法載入 Google 登入服務')); };
    document.head.append(script);
  });
  return clientLoader;
}

export function connected() {
  return Boolean(credential && credential.expires > Date.now());
}

export const googleConfigured = Boolean(config.googleClientId);
export const shareConfigured = Boolean(config.apiUrl && googleConfigured);

export async function authorize(forDrive = false) {
  if (!googleConfigured) throw new Error('網站尚未設定 Google OAuth');
  if (connected() && (!forDrive || credential.drive)) return credential.token;
  if (pendingLogin) return pendingLogin.then(() => authorize(forDrive));
  pendingLogin = (async () => {
    await loadGoogle();
    return new Promise((resolve, reject) => {
      const client = google.accounts.oauth2.initTokenClient({
        client_id: config.googleClientId,
        scope: forDrive ? 'openid email https://www.googleapis.com/auth/drive.appdata' : 'openid email',
        callback: async response => {
          if (response.error) return reject(new Error('Google 授權未完成'));
          const drive = (response.scope || '').split(' ').includes('https://www.googleapis.com/auth/drive.appdata');
          if (forDrive && !drive) return reject(new Error('請允許存取此應用程式的 Drive 備份空間'));
          let owner;
          if (drive) {
            try {
              const profile = await checked(await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
                headers: {Authorization: 'Bearer ' + response.access_token}
              }));
              if (!profile.sub) throw new Error('無法識別 Google 帳號');
              const binding = localStorage.getItem('pagekeep-drive-owner');
              if (binding && binding !== profile.sub) throw new Error('此瀏覽器的書庫已綁定另一個 Google 帳號，請使用原帳號或切換瀏覽器使用者設定檔');
              owner = profile.sub;
              localStorage.setItem('pagekeep-drive-owner', owner);
            } catch (error) { return reject(error); }
          }
          credential = {token: response.access_token, expires: Date.now() + (Number(response.expires_in) - 30) * 1000, drive, owner, client: config.googleClientId};
          if (drive) {
            try { sessionStorage.setItem(credentialKey, JSON.stringify(credential)); } catch {}
          }
          resolve(credential.token);
        },
        error_callback: () => reject(new Error('Google 登入視窗已關閉或遭到封鎖'))
      });
      const hint = forDrive ? localStorage.getItem('pagekeep-drive-owner') : null;
      client.requestAccessToken(hint ? {prompt: '', hint} : {prompt: ''});
    });
  })();
  try { return await pendingLogin; } finally { pendingLogin = undefined; }
}

export function driveConnected() { return connected() && credential.drive; }

async function checked(response, failedToken) {
  if (!response.ok) {
    let message;
    try { message = (await response.json()).error; } catch {}
    if (response.status === 401 && failedToken && failedToken === credential?.token) {
      credential = undefined;
      try { sessionStorage.removeItem(credentialKey); } catch {}
    }
    throw new Error(typeof message === 'string' ? message : '雲端請求失敗（' + response.status + '）');
  }
  return response.json();
}

async function drive(path, options = {}) {
  if (!driveConnected()) throw new Error('請重新連接 Google Drive');
  const token = credential.token;
  return checked(await fetch('https://www.googleapis.com/' + path, {
    ...options, headers: {...options.headers, Authorization: 'Bearer ' + token}
  }), token);
}

export async function driveBackup() {
  const query = new URLSearchParams({spaces: 'appDataFolder', q: "name = 'pagekeep-backup.json' and trashed = false", fields: 'files(id),nextPageToken', orderBy: 'modifiedTime desc'});
  const {files} = await drive('drive/v3/files?' + query);
  if (!files.length) return {id: null, books: [], pageStates: [], bookmarks: []};
  const data = await drive('drive/v3/files/' + files[0].id + '?alt=media');
  if (data.version !== 1 || !Array.isArray(data.books)) throw new Error('無法辨識備份格式');
  return {id: files[0].id, books: data.books, pageStates: data.pageStates ?? [], bookmarks: data.bookmarks ?? []};
}

export function uploadBackup(id, books, pageStates, bookmarks) {
  const boundary = 'pagekeep-' + crypto.randomUUID();
  const metadata = id ? {name: 'pagekeep-backup.json'} : {name: 'pagekeep-backup.json', parents: ['appDataFolder']};
  return drive('upload/drive/v3/files' + (id ? '/' + id : '') + '?uploadType=multipart', {
    method: id ? 'PATCH' : 'POST',
    headers: {'Content-Type': 'multipart/related; boundary=' + boundary},
    body: '--' + boundary + '\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n' +
      JSON.stringify(metadata) + '\r\n--' + boundary + '\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n' +
      JSON.stringify({version: 1, books, pageStates, bookmarks}) + '\r\n--' + boundary + '--'
  });
}

export async function shareRequest(id, {method = 'GET', book, authenticate = false} = {}) {
  if (!shareConfigured) throw new Error('網站尚未設定分享服務');
  const headers = {};
  if (authenticate) headers.Authorization = 'Bearer ' + await authorize();
  if (book) headers['Content-Type'] = 'application/json';
  const response = await fetch(config.apiUrl.replace(/\/$/, '') + '/books/' + encodeURIComponent(id), {
    method, headers, body: book && JSON.stringify(book), cache: 'no-store'
  });
  return checked(response, headers.Authorization?.slice(7));
}
