'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { DATA_DIR, atomicWriteJson } = require('./store');
const { parseJsonEnv } = require('./env');
const { isValidEmail } = require('./mailer');

const DEFAULT_PRIMARY_ADMIN_EMAIL = 'krishnamahto265@gmail.com';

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

function defaultEmailSettings() {
  const fallbackPrimary = String(process.env.PRIMARY_ADMIN_EMAIL || DEFAULT_PRIMARY_ADMIN_EMAIL).trim().toLowerCase();
  return {
    primaryAdminEmail: fallbackPrimary,
    smtpHost: String(process.env.SMTP_HOST || 'smtp.gmail.com').trim(),
    smtpPort: parseInt(process.env.SMTP_PORT || '465', 10) || 465,
    smtpUser: String(process.env.SMTP_USER || fallbackPrimary).trim().toLowerCase(),
    smtpPass: String(process.env.SMTP_PASS || '').trim(),
    appBaseUrl: String(process.env.APP_BASE_URL || '').trim()
  };
}

function defaultUsersStore() {
  const bootstrapUsers = parseJsonEnv('USERS_BOOTSTRAP_JSON', null);
  if (bootstrapUsers && Array.isArray(bootstrapUsers.users) && bootstrapUsers.users.length && bootstrapUsers.adminPinHash) {
    return {
      sessionSecret: bootstrapUsers.sessionSecret || process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex'),
      adminPinHash: bootstrapUsers.adminPinHash,
      isDefaultSetup: !!bootstrapUsers.isDefaultSetup,
      users: bootstrapUsers.users,
      emailSettings: bootstrapUsers.emailSettings || defaultEmailSettings(),
      accessRequests: Array.isArray(bootstrapUsers.accessRequests) ? bootstrapUsers.accessRequests : []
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
    emailSettings: defaultEmailSettings(),
    accessRequests: [],
    users: [
      { username: defaultUser, displayName: defaultDisplay, email: defaultEmailSettings().primaryAdminEmail, role: 'admin', passHash: hashSecret(defaultPass), active: true, loginByEmailOnly: false }
    ]
  };
}

let cachedUsers = null;

function ensureStoreShape(store) {
  let dirty = false;
  if (!store.emailSettings || typeof store.emailSettings !== 'object') {
    store.emailSettings = defaultEmailSettings();
    dirty = true;
  } else {
    const def = defaultEmailSettings();
    for (const k of ['primaryAdminEmail', 'smtpHost', 'smtpPort', 'smtpUser', 'smtpPass', 'appBaseUrl']) {
      if (store.emailSettings[k] === undefined || (store.emailSettings[k] === '' && def[k] !== '')) {
        store.emailSettings[k] = def[k];
        dirty = true;
      }
    }
  }
  if (!Array.isArray(store.accessRequests)) {
    store.accessRequests = [];
    dirty = true;
  }
  return dirty;
}

function loadUsersStore() {
  if (cachedUsers) return cachedUsers;
  if (fs.existsSync(USERS_PATH)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(USERS_PATH, 'utf8'));
      if (parsed && Array.isArray(parsed.users) && parsed.sessionSecret) {
        const changed = ensureStoreShape(parsed);
        cachedUsers = parsed;
        if (changed) atomicWriteJson(USERS_PATH, cachedUsers);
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

function authenticateLogin(identifier, password) {
  const store = loadUsersStore();
  const ident = String(identifier || '').trim().toLowerCase();
  if (!ident || !password) return null;
  let user = null;
  if (ident.includes('@')) {
    user = store.users.find(u => u.active !== false && u.email && String(u.email).trim().toLowerCase() === ident);
  } else {
    // Email-onboarded users (loginByEmailOnly: true) MUST log in using their exact email, never bare username.
    user = store.users.find(u => u.active !== false && u.username === ident && !u.loginByEmailOnly);
  }
  if (!user || !user.passHash) return null;
  if (!verifySecret(password, user.passHash)) return null;
  return {
    username: user.username,
    displayName: user.displayName,
    email: user.email || '',
    role: user.role,
    loginByEmailOnly: !!user.loginByEmailOnly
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
    email: user.email || '',
    role: user.role,
    loginByEmailOnly: !!user.loginByEmailOnly,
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
      email: u.email || '',
      role: u.role,
      active: u.active !== false,
      loginByEmailOnly: !!u.loginByEmailOnly
    }))
  };
}

