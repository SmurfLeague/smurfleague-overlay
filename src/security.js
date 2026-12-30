const { app, net, safeStorage, session, shell } = require('electron');
const path = require('path');
const fs = require('fs');

const { APP_ORIGIN, DESKTOP_DEVICE_HASH } = require('./constants');
const { state } = require('./state');
const { normalizeDesktopRlId } = require('./replayHeaderParser');
const { detectSteamLocalPlayerHint, pushDesktopState } = require('./configStore');

function openSafeExternalUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return false;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol === 'https:') {
      void shell.openExternal(parsed.toString());
      return true;
    }
    if (
      parsed.protocol === 'http:' &&
      (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1') &&
      APP_ORIGIN.startsWith('http://')
    ) {
      void shell.openExternal(parsed.toString());
      return true;
    }
  } catch {
    return false;
  }
  return false;
}

function isAppOriginUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim() || !APP_ORIGIN) return false;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.origin === APP_ORIGIN) return true;
    if (
      (APP_ORIGIN.startsWith('http://localhost:') || APP_ORIGIN.startsWith('http://127.0.0.1:')) &&
      (parsed.origin.startsWith('http://localhost:') || parsed.origin.startsWith('http://127.0.0.1:'))
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

function isTrustedAppSender(event) {
  try {
    const rawUrl =
      (event && event.senderFrame && event.senderFrame.url) ||
      (event && event.sender && typeof event.sender.getURL === 'function' && event.sender.getURL()) ||
      '';
    return isAppOriginUrl(rawUrl);
  } catch {
    return false;
  }
}

function getAuthSessionPath() {
  return path.join(app.getPath('userData'), 'auth-session.enc');
}

function savePersistedAuthToken(token) {
  const sessionPath = getAuthSessionPath();
  if (!token) {
    try {
      if (fs.existsSync(sessionPath)) fs.unlinkSync(sessionPath);
    } catch {
      // Ignore cleanup error
    }
    try {
      if (APP_ORIGIN && session?.defaultSession?.cookies) {
        void session.defaultSession.cookies.remove(APP_ORIGIN, 'boostline_session').catch(() => {});
      }
    } catch {
      // Ignore cookie removal error
    }
    return;
  }
  try {
    if (safeStorage && typeof safeStorage.isEncryptionAvailable === 'function' && safeStorage.isEncryptionAvailable()) {
      const encrypted = safeStorage.encryptString(token);
      fs.writeFileSync(sessionPath, encrypted.toString('base64'), 'utf8');
    }
  } catch {
    // Keychain unavailable
  }
}

async function loadPersistedAuthToken() {
  const sessionPath = getAuthSessionPath();
  try {
    if (
      fs.existsSync(sessionPath) &&
      safeStorage &&
      typeof safeStorage.isEncryptionAvailable === 'function' &&
      safeStorage.isEncryptionAvailable()
    ) {
      const rawB64 = fs.readFileSync(sessionPath, 'utf8').trim();
      if (rawB64) {
        const decrypted = safeStorage.decryptString(Buffer.from(rawB64, 'base64')).trim();
        if (decrypted.length >= 16 && decrypted.length <= 256) {
          state.accountAuthToken = decrypted;
        }
      }
    }
  } catch {
    // Corrupt encrypted session file
  }

  try {
    if (APP_ORIGIN && session?.defaultSession?.cookies) {
      const existingCookies = await session.defaultSession.cookies.get({
        url: APP_ORIGIN,
        name: 'boostline_session',
      });
      const cookieVal = existingCookies?.[0]?.value ? String(existingCookies[0].value).trim() : '';
      if (!state.accountAuthToken && cookieVal.length >= 16 && cookieVal.length <= 256) {
        state.accountAuthToken = cookieVal;
        savePersistedAuthToken(cookieVal);
      } else if (state.accountAuthToken && !cookieVal) {
        const isHttps = APP_ORIGIN.startsWith('https://');
        await session.defaultSession.cookies.set({
          url: APP_ORIGIN,
          name: 'boostline_session',
          value: state.accountAuthToken,
          path: '/',
          httpOnly: true,
          secure: isHttps,
          sameSite: isHttps ? 'no_restriction' : 'lax',
          expirationDate: Math.floor(Date.now() / 1000) + 30 * 24 * 60 * 60,
        });
      }
    }
  } catch {
    // Non-fatal cookie bridge sync
  }
}

function clearDesktopAppReadToken() {
  state.appReadToken = null;
  state.appReadTokenExpiresAt = 0;
}

async function readDesktopOriginCookies() {
  const result = { ownerGate: '', sessionToken: '' };
  if (!APP_ORIGIN) return result;
  let targetHost = '';
  try {
    targetHost = new URL(APP_ORIGIN).hostname.toLowerCase();
  } catch {
    return result;
  }
  const sessions = [];
  const hudWin = state.hudWin;
  try {
    if (hudWin && !hudWin.isDestroyed() && hudWin.webContents?.session?.cookies) {
      sessions.push(hudWin.webContents.session);
    }
  } catch {
    // Ignore
  }
  if (session?.defaultSession?.cookies && !sessions.includes(session.defaultSession)) {
    sessions.push(session.defaultSession);
  }
  const hostMatches = (cookieDomain) => {
    const d = String(cookieDomain || '').trim().toLowerCase().replace(/^\./, '');
    if (!d) return false;
    return targetHost === d || targetHost.endsWith('.' + d);
  };
  for (const sess of sessions) {
    try {
      const byUrl = await sess.cookies.get({ url: APP_ORIGIN });
      for (const c of byUrl || []) {
        if (c.name === 'boostline_owner_gate' && !result.ownerGate && c.value) {
          result.ownerGate = String(c.value).trim();
        } else if (c.name === 'boostline_session' && !result.sessionToken && c.value) {
          result.sessionToken = String(c.value).trim();
        }
      }
      if (!result.ownerGate) {
        const ownerCookies = await sess.cookies.get({ name: 'boostline_owner_gate' });
        for (const c of ownerCookies || []) {
          if (c.value && hostMatches(c.domain)) {
            result.ownerGate = String(c.value).trim();
            break;
          }
        }
      }
      if (!result.sessionToken) {
        const sessCookies = await sess.cookies.get({ name: 'boostline_session' });
        for (const c of sessCookies || []) {
          if (c.value && hostMatches(c.domain)) {
            result.sessionToken = String(c.value).trim();
            break;
          }
        }
      }
    } catch {
      // Non-fatal cookie inspection
    }
    if (result.ownerGate && result.sessionToken) break;
  }
  if (!state.accountAuthToken && result.sessionToken.length >= 16 && result.sessionToken.length <= 256) {
    state.accountAuthToken = result.sessionToken;
    try {
      savePersistedAuthToken(result.sessionToken);
    } catch {
      // Non-fatal
    }
  }
  return result;
}

async function buildDesktopSiteAuthHeaders(extraHeaders) {
  const headers = Object.assign(
    {
      'X-BoostLine-Device': DESKTOP_DEVICE_HASH,
      'X-Requested-With': 'BoostLine',
    },
    extraHeaders || {}
  );
  const cookies = await readDesktopOriginCookies();
  const effectiveSession = state.accountAuthToken || cookies.sessionToken || '';
  if (effectiveSession) {
    headers.Authorization = 'Bearer ' + effectiveSession;
  }
  const betaInviteCode = state.betaInviteCode;
  if (betaInviteCode) {
    headers['X-BoostLine-Invite'] = betaInviteCode;
  }
  const cookieParts = [];
  if (cookies.ownerGate) {
    cookieParts.push('boostline_owner_gate=' + cookies.ownerGate);
  }
  if (cookies.sessionToken) {
    cookieParts.push('boostline_session=' + cookies.sessionToken);
  }
  if (cookieParts.length > 0) {
    headers.Cookie = cookieParts.join('; ');
  }
  return headers;
}

async function ensureDesktopAppReadToken(forceRefresh) {
  if (!APP_ORIGIN) return null;
  const now = Date.now();
  if (!forceRefresh && state.appReadToken && state.appReadTokenExpiresAt - 30000 > now) {
    return state.appReadToken;
  }
  if (!forceRefresh && state.appReadTokenPromise) {
    return state.appReadTokenPromise;
  }
  const pending = (async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3000);
    try {
      const reqHeaders = await buildDesktopSiteAuthHeaders({
        'Content-Type': 'application/json',
      });
      const resp = await net.fetch(APP_ORIGIN + '/api/app/read-session', {
        method: 'POST',
        credentials: 'include',
        headers: reqHeaders,
        body: '{}',
        signal: controller.signal,
      });
      if (!resp.ok) return null;
      const json = await resp.json().catch(() => null);
      if (!json || !json.ok || typeof json.token !== 'string' || !json.token.trim()) {
        return null;
      }
      const cleanToken = json.token.trim();
      const parsedExp = typeof json.expiresAt === 'string' ? Date.parse(json.expiresAt) : NaN;
      state.appReadToken = cleanToken;
      state.appReadTokenExpiresAt = Number.isFinite(parsedExp)
        ? parsedExp
        : Date.now() + (typeof json.ttlMs === 'number' && json.ttlMs > 0 ? json.ttlMs : 20 * 60000);
      return cleanToken;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
      if (state.appReadTokenPromise === pending) {
        state.appReadTokenPromise = null;
      }
    }
  })();
  state.appReadTokenPromise = pending;
  return pending;
}

