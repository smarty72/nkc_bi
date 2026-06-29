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

const query = process.argv.slice(2).join(' ').trim() || await new Promise(resolve => {
  let text = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', chunk => { text += chunk; });
  process.stdin.on('end', () => resolve(text.trim()));
});

if (!query) {
  console.error('Geef AQL mee als argument of via stdin.');
  process.exit(1);
}

const env = parseEnv(await readFile('.env.local', 'utf8'));
if ((env.ARANGO_TLS_INSECURE || '').toLowerCase() === 'true') {
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
}

const endpoint = `${env.ARANGO_URL.replace(/\/+$/, '')}/_db/${encodeURIComponent(env.ARANGO_DATABASE)}/_api/cursor`;
const auth = `Basic ${Buffer.from(`${env.ARANGO_USER}:${env.ARANGO_PASSWORD}`, 'utf8').toString('base64')}`;

const response = await fetch(endpoint, {
  method: 'POST',
  headers: {
    authorization: auth,
    'content-type': 'application/json',
  },
  body: JSON.stringify({ query, batchSize: 1000 }),
});

const body = await response.json().catch(async () => ({ raw: await response.text() }));
if (!response.ok) {
  console.error(JSON.stringify(body, null, 2));
  process.exit(1);
}

console.log(JSON.stringify(body.result || [], null, 2));