function upsertTeamUser({ username, displayName, email, role, password, active, loginByEmailOnly }) {
  const store = loadUsersStore();
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (cleanEmail && !isValidEmail(cleanEmail)) {
    throw new Error('Please enter a valid email address.');
  }
  const uname = String(username || (cleanEmail ? cleanEmail.split('@')[0] : '')).trim().toLowerCase().replace(/[^a-z0-9._-]/g, '');
  if (!uname) throw new Error('Valid username or email is required.');
  if (cleanEmail) {
    const conflict = store.users.find(u => u.email && String(u.email).toLowerCase() === cleanEmail && u.username !== uname);
    if (conflict) throw new Error(`Email "${cleanEmail}" is already assigned to another user.`);
  }
  const idx = store.users.findIndex(u => u.username === uname);
  const cleanRole = role === 'admin' ? 'admin' : 'operator';

  if (idx >= 0) {
    store.users[idx].displayName = String(displayName || store.users[idx].displayName || uname).trim();
    store.users[idx].role = cleanRole;
    if (email !== undefined) store.users[idx].email = cleanEmail;
    if (loginByEmailOnly !== undefined) store.users[idx].loginByEmailOnly = !!loginByEmailOnly;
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
      email: cleanEmail,
      role: cleanRole,
      passHash: hashSecret(String(password).trim()),
      active: active !== false,
      loginByEmailOnly: loginByEmailOnly !== undefined ? !!loginByEmailOnly : !!cleanEmail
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

function sha256Hex(val) {
  return crypto.createHash('sha256').update(String(val || ''), 'utf8').digest('hex');
}

function timingSafeHexMatch(a, b) {
  if (!a || !b) return false;
  const bufA = Buffer.from(String(a), 'utf8');
  const bufB = Buffer.from(String(b), 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function getEffectiveEmailSettings() {
  const store = loadUsersStore();
  const def = defaultEmailSettings();
  const cur = store.emailSettings || {};
  return {
    primaryAdminEmail: String(cur.primaryAdminEmail || def.primaryAdminEmail || DEFAULT_PRIMARY_ADMIN_EMAIL).trim().toLowerCase(),
    smtpHost: String(cur.smtpHost || def.smtpHost || 'smtp.gmail.com').trim(),
    smtpPort: parseInt(cur.smtpPort || def.smtpPort || 465, 10) || 465,
    smtpUser: String(cur.smtpUser || cur.primaryAdminEmail || def.smtpUser || DEFAULT_PRIMARY_ADMIN_EMAIL).trim().toLowerCase(),
    smtpPass: String(cur.smtpPass || def.smtpPass || '').trim(),
    appBaseUrl: String(cur.appBaseUrl || def.appBaseUrl || '').trim()
  };
}

function getEmailSettingsPublic() {
  const s = getEffectiveEmailSettings();
  const cleanPass = String(s.smtpPass || '').replace(/\s+/g, '');
  return {
    primaryAdminEmail: s.primaryAdminEmail,
    smtpHost: s.smtpHost,
    smtpPort: s.smtpPort,
    smtpUser: s.smtpUser,
    appBaseUrl: s.appBaseUrl,
    hasSmtpPass: cleanPass.length > 0,
    smtpPassMasked: cleanPass.length >= 4
      ? `${cleanPass.slice(0, 2)}••••••••${cleanPass.slice(-2)}`
      : (cleanPass ? '••••' : '')
  };
}

function updateEmailSettings({ primaryAdminEmail, smtpHost, smtpPort, smtpUser, smtpPass, appBaseUrl, clearPass }) {
  const store = loadUsersStore();
  const cur = getEffectiveEmailSettings();
  const nextPrimary = primaryAdminEmail !== undefined
    ? String(primaryAdminEmail).trim().toLowerCase()
    : cur.primaryAdminEmail;
  if (!isValidEmail(nextPrimary)) {
    throw new Error('Please enter a valid Primary Admin Email address.');
  }
  const nextSmtpUser = smtpUser !== undefined
    ? (String(smtpUser).trim().toLowerCase() || nextPrimary)
    : cur.smtpUser;
  if (!isValidEmail(nextSmtpUser)) {
    throw new Error('Please enter a valid Gmail / SMTP Sender Email address.');
  }
  let nextPass = cur.smtpPass;
  if (clearPass) {
    nextPass = '';
  } else if (smtpPass !== undefined && String(smtpPass).trim()) {
    nextPass = String(smtpPass).replace(/\s+/g, '').trim();
  }
  store.emailSettings = {
    primaryAdminEmail: nextPrimary,
    smtpHost: String(smtpHost || cur.smtpHost || 'smtp.gmail.com').trim(),
    smtpPort: parseInt(smtpPort || cur.smtpPort || 465, 10) || 465,
    smtpUser: nextSmtpUser,
    smtpPass: nextPass,
    appBaseUrl: appBaseUrl !== undefined ? String(appBaseUrl || '').trim().replace(/\/+$/, '') : cur.appBaseUrl
  };
  saveUsersStore(store);
  return getEmailSettingsPublic();
}

function toPublicAccessRequest(r) {
  return {
    id: r.id,
    email: r.email,
    displayName: r.displayName,
    note: r.note || '',
    role: r.role || 'operator',
    requestedBy: r.requestedBy || 'self',
    status: r.status,
    createdAt: r.createdAt,
    approvedAt: r.approvedAt || '',
    approvedBy: r.approvedBy || '',
    rejectedAt: r.rejectedAt || '',
    completedAt: r.completedAt || '',
    inviteExpiresAt: r.inviteExpiresAt || 0,
    emailSent: !!r.emailSent,
    lastEmailError: r.lastEmailError || '',
    lastEmailAt: r.lastEmailAt || ''
  };
}

function getAccessRequestsPublic() {
  const store = loadUsersStore();
  return (store.accessRequests || []).slice().sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || ''))).map(toPublicAccessRequest);
}

function createAccessRequest({ displayName, email, note }) {
  const store = loadUsersStore();
  const cleanEmail = String(email || '').trim().toLowerCase();
  const cleanName = String(displayName || '').trim();
  if (!cleanName) throw new Error('Full Name is required.');
  if (!isValidEmail(cleanEmail)) throw new Error('Please enter a valid email address.');

  const existingUser = store.users.find(u => u.email && String(u.email).toLowerCase() === cleanEmail && u.active !== false);
  if (existingUser) {
    throw new Error(`"${cleanEmail}" already has active dashboard access. Please sign in with your email and password.`);
  }

  const adminToken = crypto.randomBytes(24).toString('hex');
  const nowIso = new Date().toISOString();
  const idx = store.accessRequests.findIndex(r => String(r.email).toLowerCase() === cleanEmail && r.status !== 'completed');
  const reqObj = {
    id: idx >= 0 ? store.accessRequests[idx].id : `req_${crypto.randomBytes(6).toString('hex')}`,
    email: cleanEmail,
    displayName: cleanName,
    note: String(note || '').trim().slice(0, 300),
    requestedBy: 'self',
    role: 'operator',
    status: 'pending_admin',
    adminTokenHash: sha256Hex(adminToken),
    inviteTokenHash: '',
    inviteExpiresAt: 0,
    createdAt: nowIso,
    approvedAt: '',
    approvedBy: '',
    rejectedAt: '',
    completedAt: '',
    emailSent: false,
    lastEmailError: '',
    lastEmailAt: ''
  };
  if (idx >= 0) store.accessRequests[idx] = reqObj;
  else store.accessRequests.unshift(reqObj);
  saveUsersStore(store);
  return { request: toPublicAccessRequest(reqObj), adminToken };
}

function createAdminEmailInvite({ displayName, email, role, actor }) {
  const store = loadUsersStore();
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!isValidEmail(cleanEmail)) throw new Error('Please enter a valid email address.');
  const cleanName = String(displayName || cleanEmail.split('@')[0]).trim();
  const existingUser = store.users.find(u => u.email && String(u.email).toLowerCase() === cleanEmail && u.active !== false);
  if (existingUser) {
    throw new Error(`"${cleanEmail}" already has active dashboard access.`);
  }

  const inviteToken = crypto.randomBytes(24).toString('hex');
  const nowIso = new Date().toISOString();
  const idx = store.accessRequests.findIndex(r => String(r.email).toLowerCase() === cleanEmail && r.status !== 'completed');
  const reqObj = {
    id: idx >= 0 ? store.accessRequests[idx].id : `req_${crypto.randomBytes(6).toString('hex')}`,
    email: cleanEmail,
    displayName: cleanName,
    note: 'Invited by Admin',
    requestedBy: 'admin',
    role: role === 'admin' ? 'admin' : 'operator',
    status: 'approved_pending_password',
    adminTokenHash: '',
    inviteTokenHash: sha256Hex(inviteToken),
    inviteExpiresAt: Date.now() + 72 * 60 * 60 * 1000,
    createdAt: nowIso,
    approvedAt: nowIso,
    approvedBy: String(actor || 'Admin'),
    rejectedAt: '',
    completedAt: '',
    emailSent: false,
    lastEmailError: '',
    lastEmailAt: ''
  };
  if (idx >= 0) store.accessRequests[idx] = reqObj;
  else store.accessRequests.unshift(reqObj);
  saveUsersStore(store);
  return { request: toPublicAccessRequest(reqObj), inviteToken };
}