function getDesktopLocalRlId(overrideRlId) {
  const explicit = normalizeDesktopRlId(overrideRlId);
  if (explicit) return explicit;
  let fallback = null;
  if (Array.isArray(state.localPlayerKeys)) {
    for (const rawKey of state.localPlayerKeys) {
      const norm = normalizeDesktopRlId(rawKey);
      if (!norm) continue;
      const idx = norm.indexOf(':');
      const plat = norm.slice(0, idx);
      const val = norm.slice(idx + 1);
      const isAuthId =
        (plat === 'steam' && /^\d{15,20}$/.test(val)) ||
        /^[0-9a-f]{32}$/i.test(val) ||
        ((plat === 'xbl' || plat === 'switch') && /^\d{8,24}$/.test(val));
      if (isAuthId) return norm;
      if (!fallback) fallback = norm;
    }
  }
  if (fallback) return fallback;
  try {
    const steamHint = detectSteamLocalPlayerHint();
    if (steamHint && steamHint.platformId && /^\d{15,20}$/.test(String(steamHint.platformId).trim())) {
      return 'steam:' + String(steamHint.platformId).trim();
    }
  } catch {
    // Steam hint unavailable
  }
  return null;
}

async function getDesktopAppReadHeaders(forceRefreshReadToken, overrideRlId) {
  const headers = {
    'Content-Type': 'application/json',
    'X-BoostLine-Device': DESKTOP_DEVICE_HASH,
    'X-Requested-With': 'BoostLine',
  };
  const betaInviteCode = state.betaInviteCode;
  if (betaInviteCode) {
    headers['X-BoostLine-Invite'] = betaInviteCode;
  }
  const localRlId = getDesktopLocalRlId(overrideRlId);
  if (localRlId) {
    headers['X-BoostLine-RL-Id'] = localRlId;
  }
  if (state.accountAuthToken) {
    headers.Authorization = 'Bearer ' + state.accountAuthToken;
  } else {
    const token = await ensureDesktopAppReadToken(Boolean(forceRefreshReadToken));
    if (token) {
      headers['X-BoostLine-Read-Token'] = token;
    }
  }
  return headers;
}

