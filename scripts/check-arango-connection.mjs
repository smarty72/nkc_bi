import { readFile } from 'node:fs/promises';

function parseEnv(text) {
  const env = {};
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const index = trimmed.indexOf('=');
    if (index === -1) continue;
    const key = trimmed.slice(0, index).trim();
    let value = trimmed.slice(index + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    env[key] = value;
  }
  return env;
}

const env = parseEnv(await readFile('.env.local', 'utf8'));
if ((env.ARANGO_TLS_INSECURE || '').toLowerCase() === 'true') {
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
}

const url = `${env.ARANGO_URL.replace(/\/+$/, '')}/_db/${encodeURIComponent(env.ARANGO_DATABASE)}/_api/version`;
const auth = `Basic ${Buffer.from(`${env.ARANGO_USER}:${env.ARANGO_PASSWORD}`, 'utf8').toString('base64')}`;

try {
  const response = await fetch(url, { headers: { authorization: auth } });
  const body = await response.text();
  console.log(JSON.stringify({
    ok: response.ok,
    status: response.status,
    statusText: response.statusText,
    user: env.ARANGO_USER,
    database: env.ARANGO_DATABASE,
    host: new URL(env.ARANGO_URL).host,
    body: body.slice(0, 260),
  }, null, 2));
} catch (error) {
  console.log(JSON.stringify({
    ok: false,
    error: error instanceof Error ? error.message : String(error),
    cause: error?.cause instanceof Error ? error.cause.message : undefined,
    user: env.ARANGO_USER,
    database: env.ARANGO_DATABASE,
    host: new URL(env.ARANGO_URL).host,
  }, null, 2));
  process.exitCode = 1;
}