function decideAccessRequest({ id, action, role, actor, token }) {
  const store = loadUsersStore();
  const idx = store.accessRequests.findIndex(r => r.id === id);
  if (idx < 0) throw new Error('Access request not found.');
  const reqObj = store.accessRequests[idx];

  if (token) {
    if (!reqObj.adminTokenHash || !timingSafeHexMatch(sha256Hex(token), reqObj.adminTokenHash)) {
      throw new Error('This approval link has expired or was already used.');
    }
  } else if (!actor) {
    throw new Error('Admin authorization is required.');
  }

  if (reqObj.status === 'completed') {
    throw new Error(`"${reqObj.email}" already accepted access and set their password.`);
  }

  const nowIso = new Date().toISOString();
  if (action === 'reject') {
    reqObj.status = 'rejected';
    reqObj.adminTokenHash = '';
    reqObj.inviteTokenHash = '';
    reqObj.rejectedAt = nowIso;
    saveUsersStore(store);
    return { request: toPublicAccessRequest(reqObj), inviteToken: '' };
  }

  if (action === 'approve') {
    const existingUser = store.users.find(u => u.email && String(u.email).toLowerCase() === reqObj.email.toLowerCase() && u.active !== false);
    if (existingUser) {
      throw new Error(`"${reqObj.email}" already has an active user account.`);
    }
    const inviteToken = crypto.randomBytes(24).toString('hex');
    if (role === 'admin' || role === 'operator') {
      reqObj.role = role;
    }
    reqObj.status = 'approved_pending_password';
    reqObj.adminTokenHash = '';
    reqObj.inviteTokenHash = sha256Hex(inviteToken);
    reqObj.inviteExpiresAt = Date.now() + 72 * 60 * 60 * 1000;
    reqObj.approvedAt = nowIso;
    reqObj.approvedBy = String(actor || getEffectiveEmailSettings().primaryAdminEmail || 'Admin');
    saveUsersStore(store);
    return { request: toPublicAccessRequest(reqObj), inviteToken };
  }

  throw new Error('Invalid decision action.');
}