async function syncAccountAdminStatus() {
  const rebuildMenu = () => {
    if (state.hooks.rebuildTrayMenu) state.hooks.rebuildTrayMenu();
  };
  if (!APP_ORIGIN || !state.accountAuthToken) {
    state.accountIsAdmin = false;
    pushDesktopState();
    rebuildMenu();
    return false;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3500);
  try {
    const resp = await net.fetch(APP_ORIGIN + '/api/accounts/me', {
      method: 'GET',
      headers: {
        'X-BoostLine-Device': DESKTOP_DEVICE_HASH,
        'X-Requested-With': 'BoostLine',
        Authorization: 'Bearer ' + state.accountAuthToken,
      },
      signal: controller.signal,
    });
    if (resp.status === 401) {
      state.accountAuthToken = null;
      state.accountIsAdmin = false;
      savePersistedAuthToken(null);
      pushDesktopState();
      rebuildMenu();
      return false;
    }
    if (!resp.ok) {
      state.accountIsAdmin = false;
      pushDesktopState();
      rebuildMenu();
      return false;
    }
    const data = await resp.json().catch(() => null);
    const acc = data && data.account ? data.account : null;
    state.accountIsAdmin = Boolean(
      acc &&
        acc.role === 'admin' &&
        acc.status === 'active'
    );
    pushDesktopState();
    rebuildMenu();
    return state.accountIsAdmin;
  } catch {
    state.accountIsAdmin = false;
    pushDesktopState();
    rebuildMenu();
    return false;
  } finally {
    clearTimeout(timer);
  }
}

