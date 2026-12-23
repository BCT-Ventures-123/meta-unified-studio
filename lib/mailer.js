'use strict';

const net = require('net');
const tls = require('tls');

function sanitizeHeader(val) {
  return String(val || '').replace(/[\r\n]+/g, ' ').trim();
}

function encodeSubject(subject) {
  const clean = sanitizeHeader(subject);
  if (!clean) return 'No Subject';
  if (/^[\x20-\x7E]*$/.test(clean)) return clean;
  return `=?UTF-8?B?${Buffer.from(clean, 'utf8').toString('base64')}?=`;
}

function dotStuff(text) {
  return String(text || '')
    .replace(/\r?\n/g, '\r\n')
    .replace(/^\./gm, '..');
}

function escapeHtml(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(email || '').trim());
}

/**
 * Low-level SMTP client supporting implicit TLS (port 465) and STARTTLS (port 587).
 * Zero external dependencies — built purely on Node.js net/tls modules.
 */
function sendSmtpMail({
  host = 'smtp.gmail.com',
  port = 465,
  user = '',
  pass = '',
  from = '',
  to = '',
  cc = '',
  replyTo = '',
  subject = '',
  text = '',
  html = '',
  timeoutMs = 20000
}) {
  return new Promise((resolve, reject) => {
    const cleanHost = String(host || 'smtp.gmail.com').trim();
    const numPort = parseInt(port, 10) || 465;
    const cleanUser = sanitizeHeader(user);
    const cleanPass = String(pass || '').replace(/\s+/g, '').trim();
    const fromAddr = sanitizeHeader(from || cleanUser);
    const toList = (Array.isArray(to) ? to : String(to || '').split(','))
      .map(s => sanitizeHeader(s))
      .filter(Boolean);
    const ccList = (Array.isArray(cc) ? cc : String(cc || '').split(','))
      .map(s => sanitizeHeader(s))
      .filter(s => s && !toList.some(t => t.toLowerCase() === s.toLowerCase()));

    if (!cleanUser || !cleanPass) {
      return reject(new Error('Gmail SMTP username or App Password is missing.'));
    }
    if (!toList.length) {
      return reject(new Error('Recipient email address is required.'));
    }

    let socket = null;
    let settled = false;
    let buffer = '';
    const waiters = [];

    const finishErr = (err) => {
      if (settled) return;
      settled = true;
      try { if (socket) socket.destroy(); } catch {}
      while (waiters.length) {
        const w = waiters.shift();
        w.reject(err);
      }
      reject(err);
    };

    const finishOk = (info) => {
      if (settled) return;
      settled = true;
      try { if (socket) socket.end(); } catch {}
      resolve(info);
    };

    const attachSocketHandlers = (sock) => {
      socket = sock;
      sock.setTimeout(timeoutMs);
      sock.on('timeout', () => finishErr(new Error(`SMTP connection timed out (${cleanHost}:${numPort})`)));
      sock.on('error', (err) => finishErr(new Error(`SMTP socket error: ${err.message || err}`)));
      sock.on('close', () => {
        if (!settled && waiters.length) {
          finishErr(new Error('SMTP connection closed unexpectedly by server.'));
        }
      });
      sock.on('data', (chunk) => {
        buffer += chunk.toString('utf8');
        while (true) {
          const nlIdx = buffer.indexOf('\n');
          if (nlIdx < 0) break;
          const rawLine = buffer.slice(0, nlIdx).replace(/\r$/, '');
          buffer = buffer.slice(nlIdx + 1);
          if (!waiters.length) continue;
          const cur = waiters[0];
          cur.lines.push(rawLine);
          const m = rawLine.match(/^(\d{3})([ -])(.*)$/);
          if (m && m[2] === ' ') {
            waiters.shift();
            cur.resolve({ code: parseInt(m[1], 10), message: cur.lines.join('\n') });
          }
        }
      });
    };

    const readResponse = () => new Promise((resWait, rejWait) => {
      waiters.push({ lines: [], resolve: resWait, reject: rejWait });
    });

    const cmd = async (line, expectedCodes) => {
      const p = readResponse();
      if (line !== null) socket.write(`${line}\r\n`);
      const resp = await p;
      const codes = Array.isArray(expectedCodes) ? expectedCodes : [expectedCodes];
      if (!codes.includes(resp.code)) {
        if (resp.code === 535) {
          throw new Error('Gmail rejected login (535). Make sure 2-Step Verification is ON and you pasted a valid 16-letter Gmail App Password.');
        }
        throw new Error(`SMTP error (${resp.code}): ${resp.message}`);
      }
      return resp;
    };

    const run = async () => {
      if (numPort === 465) {
        await new Promise((resConn, rejConn) => {
          const s = tls.connect({ host: cleanHost, port: numPort, servername: cleanHost, rejectUnauthorized: true }, () => resConn());
          s.once('error', rejConn);
          attachSocketHandlers(s);
        });
      } else {
        await new Promise((resConn, rejConn) => {
          const s = net.connect({ host: cleanHost, port: numPort }, () => resConn());
          s.once('error', rejConn);
          attachSocketHandlers(s);
        });
      }

      await cmd(null, 220);
      await cmd('EHLO meta-unified-studio', 250);

      if (numPort !== 465) {
        await cmd('STARTTLS', 220);
        buffer = '';
        await new Promise((resTls, rejTls) => {
          const oldSock = socket;
          oldSock.removeAllListeners('data');
          oldSock.removeAllListeners('timeout');
          oldSock.removeAllListeners('error');
          oldSock.removeAllListeners('close');
          const upgraded = tls.connect({ socket: oldSock, servername: cleanHost, rejectUnauthorized: true }, () => resTls());
          upgraded.once('error', rejTls);
          attachSocketHandlers(upgraded);
        });
        await cmd('EHLO meta-unified-studio', 250);
      }

      await cmd('AUTH LOGIN', 334);
      await cmd(Buffer.from(cleanUser, 'utf8').toString('base64'), 334);
      await cmd(Buffer.from(cleanPass, 'utf8').toString('base64'), 235);

      await cmd(`MAIL FROM:<${fromAddr}>`, 250);
      for (const rcpt of [...toList, ...ccList]) {
        await cmd(`RCPT TO:<${rcpt}>`, [250, 251]);
      }

      await cmd('DATA', 354);

      const boundary = `----=_MetaStudio_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
      const headers = [
        `From: "Meta Unified Studio" <${fromAddr}>`,
        `To: ${toList.join(', ')}`,
        ...(ccList.length ? [`Cc: ${ccList.join(', ')}`] : []),
        ...(replyTo ? [`Reply-To: ${sanitizeHeader(replyTo)}`] : []),
        `Subject: ${encodeSubject(subject)}`,
        `Date: ${new Date().toUTCString()}`,
        'MIME-Version: 1.0',
        `Content-Type: multipart/alternative; boundary="${boundary}"`
      ];

      const plainBody = text || String(html || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
      const htmlBody = html || `<pre>${escapeHtml(plainBody)}</pre>`;

      const mimePayload = [
        ...headers,
        '',
        `--${boundary}`,
        'Content-Type: text/plain; charset=UTF-8',
        'Content-Transfer-Encoding: base64',
        '',
        Buffer.from(plainBody, 'utf8').toString('base64').replace(/.{1,76}/g, '$&\r\n').trimEnd(),
        '',
        `--${boundary}`,
        'Content-Type: text/html; charset=UTF-8',
        'Content-Transfer-Encoding: base64',
        '',
        Buffer.from(htmlBody, 'utf8').toString('base64').replace(/.{1,76}/g, '$&\r\n').trimEnd(),
        '',
        `--${boundary}--`
      ].join('\r\n');

      const dataResp = await cmd(`${dotStuff(mimePayload)}\r\n.`, 250);
      try { await cmd('QUIT', [221, 250]); } catch {}
      finishOk({ ok: true, response: dataResp.message, to: toList, cc: ccList });
    };

    run().catch(finishErr);
  });
}

async function sendAccessRequestToAdminEmail(settings, requestObj, baseUrl, adminToken) {
  const adminEmail = sanitizeHeader(settings.primaryAdminEmail);
  if (!isValidEmail(adminEmail)) throw new Error('Primary Admin Email is not valid.');
  const cleanBase = String(baseUrl || '').replace(/\/+$/, '');
  const approveOpUrl = `${cleanBase}/api/auth/access/admin-action?id=${encodeURIComponent(requestObj.id)}&action=approve&role=operator&token=${encodeURIComponent(adminToken)}`;
  const approveAdminUrl = `${cleanBase}/api/auth/access/admin-action?id=${encodeURIComponent(requestObj.id)}&action=approve&role=admin&token=${encodeURIComponent(adminToken)}`;
  const rejectUrl = `${cleanBase}/api/auth/access/admin-action?id=${encodeURIComponent(requestObj.id)}&action=reject&token=${encodeURIComponent(adminToken)}`;

  const subject = `[Meta Studio] Access Request from ${requestObj.displayName || requestObj.email}`;
  const html = `
    <div style="font-family:Arial,sans-serif;max-width:560px;margin:0 auto;padding:24px;border:1px solid #e2e8f0;border-radius:16px;background:#ffffff;color:#0f172a;">
      <h2 style="margin:0 0 8px;color:#1877F2;">New Dashboard Access Request</h2>
      <p style="margin:0 0 16px;font-size:14px;color:#475569;">Someone requested access to <strong>Meta Unified Studio</strong>. Once you approve, they will receive an email to set their own password (locked to their email).</p>
      <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:12px;padding:14px;margin-bottom:18px;font-size:14px;">
        <div><strong>Name:</strong> ${escapeHtml(requestObj.displayName)}</div>
        <div style="margin-top:4px;"><strong>Email:</strong> ${escapeHtml(requestObj.email)}</div>
        ${requestObj.note ? `<div style="margin-top:4px;"><strong>Note:</strong> ${escapeHtml(requestObj.note)}</div>` : ''}
        <div style="margin-top:4px;font-size:12px;color:#64748b;">Requested at: ${escapeHtml(requestObj.createdAt)}</div>
      </div>
      <div style="margin-bottom:18px;">
        <a href="${approveOpUrl}" style="display:inline-block;background:#1877F2;color:#ffffff;text-decoration:none;font-weight:700;padding:11px 18px;border-radius:10px;margin-right:8px;margin-bottom:8px;">Approve as Operator</a>
        <a href="${approveAdminUrl}" style="display:inline-block;background:#0f766e;color:#ffffff;text-decoration:none;font-weight:700;padding:11px 18px;border-radius:10px;margin-right:8px;margin-bottom:8px;">Approve as Admin</a>
        <a href="${rejectUrl}" style="display:inline-block;background:#e11d48;color:#ffffff;text-decoration:none;font-weight:700;padding:11px 18px;border-radius:10px;margin-bottom:8px;">Reject</a>
      </div>
      <p style="font-size:12px;color:#64748b;margin:0;">You can also approve or manage requests inside <strong>Settings &rarr; Team &amp; API Limits</strong> on ${escapeHtml(cleanBase)}.</p>
    </div>`;
  const text = `New Access Request for Meta Unified Studio\nName: ${requestObj.displayName}\nEmail: ${requestObj.email}\nNote: ${requestObj.note || '-'}\n\nApprove as Operator: ${approveOpUrl}\nApprove as Admin: ${approveAdminUrl}\nReject: ${rejectUrl}\n`;

  return sendSmtpMail({
    host: settings.smtpHost,
    port: settings.smtpPort,
    user: settings.smtpUser || adminEmail,
    pass: settings.smtpPass,
    from: settings.smtpUser || adminEmail,
    to: adminEmail,
    replyTo: requestObj.email,
    subject,
    html,
    text
  });
}

async function sendInviteAcceptanceEmail(settings, requestObj, acceptUrl, { copyAdmin = true } = {}) {
  const adminEmail = sanitizeHeader(settings.primaryAdminEmail);
  const userEmail = sanitizeHeader(requestObj.email);
  if (!isValidEmail(userEmail)) throw new Error('User email is not valid.');
  const roleLabel = requestObj.role === 'admin' ? 'Admin' : 'Operator';

  const subject = `[Meta Studio] Accept Access & Create Your Password`;
  const html = `
    <div style="font-family:Arial,sans-serif;max-width:560px;margin:0 auto;padding:24px;border:1px solid #e2e8f0;border-radius:16px;background:#ffffff;color:#0f172a;">
      <h2 style="margin:0 0 8px;color:#1877F2;">You've Been Approved for Meta Unified Studio</h2>
      <p style="margin:0 0 16px;font-size:14px;color:#475569;">Hello <strong>${escapeHtml(requestObj.displayName || userEmail)}</strong>, your dashboard access (<strong>${escapeHtml(roleLabel)}</strong>) has been approved by <strong>${escapeHtml(adminEmail)}</strong>.</p>
      <div style="background:#eff6ff;border:1px solid #bfdbfe;border-radius:12px;padding:14px;margin-bottom:18px;font-size:13px;color:#1e3a8a;">
        Click below to accept access and <strong>create your own password</strong>. Your password will only work when signing in with <strong>${escapeHtml(userEmail)}</strong>.
      </div>
      <div style="margin-bottom:18px;">
        <a href="${acceptUrl}" style="display:inline-block;background:#1877F2;color:#ffffff;text-decoration:none;font-weight:700;padding:12px 22px;border-radius:10px;">Accept Access &amp; Create Password</a>
      </div>
      <p style="font-size:12px;color:#64748b;margin:0;word-break:break-all;">If the button doesn't work, open this link:<br/>${escapeHtml(acceptUrl)}</p>
    </div>`;
  const text = `You've been approved for Meta Unified Studio (${roleLabel}).\n\nAccept access & create your own password (locked to ${userEmail}):\n${acceptUrl}\n`;

  const cc = copyAdmin && isValidEmail(adminEmail) && adminEmail.toLowerCase() !== userEmail.toLowerCase() ? adminEmail : '';
  return sendSmtpMail({
    host: settings.smtpHost,
    port: settings.smtpPort,
    user: settings.smtpUser || adminEmail,
    pass: settings.smtpPass,
    from: settings.smtpUser || adminEmail,
    to: userEmail,
    cc,
    replyTo: adminEmail,
    subject,
    html,
    text
  });
}

async function sendTestAdminEmail(settings, baseUrl) {
  const adminEmail = sanitizeHeader(settings.primaryAdminEmail);
  if (!isValidEmail(adminEmail)) throw new Error('Primary Admin Email is invalid.');
  return sendSmtpMail({
    host: settings.smtpHost,
    port: settings.smtpPort,
    user: settings.smtpUser || adminEmail,
    pass: settings.smtpPass,
    from: settings.smtpUser || adminEmail,
    to: adminEmail,
    subject: '[Meta Studio] Gmail SMTP Connected Successfully',
    html: `<div style="font-family:Arial,sans-serif;padding:20px;">
      <h2 style="color:#1877F2;margin:0 0 8px;">Gmail SMTP Test Passed!</h2>
      <p>Your Meta Unified Studio at <strong>${escapeHtml(baseUrl || 'http://localhost:3000')}</strong> can now send user access approvals and invite links via <strong>${escapeHtml(settings.smtpUser || adminEmail)}</strong>.</p>
    </div>`,
    text: `Gmail SMTP Test Passed! Meta Unified Studio (${baseUrl || 'http://localhost:3000'}) is ready to send access approvals to ${adminEmail}.`
  });
}

module.exports = {
  isValidEmail,
  sendSmtpMail,
  sendAccessRequestToAdminEmail,
  sendInviteAcceptanceEmail,
  sendTestAdminEmail
};
