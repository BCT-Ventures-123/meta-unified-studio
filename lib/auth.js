'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { DATA_DIR, atomicWriteJson } = require('./store');
const { parseJsonEnv } = require('./env');

const USERS_PATH = path.join(DATA_DIR, 'users.json');
const COOKIE_NAME = 'meta_studio_sess';
const ADMIN_COOKIE_NAME = 'meta_studio_adm';
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const ADMIN_UNLOCK_TTL_MS = 60 * 60 * 1000; // 1 hour temporary admin unlock

function hashSecret(secret, salt = crypto.randomBytes(16).toString('hex')) {
  const derived = crypto.scryptSync(String(secret || ''), salt, 32).toString('hex');
  return `${salt}:${derived}`;
}

function verifySecret(secret, storedHash) {
  if (!storedHash || !storedHash.includes(':')) return false;
  const [salt, keyHex] = storedHash.split(':');
  const derived = crypto.scryptSync(String(secret || ''), salt, 32);
  const keyBuf = Buffer.from(keyHex, 'hex');
  if (derived.length !== keyBuf.length) return false;
  return crypto.timingSafeEqual(derived, keyBuf);
}

function defaultUsersStore() {
  const bootstrapUsers = parseJsonEnv('USERS_BOOTSTRAP_JSON', null);
  if (bootstrapUsers && Array.isArray(bootstrapUsers.users) && bootstrapUsers.users.length && bootstrapUsers.adminPinHash) {
    return {
      sessionSecret: bootstrapUsers.sessionSecret || process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex'),
      adminPinHash: bootstrapUsers.adminPinHash,
      isDefaultSetup: !!bootstrapUsers.isDefaultSetup,
      users: bootstrapUsers.users
    };
  }
  const defaultPin = process.env.ADMIN_PIN || 'changeme-pin';
  const defaultPass = process.env.DEFAULT_USER_PASS || 'changeme';
  const defaultUser = String(process.env.DEFAULT_ADMIN_USER || 'admin').trim().toLowerCase() || 'admin';
  const defaultDisplay = String(process.env.DEFAULT_ADMIN_DISPLAY || (defaultUser.charAt(0).toUpperCase() + defaultUser.slice(1))).trim();
  return {
    sessionSecret: process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex'),
    adminPinHash: hashSecret(defaultPin),
    isDefaultSetup: true,
    users: [
      { username: defaultUser, displayName: defaultDisplay, role: 'admin', passHash: hashSecret(defaultPass), active: true }
    ]
  };
}

let cachedUsers = null;

function loadUsersStore() {
  if (cachedUsers) return cachedUsers;
  if (fs.existsSync(USERS_PATH)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(USERS_PATH, 'utf8'));
      if (parsed && Array.isArray(parsed.users) && parsed.sessionSecret) {
        cachedUsers = parsed;
        return cachedUsers;
      }
    } catch {}
  }
  cachedUsers = defaultUsersStore();
  atomicWriteJson(USERS_PATH, cachedUsers);
  return cachedUsers;
}

function saveUsersStore(next) {
  cachedUsers = next;
  atomicWriteJson(USERS_PATH, cachedUsers);
  return cachedUsers;
}

function signToken(payloadObj, secret) {
  const b64 = Buffer.from(JSON.stringify(payloadObj), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(b64).digest('base64url');
  return `${b64}.${sig}`;
}

function verifyToken(token, secret) {
  if (!token || !token.includes('.')) return null;
  const [b64, sig] = token.split('.');
  const expected = crypto.createHmac('sha256', secret).update(b64).digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) return null;
  try {
    const obj = JSON.parse(Buffer.from(b64, 'base64url').toString('utf8'));
    if (obj.exp && Date.now() > obj.exp) return null;
    return obj;
  } catch {
    return null;
  }
}

function parseCookies(req) {
  const raw = req.headers.cookie || '';
  const out = {};
  raw.split(';').forEach(part => {
    const idx = part.indexOf('=');
    if (idx <= 0) return;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    try { out[k] = decodeURIComponent(v); } catch { out[k] = v; }
  });
  return out;
}

function buildCookieHeader(name, value, maxAgeSec, req) {
  const isHttps = (req.headers['x-forwarded-proto'] || '').toLowerCase() === 'https';
  const parts = [
    `${name}=${encodeURIComponent(value)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAgeSec}`
  ];
  if (isHttps) parts.push('Secure');
  return parts.join('; ');
}

function authenticateLogin(username, password) {
  const store = loadUsersStore();
  const uname = String(username || '').trim().toLowerCase();
  const user = store.users.find(u => u.username === uname && u.active !== false);
  if (!user) return null;
  if (!verifySecret(password, user.passHash)) return null;
  return {
    username: user.username,
    displayName: user.displayName,
    role: user.role
  };
}