function getBallchasingKeyPath() {
  return path.join(app.getPath('userData'), 'ballchasing-key.enc');
}

function maskBallchasingKey(key) {
  const clean = String(key || '').trim();
  if (!clean) return null;
  if (clean.length <= 4) return '••••';
  return '••••' + clean.slice(-4);
}

function savePersistedBallchasingKey(key) {
  const keyPath = getBallchasingKeyPath();
  const clean = typeof key === 'string' ? key.trim() : '';
  if (!clean) {
    state.ballchasingApiKey = '';
    try {
      if (fs.existsSync(keyPath)) fs.unlinkSync(keyPath);
    } catch {
      // Ignore cleanup error
    }
    return { ok: true, encrypted: true };
  }
  if (clean.length < 8 || clean.length > 128) {
    return { ok: false, error: 'Ballchasing API key format looks invalid.' };
  }
  state.ballchasingApiKey = clean;
  state.missingKeyNotifiedFiles.clear();
  try {
    if (safeStorage && typeof safeStorage.isEncryptionAvailable === 'function' && safeStorage.isEncryptionAvailable()) {
      const encrypted = safeStorage.encryptString(clean);
      fs.writeFileSync(keyPath, encrypted.toString('base64'), 'utf8');
      return { ok: true, encrypted: true };
    }
    return { ok: true, encrypted: false };
  } catch {
    return { ok: true, encrypted: false };
  }
}

function loadPersistedBallchasingKey() {
  const keyPath = getBallchasingKeyPath();
  try {
    if (
      fs.existsSync(keyPath) &&
      safeStorage &&
      typeof safeStorage.isEncryptionAvailable === 'function' &&
      safeStorage.isEncryptionAvailable()
    ) {
      const rawB64 = fs.readFileSync(keyPath, 'utf8').trim();
      if (rawB64) {
        const decrypted = safeStorage.decryptString(Buffer.from(rawB64, 'base64')).trim();
        if (decrypted.length >= 8 && decrypted.length <= 128) {
          state.ballchasingApiKey = decrypted;
        }
      }
    }
  } catch {
    // Corrupt encrypted key file
  }
}

module.exports = {
  openSafeExternalUrl,
  isAppOriginUrl,
  isTrustedAppSender,
  savePersistedAuthToken,
  loadPersistedAuthToken,
  clearDesktopAppReadToken,
  readDesktopOriginCookies,
  buildDesktopSiteAuthHeaders,
  ensureDesktopAppReadToken,
  getDesktopLocalRlId,
  getDesktopAppReadHeaders,
  syncAccountAdminStatus,
  maskBallchasingKey,
  savePersistedBallchasingKey,
  loadPersistedBallchasingKey,
};
