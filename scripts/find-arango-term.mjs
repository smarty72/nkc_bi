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

function authHeader(env) {
  return `Basic ${Buffer.from(`${env.ARANGO_USER}:${env.ARANGO_PASSWORD}`, 'utf8').toString('base64')}`;
}

async function arango(env, path, body) {
  const response = await fetch(`${env.ARANGO_URL.replace(/\/+$/, '')}/_db/${encodeURIComponent(env.ARANGO_DATABASE)}${path}`, {
    method: body ? 'POST' : 'GET',
    headers: {
      authorization: authHeader(env),
      'content-type': 'application/json',
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await response.json().catch(async () => ({ raw: await response.text() }));
  if (!response.ok) throw new Error(JSON.stringify(json));
  return json;
}

function walk(value, pattern, path = '', hits = []) {
  if (value === null || typeof value === 'undefined') return hits;
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    const text = String(value);
    if (pattern.test(text)) {
      hits.push({ path, value: text.slice(0, 220) });
    }
    return hits;
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => walk(item, pattern, `${path}[]`, hits));
    return hits;
  }
  if (typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      walk(child, pattern, path ? `${path}.${key}` : key, hits);
    }
  }
  return hits;
}

const term = process.argv.slice(2).join(' ').trim();
if (!term) {
  console.error('Gebruik: node scripts/find-arango-term.mjs "zoekterm"');
  process.exit(1);
}

const env = parseEnv(await readFile('.env.local', 'utf8'));
if ((env.ARANGO_TLS_INSECURE || '').toLowerCase() === 'true') {
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
}

const pattern = new RegExp(term, 'i');
const collections = (await arango(env, '/_api/collection?excludeSystem=true')).result
  .filter(collection => collection.status === 3)
  .map(collection => collection.name);

const results = [];
for (const collection of collections) {
  const cursor = await arango(env, '/_api/cursor', {
    query: `FOR doc IN @@collection FILTER CONTAINS(LOWER(TO_STRING(doc)), LOWER(@term)) LIMIT 100 RETURN doc`,
    bindVars: { '@collection': collection, term },
    batchSize: 100,
  });
  for (const doc of cursor.result || []) {
    const hits = walk(doc, pattern);
    for (const hit of hits) {
      results.push({ collection, id: doc._id, ...hit });
      if (results.length >= 300) break;
    }
    if (results.length >= 300) break;
  }
  if (results.length >= 300) break;
}

console.log(JSON.stringify(results, null, 2));
