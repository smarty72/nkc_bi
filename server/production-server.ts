import { createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, isAbsolute, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  handleBiAskRequest,
  handleBiProfileRequest,
  handleBiRunSavedRequest,
} from '../vite-bi-agent-relay.js';
import { handleArangoStatusRequest } from '../vite-arango-relay.js';

type Env = Record<string, string>;

interface AuthUser {
  email: string;
  passwordHash: string;
}

interface SessionPayload {
  email: string;
  iat: number;
  exp: number;
}

const cookieName = 'nkc_bi_session';
const sessionMaxAgeSeconds = 60 * 60 * 10;
const loginWindowMs = 10 * 60 * 1000;
const loginMaxAttempts = 10;

const mimeTypes: Record<string, string> = {
  '.css': 'text/css; charset=utf-8',
  '.gif': 'image/gif',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

const loginAttempts = new Map<string, { count: number; resetAt: number }>();

function base64Url(input: Buffer | string): string {
  return Buffer.from(input).toString('base64url');
}

function fromBase64Url(input: string): Buffer {
  return Buffer.from(input, 'base64url');
}

function clean(value: string | undefined): string {
  return (value || '').trim();
}

function parseEnvText(text: string): Env {
  const env: Env = {};

  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    const match = trimmed.match(/^([A-Za-z_][A-Za-z0-9_.-]*)\s*=\s*(.*)$/);
    if (!match) continue;

    let value = match[2].trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }

    env[match[1]] = value;
  }

  return env;
}

async function loadEnv(root: string): Promise<Env> {
  const env: Env = {};
  const mode = clean(process.env.NODE_ENV) || 'production';

  for (const file of ['.env', '.env.local', `.env.${mode}`, `.env.${mode}.local`]) {
    try {
      Object.assign(env, parseEnvText(await readFile(resolve(root, file), 'utf8')));
    } catch (err) {
      const code = (err as { code?: string }).code;
      if (code !== 'ENOENT') throw err;
    }
  }

  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value === 'string') env[key] = value;
  }

  return env;
}

function parseAuthUsers(env: Env): AuthUser[] {
  const raw = clean(env.BI_AUTH_USERS);
  if (!raw) return [];

  return raw
    .split(/[,;\n]/)
    .map(entry => entry.trim())
    .filter(Boolean)
    .map(entry => {
      const separator = entry.indexOf('=');
      if (separator === -1) return null;

      const email = entry.slice(0, separator).trim().toLowerCase();
      const passwordHash = entry.slice(separator + 1).trim();
      return email && passwordHash ? { email, passwordHash } : null;
    })
    .filter((user): user is AuthUser => Boolean(user));
}

function verifyPassword(password: string, storedHash: string): boolean {
  const [algorithm, salt, expectedHex] = storedHash.split('$');
  if (algorithm !== 'scrypt' || !salt || !expectedHex) return false;

  const expected = Buffer.from(expectedHex, 'hex');
  if (!expected.length) return false;

  const actual = scryptSync(password, salt, expected.length);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function sign(value: string, secret: string): string {
  return createHmac('sha256', secret).update(value).digest('base64url');
}

function createSessionCookie(email: string, secret: string): string {
  const now = Math.floor(Date.now() / 1000);
  const payload: SessionPayload = {
    email,
    iat: now,
    exp: now + sessionMaxAgeSeconds,
  };
  const encoded = base64Url(JSON.stringify(payload));
  return `${encoded}.${sign(encoded, secret)}`;
}

function parseCookies(header: string | undefined): Record<string, string> {
  const cookies: Record<string, string> = {};
  if (!header) return cookies;

  for (const part of header.split(';')) {
    const separator = part.indexOf('=');
    if (separator === -1) continue;
    const name = part.slice(0, separator).trim();
    const value = part.slice(separator + 1).trim();
    if (name) cookies[name] = value;
  }

  return cookies;
}

function readSession(req: IncomingMessage, secret: string): SessionPayload | null {
  const token = parseCookies(req.headers.cookie)[cookieName];
  if (!token) return null;

  const [encoded, signature] = token.split('.');
  if (!encoded || !signature || sign(encoded, secret) !== signature) return null;

  try {
    const payload = JSON.parse(fromBase64Url(encoded).toString('utf8')) as SessionPayload;
    if (!payload.email || !payload.exp || payload.exp < Math.floor(Date.now() / 1000)) return null;
    return payload;
  } catch {
    return null;
  }
}

function cookieHeader(value: string, maxAgeSeconds: number, secure: boolean): string {
  const parts = [
    `${cookieName}=${value}`,
    'HttpOnly',
    'Path=/',
    'SameSite=Lax',
    `Max-Age=${maxAgeSeconds}`,
  ];
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

function applySecurityHeaders(res: ServerResponse): void {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; connect-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; font-src 'self' data:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
  );
}

function sendHtml(res: ServerResponse, status: number, html: string): void {
  res.statusCode = status;
  res.setHeader('content-type', 'text/html; charset=utf-8');
  res.end(html);
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.statusCode = status;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(body));
}

