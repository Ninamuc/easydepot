/* EasyDepot – OneDrive: beim Öffnen neue Dateien aus dem Ordner holen.
   Anmeldung direkt bei Microsoft (OAuth mit PKCE, ohne eigenen Server).
   Die App bekommt nur Leserechte auf Dateien (Files.Read) und lädt nichts hoch. */
(function () {
  'use strict';
  // Anwendungs-ID aus der App-Registrierung bei Microsoft (nicht geheim). Leer = Funktion aus.
  const CLIENT_ID = '9748c9bd-3bd1-4660-b530-90c4f12d5825';
  const AUTHORITY = 'https://login.microsoftonline.com/common/oauth2/v2.0';
  const SCOPE = 'offline_access Files.Read User.Read';
  const GRAPH = 'https://graph.microsoft.com/v1.0';
  const KEY = 'easydepot.cloud';
  const redirectUri = () => location.origin + location.pathname;

  const load = () => { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch (e) { return {}; } };
  const store = (x) => localStorage.setItem(KEY, JSON.stringify(x));
  let tok = load();

  const b64url = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const randomString = (n = 48) => b64url(crypto.getRandomValues(new Uint8Array(n)));

  async function login(silent) {
    const verifier = randomString(), st = randomString(16);
    sessionStorage.setItem('easydepot.pkce', JSON.stringify({ verifier, state: st, silent: !!silent }));
    localStorage.setItem('easydepot.pkce', JSON.stringify({ verifier, state: st, silent: !!silent })); // Home-Bildschirm-App: sessionStorage geht beim Umleiten manchmal verloren
    const challenge = b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
    const q = new URLSearchParams({
      client_id: CLIENT_ID, response_type: 'code', redirect_uri: redirectUri(), scope: SCOPE,
      code_challenge: challenge, code_challenge_method: 'S256', state: st, response_mode: 'query',
    });
    q.set('prompt', silent ? 'none' : 'select_account'); // beim Verbinden immer die Kontoauswahl zeigen
    if (silent && tok.account) q.set('login_hint', tok.account);
    location.assign(`${AUTHORITY}/authorize?${q}`);
  }

  async function tokenRequest(params) {
    const r = await fetch(`${AUTHORITY}/token`, {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: CLIENT_ID, scope: SCOPE, redirect_uri: redirectUri(), ...params }),
    });
    const j = await r.json();
    if (!r.ok) throw Object.assign(new Error(j.error_description || j.error || 'Anmeldung fehlgeschlagen'), { code: j.error });
    tok = { ...tok, access: j.access_token, refresh: j.refresh_token || tok.refresh, exp: Date.now() + (j.expires_in - 60) * 1000, connected: true, needsLogin: false };
    store(tok);
    return tok.access;
  }

  // Nach der Rückkehr von Microsoft: ?code=… gegen Token tauschen. Gibt zurück, was passiert ist.
  async function handleRedirect() {
    const q = new URLSearchParams(location.search);
    if (!q.has('code') && !q.has('error')) return null;
    const saved = JSON.parse(sessionStorage.getItem('easydepot.pkce') || localStorage.getItem('easydepot.pkce') || 'null');
    sessionStorage.removeItem('easydepot.pkce'); localStorage.removeItem('easydepot.pkce');
    history.replaceState(null, '', redirectUri());
    if (!saved || q.get('state') !== saved.state) return { ok: false, error: 'Anmeldung abgebrochen.' };
    if (q.has('error')) {
      tok = { ...tok, needsLogin: true }; store(tok);
      return { ok: false, silent: saved.silent, error: q.get('error_description') || q.get('error') };
    }
    try {
      await tokenRequest({ grant_type: 'authorization_code', code: q.get('code'), code_verifier: saved.verifier });
      try {
        const me = await (await graph('/me?$select=userPrincipalName,mail')).json();
        tok.account = me.userPrincipalName || me.mail || ''; store(tok);
      } catch (e) { /* nur Anzeige */ }
      return { ok: true, silent: saved.silent };
    } catch (e) { return { ok: false, error: e.message }; }
  }

  // Gültiges Token oder null (dann ist eine neue Anmeldung nötig)
  async function token() {
    if (tok.access && tok.exp > Date.now()) return tok.access;
    if (!tok.refresh) return null;
    try { return await tokenRequest({ grant_type: 'refresh_token', refresh_token: tok.refresh }); }
    catch (e) { tok = { ...tok, access: null, refresh: null, needsLogin: true }; store(tok); return null; }
  }

  async function graph(path) {
    const t = await token();
    if (!t) throw Object.assign(new Error('Anmeldung abgelaufen'), { code: 'login' });
    const r = await fetch(GRAPH + path, { headers: { Authorization: 'Bearer ' + t } });
    if (r.status === 401) { tok = { ...tok, access: null }; store(tok); }
    return r;
  }

  // Dateien im Ordner (PDF und CSV). Ordner relativ zu "Meine Dateien".
  async function listFolder(folder) {
    const enc = folder.split('/').map(encodeURIComponent).join('/');
    let url = `/me/drive/root:/${enc}:/children?$top=200`;
    const out = [];
    while (url) {
      const r = await graph(url);
      if (r.status === 404) throw Object.assign(new Error(`Ordner „${folder}“ nicht gefunden`), { code: 'nofolder' });
      if (!r.ok) throw new Error('OneDrive antwortet nicht (' + r.status + ')');
      const j = await r.json();
      for (const it of j.value || []) {
        if (it.file && /\.(pdf|csv|plist)$/i.test(it.name)) out.push({ id: it.id, name: it.name, size: it.size, modified: it.lastModifiedDateTime, url: it['@microsoft.graph.downloadUrl'] });
      }
      url = j['@odata.nextLink'] ? j['@odata.nextLink'].replace(GRAPH, '') : null;
    }
    return out;
  }

  async function download(item) {
    const r = item.url ? await fetch(item.url) : await graph(`/me/drive/items/${item.id}/content`);
    if (!r.ok) throw new Error('Download fehlgeschlagen: ' + item.name);
    const blob = await r.blob();
    return new File([blob], item.name, { type: /\.csv$/i.test(item.name) ? 'text/csv' : /\.plist$/i.test(item.name) ? 'text/xml' : 'application/pdf' });
  }

  function logout() { tok = {}; store(tok); }

  window.EasyCloud = {
    configured: () => !!CLIENT_ID,
    connected: () => !!(CLIENT_ID && tok.connected),
    needsLogin: () => !!tok.needsLogin,
    account: () => tok.account || '',
    login, handleRedirect, listFolder, download, logout,
  };
})();