function regenerateInviteToken(id) {
  const store = loadUsersStore();
  const reqObj = store.accessRequests.find(r => r.id === id);
  if (!reqObj) throw new Error('Access request not found.');
  if (reqObj.status === 'completed') throw new Error('User has already completed password setup.');
  if (reqObj.status === 'rejected') throw new Error('This request was rejected. Approve it first.');
  const inviteToken = crypto.randomBytes(24).toString('hex');
  reqObj.status = 'approved_pending_password';
  reqObj.adminTokenHash = '';
  reqObj.inviteTokenHash = sha256Hex(inviteToken);
  reqObj.inviteExpiresAt = Date.now() + 72 * 60 * 60 * 1000;
  saveUsersStore(store);
  return { request: toPublicAccessRequest(reqObj), inviteToken };
}

function markAccessRequestEmailResult(id, { ok, error }) {
  const store = loadUsersStore();
  const reqObj = store.accessRequests.find(r => r.id === id);
  if (!reqObj) return;
  reqObj.emailSent = !!ok;
  reqObj.lastEmailError = ok ? '' : String(error || 'Email delivery failed');
  reqObj.lastEmailAt = new Date().toISOString();
  saveUsersStore(store);
}

function getInvitePreview(id, token) {
  const store = loadUsersStore();
  const reqObj = store.accessRequests.find(r => r.id === String(id || '').trim());
  if (!reqObj) throw new Error('Invite link not found.');
  if (reqObj.status === 'completed') throw new Error('You already accepted this invite and set your password. Please sign in with your email.');
  if (reqObj.status !== 'approved_pending_password') throw new Error('This invite is not active.');
  if (!reqObj.inviteTokenHash || !timingSafeHexMatch(sha256Hex(token), reqObj.inviteTokenHash)) {
    throw new Error('Invalid or already-used accept link.');
  }
  if (reqObj.inviteExpiresAt && Date.now() > reqObj.inviteExpiresAt) {
    throw new Error('This accept link has expired. Ask the Admin to resend your invite.');
  }
  return {
    id: reqObj.id,
    email: reqObj.email,
    displayName: reqObj.displayName,
    role: reqObj.role || 'operator',
    expiresAt: reqObj.inviteExpiresAt
  };
}