function redirect(res: ServerResponse, location: string, headers: Record<string, string> = {}): void {
  res.statusCode = 302;
  res.setHeader('location', location);
  for (const [key, value] of Object.entries(headers)) {
    res.setHeader(key, value);
  }
  res.end();
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function loginPage(error = '', email = ''): string {
  return `<!doctype html>
<html lang="nl">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>NKC BI Login</title>
    <style>
      :root {
        color-scheme: light;
        --green: #00302e;
        --mint: #19b99a;
        --line: rgba(0, 48, 46, .14);
        --paper: #fbfdf8;
      }
      * { box-sizing: border-box; }
      body {
        margin: 0;
        min-height: 100vh;
        background:
          linear-gradient(rgba(0, 48, 46, .035) 1px, transparent 1px),
          linear-gradient(90deg, rgba(0, 48, 46, .035) 1px, transparent 1px),
          #f4f7f1;
        background-size: 72px 72px;
        color: var(--green);
        display: grid;
        font-family: Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
        line-height: 1.4;
        place-items: center;
        padding: 24px;
      }
      main {
        background: rgba(255, 255, 255, .96);
        border: 1px solid var(--line);
        border-radius: 18px;
        box-shadow: 0 30px 90px rgba(0, 48, 46, .13);
        display: grid;
        gap: 26px;
        max-width: 440px;
        padding: 34px;
        width: min(100%, 440px);
      }
      .brand { align-items: center; display: flex; gap: 12px; font-weight: 900; }
      .mark { color: var(--mint); font-size: 36px; font-weight: 950; letter-spacing: 0; line-height: 1; }
      h1 { font-size: 30px; line-height: 1.05; margin: 0; }
      p { color: rgba(0, 48, 46, .68); margin: 6px 0 0; }
      form { display: grid; gap: 12px; }
      label { display: grid; gap: 6px; font-size: 13px; font-weight: 850; }
      input {
        border: 1px solid var(--line);
        border-radius: 12px;
        color: var(--green);
        font: inherit;
        font-size: 16px;
        min-height: 48px;
        padding: 0 14px;
      }
      input:focus { border-color: var(--mint); outline: 3px solid rgba(25, 185, 154, .16); }
      button {
        background: var(--green);
        border: 0;
        border-radius: 12px;
        color: white;
        cursor: pointer;
        font: inherit;
        font-weight: 900;
        min-height: 50px;
        padding: 0 18px;
      }
      .error {
        background: #ffe6d6;
        border: 1px solid #f4bf9e;
        border-radius: 12px;
        color: #7c2d12;
        font-size: 14px;
        padding: 10px 12px;
      }
      small { color: rgba(0, 48, 46, .56); }
    </style>
  </head>
  <body>
    <main>
      <div>
        <div class="brand"><span class="mark">NKC</span><span>BI Intelligence</span></div>
        <h1>Directie login</h1>
        <p>Log in om de live ArangoDB BI-tool te openen.</p>
      </div>
      ${error ? `<div class="error">${escapeHtml(error)}</div>` : ''}
      <form method="post" action="/login">
        <label>
          E-mailadres
          <input name="email" type="email" autocomplete="username" value="${escapeHtml(email)}" required autofocus>
        </label>
        <label>
          Wachtwoord
          <input name="password" type="password" autocomplete="current-password" required>
        </label>
        <button type="submit">Inloggen</button>
      </form>
      <small>Alle database- en AI-credentials blijven server-side.</small>
    </main>
  </body>
</html>`;
}

async function readRequestText(req: IncomingMessage, maxBytes = 32_000): Promise<string> {
  const chunks: Buffer[] = [];
  let total = 0;

  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buffer.length;
    if (total > maxBytes) throw new Error('Request body is te groot.');
    chunks.push(buffer);
  }

  return Buffer.concat(chunks).toString('utf8');
}