function getSessionFromRequest(req) {
  if (process.env.STUDIO_AUTH_DISABLED === '1') {
    return {
      authenticated: true,
      username: 'local',
      displayName: 'Local Admin',
      role: 'admin',
      adminUnlocked: true
    };
  }
  const store = loadUsersStore();
  const cookies = parseCookies(req);
  const payload = verifyToken(cookies[COOKIE_NAME], store.sessionSecret);
  if (!payload || !payload.username) {
    return { authenticated: false, adminUnlocked: false };
  }
  const user = store.users.find(u => u.username === payload.username && u.active !== false);
  if (!user) return { authenticated: false, adminUnlocked: false };

  let adminUnlocked = user.role === 'admin';
  if (!adminUnlocked && cookies[ADMIN_COOKIE_NAME]) {
    const adm = verifyToken(cookies[ADMIN_COOKIE_NAME], store.sessionSecret);
    if (adm && adm.username === user.username && adm.adminUnlocked) {
      adminUnlocked = true;
    }
  }

  return {
    authenticated: true,
    username: user.username,
    displayName: user.displayName,
    role: user.role,
    adminUnlocked
  };
}

function issueSessionCookie(req, user) {
  const store = loadUsersStore();
  const token = signToken({
    username: user.username,
    role: user.role,
    exp: Date.now() + SESSION_TTL_MS
  }, store.sessionSecret);
  return buildCookieHeader(COOKIE_NAME, token, Math.floor(SESSION_TTL_MS / 1000), req);
}

function clearSessionCookies(req) {
  return [
    buildCookieHeader(COOKIE_NAME, '', 0, req),
    buildCookieHeader(ADMIN_COOKIE_NAME, '', 0, req)
  ];
}

function verifyAndIssueAdminCookie(req, sessionUser, pin) {
  const store = loadUsersStore();
  if (!verifySecret(pin, store.adminPinHash)) return null;
  const token = signToken({
    username: sessionUser.username,
    adminUnlocked: true,
    exp: Date.now() + ADMIN_UNLOCK_TTL_MS
  }, store.sessionSecret);
  return buildCookieHeader(ADMIN_COOKIE_NAME, token, Math.floor(ADMIN_UNLOCK_TTL_MS / 1000), req);
}

function clearAdminCookie(req) {
  return buildCookieHeader(ADMIN_COOKIE_NAME, '', 0, req);
}

function getPublicUsersList() {
  const store = loadUsersStore();
  return {
    isDefaultSetup: !!store.isDefaultSetup,
    users: store.users.map(u => ({
      username: u.username,
      displayName: u.displayName,
      role: u.role,
      active: u.active !== false
    }))
  };
}

function upsertTeamUser({ username, displayName, role, password, active }) {
  const store = loadUsersStore();
  const uname = String(username || '').trim().toLowerCase().replace(/[^a-z0-9._-]/g, '');
  if (!uname) throw new Error('Valid username is required (letters, numbers, ., _, -).');
  const idx = store.users.findIndex(u => u.username === uname);
  const cleanRole = role === 'admin' ? 'admin' : 'operator';

  if (idx >= 0) {
    store.users[idx].displayName = String(displayName || store.users[idx].displayName || uname).trim();
    store.users[idx].role = cleanRole;
    if (active !== undefined) store.users[idx].active = !!active;
    if (password && String(password).trim()) {
      store.users[idx].passHash = hashSecret(String(password).trim());
      store.isDefaultSetup = false;
    }
  } else {
    if (!password || !String(password).trim()) {
      throw new Error('Password/PIN is required for a new user.');
    }
    store.users.push({
      username: uname,
      displayName: String(displayName || uname).trim(),
      role: cleanRole,
      passHash: hashSecret(String(password).trim()),
      active: active !== false
    });
    store.isDefaultSetup = false;
  }
  saveUsersStore(store);
  return getPublicUsersList();
}

function deleteTeamUser(username, actorUsername) {
  const store = loadUsersStore();
  const uname = String(username || '').trim().toLowerCase();
  if (uname === actorUsername) throw new Error('You cannot delete your own active account.');
  const adminsLeft = store.users.filter(u => u.username !== uname && u.role === 'admin' && u.active !== false);
  if (!adminsLeft.length) throw new Error('At least one active Admin account must remain.');
  store.users = store.users.filter(u => u.username !== uname);
  saveUsersStore(store);
  return getPublicUsersList();
}

function updateAdminPin(newPin) {
  const clean = String(newPin || '').trim();
  if (clean.length < 4) throw new Error('Admin PIN must be at least 4 characters.');
  const store = loadUsersStore();
  store.adminPinHash = hashSecret(clean);
  store.isDefaultSetup = false;
  saveUsersStore(store);
  return true;
}

module.exports = {
  authenticateLogin,
  getSessionFromRequest,
  issueSessionCookie,
  clearSessionCookies,
  verifyAndIssueAdminCookie,
  clearAdminCookie,
  getPublicUsersList,
  upsertTeamUser,
  deleteTeamUser,
  updateAdminPin,
  loadUsersStore,
  saveUsersStore
};