function completeInviteWithPassword({ id, token, password }) {
  const cleanPass = String(password || '');
  if (cleanPass.length < 6) {
    throw new Error('Password must be at least 6 characters.');
  }
  const store = loadUsersStore();
  const reqObj = store.accessRequests.find(r => r.id === String(id || '').trim());
  if (!reqObj) throw new Error('Invite not found.');
  if (reqObj.status === 'completed') throw new Error('Account is already activated. Please sign in with your email.');
  if (reqObj.status !== 'approved_pending_password') throw new Error('Invite is not approved or active.');
  if (!reqObj.inviteTokenHash || !timingSafeHexMatch(sha256Hex(token), reqObj.inviteTokenHash)) {
    throw new Error('Invalid or already-used accept link.');
  }
  if (reqObj.inviteExpiresAt && Date.now() > reqObj.inviteExpiresAt) {
    throw new Error('This accept link has expired. Ask the Admin to resend your invite.');
  }

  const cleanEmail = String(reqObj.email).trim().toLowerCase();
  const conflict = store.users.find(u => u.email && String(u.email).toLowerCase() === cleanEmail && u.active !== false);
  if (conflict) {
    throw new Error(`"${cleanEmail}" already has an active account.`);
  }

  const baseHandle = cleanEmail.split('@')[0].toLowerCase().replace(/[^a-z0-9._-]/g, '') || 'member';
  let candidate = baseHandle;
  let n = 1;
  while (store.users.some(u => u.username === candidate)) {
    n += 1;
    candidate = `${baseHandle}_${n}`;
  }

  const nowIso = new Date().toISOString();
  const newUser = {
    username: candidate,
    displayName: String(reqObj.displayName || candidate).trim(),
    email: cleanEmail,
    role: reqObj.role === 'admin' ? 'admin' : 'operator',
    passHash: hashSecret(cleanPass),
    active: true,
    loginByEmailOnly: true,
    createdAt: nowIso
  };
  store.users.push(newUser);
  store.isDefaultSetup = false;

  reqObj.status = 'completed';
  reqObj.inviteTokenHash = '';
  reqObj.adminTokenHash = '';
  reqObj.completedAt = nowIso;
  saveUsersStore(store);

  return {
    username: newUser.username,
    displayName: newUser.displayName,
    email: newUser.email,
    role: newUser.role,
    loginByEmailOnly: true
  };
}

function deleteAccessRequest(id) {
  const store = loadUsersStore();
  store.accessRequests = (store.accessRequests || []).filter(r => r.id !== id);
  saveUsersStore(store);
  return getAccessRequestsPublic();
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
  getEffectiveEmailSettings,
  getEmailSettingsPublic,
  updateEmailSettings,
  getAccessRequestsPublic,
  createAccessRequest,
  createAdminEmailInvite,
  decideAccessRequest,
  regenerateInviteToken,
  markAccessRequestEmailResult,
  getInvitePreview,
  completeInviteWithPassword,
  deleteAccessRequest,
  loadUsersStore,
  saveUsersStore
};