function parseLoginBody(text: string, contentType: string | undefined): { email: string; password: string } {
  if (contentType?.includes('application/json')) {
    const body = JSON.parse(text) as { email?: unknown; password?: unknown };
    return {
      email: typeof body.email === 'string' ? body.email.trim().toLowerCase() : '',
      password: typeof body.password === 'string' ? body.password : '',
    };
  }

  const params = new URLSearchParams(text);
  return {
    email: clean(params.get('email') || '').toLowerCase(),
    password: params.get('password') || '',
  };
}

function loginKey(req: IncomingMessage, email: string): string {
  const forwarded = req.headers['x-forwarded-for'];
  const ip = Array.isArray(forwarded)
    ? forwarded[0]
    : (forwarded || req.socket.remoteAddress || 'unknown').split(',')[0].trim();
  return `${ip}:${email || 'unknown'}`;
}

function isLoginLimited(key: string): boolean {
  const now = Date.now();
  const attempt = loginAttempts.get(key);
  if (!attempt || attempt.resetAt < now) return false;
  return attempt.count >= loginMaxAttempts;
}

function recordFailedLogin(key: string): void {
  const now = Date.now();
  const attempt = loginAttempts.get(key);
  if (!attempt || attempt.resetAt < now) {
    loginAttempts.set(key, { count: 1, resetAt: now + loginWindowMs });
    return;
  }
  attempt.count += 1;
}

function safeStaticPath(distDir: string, pathname: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }

  const requested = decoded === '/' ? 'index.html' : decoded.replace(/^\/+/, '');
  const filePath = resolve(distDir, requested);
  const rel = relative(distDir, filePath);
  if (rel.startsWith('..') || isAbsolute(rel)) return null;
  return filePath;
}

async function serveStatic(req: IncomingMessage, res: ServerResponse, distDir: string, pathname: string): Promise<void> {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    sendJson(res, 405, { ok: false, message: 'GET only' });
    return;
  }

  const filePath = safeStaticPath(distDir, pathname);
  if (!filePath) {
    sendJson(res, 403, { ok: false, message: 'Ongeldig pad.' });
    return;
  }

  async function sendFile(path: string): Promise<void> {
    const file = await readFile(path);
    res.statusCode = 200;
    res.setHeader('content-type', mimeTypes[extname(path).toLowerCase()] || 'application/octet-stream');
    if (path.includes(`${distDir}\\assets\\`) || path.includes(`${distDir}/assets/`)) {
      res.setHeader('cache-control', 'public, max-age=31536000, immutable');
    } else {
      res.setHeader('cache-control', 'no-store');
    }
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    res.end(file);
  }

  try {
    const info = await stat(filePath);
    if (info.isDirectory()) {
      await sendFile(resolve(filePath, 'index.html'));
      return;
    }
    await sendFile(filePath);
  } catch {
    if (extname(pathname)) {
      sendJson(res, 404, { ok: false, message: 'Niet gevonden.' });
      return;
    }
    await sendFile(resolve(distDir, 'index.html'));
  }
}

