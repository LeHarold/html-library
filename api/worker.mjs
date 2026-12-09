const maxHtml = 1024 * 1024;
const ids = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

async function getAccount(request, clientId) {
  const authorization = request.headers.get('Authorization');
  if (!authorization?.startsWith('Bearer ') || !clientId) return null;
  const token = authorization.slice(7);
  const endpoint = new URL('https://oauth2.googleapis.com/tokeninfo');
  endpoint.searchParams.set('access_token', token);
  const verification = await fetch(endpoint);
  if (!verification.ok) return null;
  const info = await verification.json();
  if (info.aud !== clientId || Number(info.expires_in) <= 0) return null;
  const profile = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {headers: {Authorization: authorization}});
  if (!profile.ok) return null;
  const account = await profile.json();
  if (!account.sub || account.email_verified !== true || typeof account.email !== 'string') return null;
  return {id: account.sub, email: account.email.toLowerCase()};
}

async function readLimited(request, maximum) {
  const reader = request.body?.getReader();
  if (!reader) throw new Error('missing body');
  const decoder = new TextDecoder();
  let content = '';
  let length = 0;
  for (;;) {
    const {done, value} = await reader.read();
    if (done) return JSON.parse(content + decoder.decode());
    length += value.length;
    if (length > maximum) {
      await reader.cancel();
      throw new RangeError('request too large');
    }
    content += decoder.decode(value, {stream: true});
  }
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin');
    const allowed = (env.ALLOWED_ORIGINS || '').split(',').map(value => value.trim()).includes(origin);
    const headers = new Headers({'Cache-Control': 'no-store', 'Vary': 'Origin', 'X-Content-Type-Options': 'nosniff'});
    if (allowed) {
      headers.set('Access-Control-Allow-Origin', origin);
      headers.set('Access-Control-Allow-Methods', 'GET, PUT, DELETE, OPTIONS');
      headers.set('Access-Control-Allow-Headers', 'Authorization, Content-Type');
    }
    const reply = (body, status = 200) => Response.json(body, {status, headers});
    const error = (message, status) => reply({error: message}, status);
    if (origin && !allowed) return error('網站來源未獲授權', 403);
    if (request.method === 'OPTIONS') return new Response(null, {status: 204, headers});

    const path = new URL(request.url).pathname;
    const id = /^\/books\/([^/]+)$/.exec(path)?.[1];
    if (!ids.test(id || '')) return error('找不到書頁', 404);

    try {
      if (request.method === 'GET') {
        const book = await env.DB.prepare('SELECT title, html, visibility, owner, emails FROM shares WHERE id = ? AND visibility != ?').bind(id, 'private').first();
        if (!book) return error('找不到書頁，或連結已關閉', 404);
        if (book.visibility === 'restricted') {
          const account = await getAccount(request, env.GOOGLE_CLIENT_ID);
          if (!account) return error('請使用 Google 登入', 401);
          if (account.id !== book.owner && !JSON.parse(book.emails).includes(account.email)) return error('這個 Google 帳號沒有閱讀權限', 403);
        }
        return reply({title: book.title, html: book.html});
      }
      if (request.method !== 'PUT' && request.method !== 'DELETE') return error('不支援的操作', 405);
      const account = await getAccount(request, env.GOOGLE_CLIENT_ID);
      if (!account) return error('請使用 Google 登入', 401);
      if (request.method === 'DELETE') {
        const change = await env.DB.prepare("UPDATE shares SET title='', html='', visibility='private', emails='[]' WHERE id=? AND owner=?").bind(id, account.id).run();
        if (!change.meta.changes) {
          const existing = await env.DB.prepare('SELECT id FROM shares WHERE id=?').bind(id).first();
          if (existing) return error('你沒有管理這個連結的權限', 403);
        }
        return reply({ok: true});
      }
      let book;
      try { book = await readLimited(request, maxHtml * 6 + 65536); }
      catch (failure) { return error('書頁資料格式有誤或超過上限', failure instanceof RangeError ? 413 : 400); }
      if (!book || typeof book.title !== 'string' || !book.title.trim() || book.title.length > 160 ||
          typeof book.html !== 'string' || new TextEncoder().encode(book.html).length > maxHtml ||
          !['link', 'restricted'].includes(book.visibility) || !Array.isArray(book.emails) ||
          book.emails.length > 100 || book.emails.some(email => typeof email !== 'string' || email.length > 254 || !emailPattern.test(email)) ||
          (book.visibility === 'restricted' && !book.emails.length)) return error('書頁資料格式有誤', 400);
      const emails = book.visibility === 'restricted' ? [...new Set(book.emails.map(email => email.toLowerCase()))] : [];
      const result = await env.DB.prepare(`
        INSERT INTO shares (id, owner, title, html, visibility, emails) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET title=excluded.title, html=excluded.html, visibility=excluded.visibility, emails=excluded.emails
        WHERE shares.owner=excluded.owner
      `).bind(id, account.id, book.title.trim(), book.html, book.visibility, JSON.stringify(emails)).run();
      if (!result.meta.changes) return error('你沒有管理這個連結的權限', 403);
      return reply({ok: true});
    } catch (failure) {
      console.error('Pagekeep API request failed', failure.name);
      return error('分享服務暫時無法使用', 503);
    }
  }
};