async function main(): Promise<void> {
  const root = resolve(fileURLToPath(new URL('..', import.meta.url)), '..');
  const distDir = resolve(root, 'dist');
  const env = await loadEnv(root);
  const authUsers = parseAuthUsers(env);
  const port = Number(env.PORT || env.BI_PORT || 3000);
  const secureCookies = clean(env.AUTH_SECURE_COOKIES).toLowerCase() === 'true' ||
    (clean(env.NODE_ENV).toLowerCase() === 'production' && clean(env.AUTH_SECURE_COOKIES).toLowerCase() !== 'false');

  let sessionSecret = clean(env.SESSION_SECRET || env.BI_SESSION_SECRET);
  if (!sessionSecret && clean(env.NODE_ENV).toLowerCase() === 'production') {
    console.error('SESSION_SECRET ontbreekt. Zet een sterke random waarde in de productieomgeving.');
    process.exit(1);
  }
  if (!sessionSecret) {
    sessionSecret = randomBytes(32).toString('hex');
    console.warn('SESSION_SECRET ontbreekt; tijdelijke lokale sessiesleutel gegenereerd.');
  }

  if (!authUsers.length) {
    console.warn('BI_AUTH_USERS is leeg. Login werkt pas na het toevoegen van gehashte gebruikers.');
  }

  const server = createServer(async (req, res) => {
    applySecurityHeaders(res);

    try {
      const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
      const session = readSession(req, sessionSecret);

      if (url.pathname === '/login') {
        if (req.method === 'GET') {
          if (session) {
            redirect(res, url.searchParams.get('next') || '/');
            return;
          }
          sendHtml(res, 200, loginPage());
          return;
        }

        if (req.method !== 'POST') {
          sendHtml(res, 405, loginPage('Alleen POST is toegestaan.'));
          return;
        }

        let email = '';
        try {
          const bodyText = await readRequestText(req);
          const body = parseLoginBody(bodyText, req.headers['content-type']);
          email = body.email;
          const key = loginKey(req, email);

          if (isLoginLimited(key)) {
            sendHtml(res, 429, loginPage('Te veel inlogpogingen. Probeer het later opnieuw.', email));
            return;
          }

          const user = authUsers.find(candidate => candidate.email === email);
          if (!user || !verifyPassword(body.password, user.passwordHash)) {
            recordFailedLogin(key);
            sendHtml(res, 401, loginPage('E-mailadres of wachtwoord klopt niet.', email));
            return;
          }

          loginAttempts.delete(key);
          const next = url.searchParams.get('next') || '/';
          redirect(res, next.startsWith('/') ? next : '/', {
            'set-cookie': cookieHeader(createSessionCookie(user.email, sessionSecret), sessionMaxAgeSeconds, secureCookies),
          });
          return;
        } catch (err) {
          sendHtml(res, 400, loginPage(err instanceof Error ? err.message : 'Login kon niet worden gelezen.', email));
          return;
        }
      }

      if (url.pathname === '/logout') {
        redirect(res, '/login', {
          'set-cookie': cookieHeader('', 0, secureCookies),
        });
        return;
      }

      if (!session) {
        if (url.pathname.startsWith('/api/')) {
          sendJson(res, 401, { ok: false, message: 'Login verplicht.' });
          return;
        }
        redirect(res, `/login?next=${encodeURIComponent(url.pathname + url.search)}`);
        return;
      }

      if (url.pathname === '/api/auth/me') {
        sendJson(res, 200, { ok: true, user: { email: session.email } });
        return;
      }

      if (url.pathname === '/api/arango/status') {
        await handleArangoStatusRequest(req, res, env);
        return;
      }

      if (url.pathname === '/api/bi/ask') {
        await handleBiAskRequest(req, res, env, root);
        return;
      }

      if (url.pathname === '/api/bi/profile') {
        await handleBiProfileRequest(req, res, env, root);
        return;
      }

      if (url.pathname === '/api/bi/run-saved') {
        await handleBiRunSavedRequest(req, res, env);
        return;
      }

      if (url.pathname.startsWith('/api/')) {
        sendJson(res, 404, { ok: false, message: 'API-route niet gevonden.' });
        return;
      }

      await serveStatic(req, res, distDir, url.pathname);
    } catch (err) {
      console.error(err);
      if (!res.headersSent) {
        sendJson(res, 500, { ok: false, message: 'Interne serverfout.' });
      } else {
        res.end();
      }
    }
  });

  server.listen(port, () => {
    console.log(`NKC BI server luistert op http://127.0.0.1:${port}`);
  });
}

void main();
