import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const envPath = resolve(rootDir, '.env.local');
const contextPath = resolve(rootDir, 'context', 'nkc-domain-context.md');
const reportDir = resolve(rootDir, 'reports', 'data-dictionary');

const batchSize = Number(process.env.DATA_DICTIONARY_BATCH_SIZE || 500);
const maxDocsPerCollection = Number(process.env.DATA_DICTIONARY_MAX_DOCS || 0);
const maxDepth = Number(process.env.DATA_DICTIONARY_MAX_DEPTH || 8);
const maxTrackedValues = Number(process.env.DATA_DICTIONARY_MAX_VALUES || 250);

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

function required(env, key) {
  const value = (env[key] || '').trim();
  if (!value) throw new Error(`Ontbrekende environment waarde: ${key}`);
  return value;
}

function basicAuth(user, password) {
  return `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`;
}

function arangoUrl(config, path) {
  return `${config.url.replace(/\/+$/, '')}/_db/${encodeURIComponent(config.database)}${path}`;
}

async function readJson(response) {
  const text = await response.text();
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    return { raw: text };
  }
}

async function arangoFetch(config, path, init = {}) {
  const response = await fetch(arangoUrl(config, path), {
    ...init,
    headers: {
      authorization: config.auth,
      'content-type': 'application/json',
      ...(init.headers || {}),
    },
  });
  const body = await readJson(response);
  if (!response.ok) {
    const message = body?.errorMessage || body?.message || `HTTP ${response.status}`;
    throw new Error(`ArangoDB ${message}`);
  }
  return body;
}

async function loadCollections(config) {
  const body = await arangoFetch(config, '/_api/collection?excludeSystem=true');
  return (body.result || [])
    .filter(collection => collection.status === 3)
    .map(collection => ({
      name: collection.name,
      type: collection.type === 3 ? 'edge' : collection.type === 2 ? 'document' : 'unknown',
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

async function collectionCount(config, name) {
  const body = await arangoFetch(config, `/_api/collection/${encodeURIComponent(name)}/count`);
  return Number(body.count || 0);
}

async function* streamCollection(config, name) {
  const limitClause = maxDocsPerCollection > 0 ? ' LIMIT @maxDocs' : '';
  const body = await arangoFetch(config, '/_api/cursor', {
    method: 'POST',
    body: JSON.stringify({
      query: `FOR doc IN @@collection${limitClause} RETURN doc`,
      bindVars: {
        '@collection': name,
        ...(maxDocsPerCollection > 0 ? { maxDocs: maxDocsPerCollection } : {}),
      },
      batchSize,
      count: false,
    }),
  });

  let cursor = body;
  while (true) {
    for (const item of cursor.result || []) yield item;
    if (!cursor.hasMore || !cursor.id) break;
    cursor = await arangoFetch(config, `/_api/cursor/${encodeURIComponent(cursor.id)}`, { method: 'PUT' });
  }
}

function valueType(value) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  if (value instanceof Date) return 'date';
  return typeof value;
}

function looksLikeIsoDate(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}/.test(value) && !Number.isNaN(Date.parse(value));
}

function isSensitivePath(path) {
  return /(^|\.|_)(password|passwd|secret|token|api|key|email|mail|phone|tel|mobile|address|adres|street|straat|postcode|zipcode|iban|birth|birthday|dob|bsn|name|naam|firstname|lastname|title|description|content|summary|comment|note|notes|remark|message)(\.|_|$)/i.test(path);
}

function isCategoricalPath(path) {
  return /(^|\.|_)(status|fase|phase|stage|state|result|type|category|categorie|branche|sector|software|source|medium|role|language|period|rating|customer_type|lifecycle|tag)(\.|_|$)/i.test(path);
}

function valuePattern(value) {
  if (value === null || typeof value === 'undefined') return 'leeg';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') return Number.isInteger(value) ? 'integer' : 'decimal';
  if (typeof value !== 'string') return valueType(value);
  if (!value) return 'lege tekst';
  if (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(value)) return 'email';
  if (/^https?:\/\//i.test(value)) return 'url';
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) return 'uuid';
  if (looksLikeIsoDate(value)) return 'datum/tijd';
  if (/^\+?[0-9][0-9\s().-]{6,}$/.test(value)) return 'telefoonachtig';
  if (value.length > 160) return `lange tekst (${value.length} tekens)`;
  return value.length > 48 ? `tekst (${value.length} tekens)` : value;
}

function previewValue(path, value) {
  if (isSensitivePath(path)) return valuePattern(value);
  if (typeof value === 'string' && !isCategoricalPath(path)) {
    if (!value) return 'lege tekst';
    if (looksLikeIsoDate(value)) return 'datum/tijd';
    if (/^https?:\/\//i.test(value)) return 'url';
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) return 'uuid';
    return value.length > 48 ? `tekst (${value.length} tekens)` : `tekst (${value.length} tekens)`;
  }
  return valuePattern(value);
}

function ensureField(fields, path) {
  if (!fields.has(path)) {
    fields.set(path, {
      path,
      observed: 0,
      nulls: 0,
      types: new Map(),
      examples: new Set(),
      topValues: new Map(),
      valuesOverflow: false,
      numeric: { count: 0, min: Number.POSITIVE_INFINITY, max: Number.NEGATIVE_INFINITY, sum: 0 },
      stringLength: { count: 0, min: Number.POSITIVE_INFINITY, max: 0, sum: 0 },
      date: { count: 0, min: '', max: '' },
    });
  }
  return fields.get(path);
}

function recordPrimitive(fields, path, value) {
  const field = ensureField(fields, path);
  field.observed += 1;
  if (value === null) field.nulls += 1;

  const type = valueType(value);
  field.types.set(type, (field.types.get(type) || 0) + 1);

  const preview = previewValue(path, value);
  if (field.examples.size < 4) field.examples.add(preview);

  if (!isSensitivePath(path) && ['string', 'number', 'boolean', 'null'].includes(type)) {
    const key = String(preview).slice(0, 120);
    if (field.topValues.has(key) || field.topValues.size < maxTrackedValues) {
      field.topValues.set(key, (field.topValues.get(key) || 0) + 1);
    } else {
      field.valuesOverflow = true;
    }
  }

  if (typeof value === 'number' && Number.isFinite(value)) {
    field.numeric.count += 1;
    field.numeric.min = Math.min(field.numeric.min, value);
    field.numeric.max = Math.max(field.numeric.max, value);
    field.numeric.sum += value;
  }

  if (typeof value === 'string') {
    field.stringLength.count += 1;
    field.stringLength.min = Math.min(field.stringLength.min, value.length);
    field.stringLength.max = Math.max(field.stringLength.max, value.length);
    field.stringLength.sum += value.length;

    if (looksLikeIsoDate(value)) {
      field.date.count += 1;
      field.date.min = !field.date.min || value < field.date.min ? value : field.date.min;
      field.date.max = !field.date.max || value > field.date.max ? value : field.date.max;
    }
  }
}

function walkValue(fields, path, value, depth = 0) {
  if (depth > maxDepth) {
    recordPrimitive(fields, `${path}.__truncated`, valuePattern(value));
    return;
  }

  if (Array.isArray(value)) {
    recordPrimitive(fields, path, value);
    recordPrimitive(fields, `${path}.__length`, value.length);
    for (const item of value.slice(0, 25)) {
      walkValue(fields, `${path}[]`, item, depth + 1);
    }
    return;
  }

  if (value && typeof value === 'object') {
    if (path) recordPrimitive(fields, path, value);
    for (const [key, child] of Object.entries(value)) {
      const childPath = path ? `${path}.${key}` : key;
      walkValue(fields, childPath, child, depth + 1);
    }
    return;
  }

  recordPrimitive(fields, path, value);
}

function inferMeaning(collection, path, field) {
  const text = `${collection.name}.${path}`.toLowerCase();
  if (path === '_id') return 'Technische ArangoDB document-id.';
  if (path === '_key') return 'Technische sleutel binnen de collectie.';
  if (path === '_rev') return 'Technische revisie van ArangoDB.';
  if (path === '_from') return 'Startpunt van een edge-relatie.';
  if (path === '_to') return 'Eindpunt van een edge-relatie.';
  if (/created|_created|creatd|datum|date|time|updated|modified/.test(text)) return 'Datum/tijd of lifecycle-moment.';
  if (/status|fase|phase|stage|result|state/.test(text)) return 'Processtatus, fase of resultaatcategorie.';
  if (/supplier|vendor|leverancier|software|reseller|partner/.test(text)) return 'Waarschijnlijk leverancier/software-relatie of leverancierkenmerk.';
  if (/dossier|case|question|requirement|selection|selectie/.test(text)) return 'Waarschijnlijk selectiecase, vraagstuk of behoefte.';
  if (/lead|match|favorite|shortlist|longlist/.test(text)) return 'Waarschijnlijk koppelings- of selectiesignaal tussen zoekende partij en leverancier.';
  if (/click|view|seen|visit|visitor|profile|list|impression/.test(text)) return 'Waarschijnlijk gebruikersinteractie, zichtbaarheid of webgedrag.';
  if (/email|mail|phone|tel|mobile/.test(text)) return 'Contactgegeven; behandelen als gevoelig.';
  if (/name|title|label|tag|category|branche|type/.test(text)) return 'Naam, label, categorie of taxonomie.';
  if (/budget|price|amount|total|revenue|order|transaction|invoice/.test(text)) return 'Financieel of transactiegerelateerd veld.';
  if (field.numeric.count > 0) return 'Numerieke waarde of telling; betekenis hangt af van veldnaam en collectie.';
  if (field.date.count > 0) return 'Datum/tijd-achtige waarde.';
  return 'Nog niet betrouwbaar te duiden op basis van naam/type alleen.';
}

function serialiseField(collection, totalDocs, field) {
  const topValues = Array.from(field.topValues.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10)
    .map(([value, count]) => ({ value, count }));

  return {
    path: field.path,
    observed: field.observed,
    missing: Math.max(0, totalDocs - field.observed),
    coverage: totalDocs ? Number((field.observed / totalDocs).toFixed(4)) : 0,
    nulls: field.nulls,
    types: Object.fromEntries(field.types),
    examples: Array.from(field.examples),
    topValues,
    valuesOverflow: field.valuesOverflow,
    numeric: field.numeric.count
      ? {
          count: field.numeric.count,
          min: field.numeric.min,
          max: field.numeric.max,
          avg: Number((field.numeric.sum / field.numeric.count).toFixed(3)),
        }
      : undefined,
    stringLength: field.stringLength.count
      ? {
          min: field.stringLength.min,
          max: field.stringLength.max,
          avg: Number((field.stringLength.sum / field.stringLength.count).toFixed(1)),
        }
      : undefined,
    date: field.date.count ? field.date : undefined,
    localMeaning: inferMeaning(collection, field.path, field),
    sensitive: isSensitivePath(field.path),
  };
}

function csvCell(value) {
  const text = typeof value === 'string' ? value : JSON.stringify(value ?? '');
  return `"${text.replace(/"/g, '""')}"`;
}

function fieldTypes(field) {
  return Object.entries(field.types)
    .map(([type, count]) => `${type}:${count}`)
    .join(', ');
}

function fieldExamples(field) {
  const top = (field.topValues || []).slice(0, 5).map(item => `${item.value} (${item.count})`);
  return top.length ? top.join('; ') : (field.examples || []).join('; ');
}

function markdownTableRows(fields) {
  return fields.map(field => [
    field.path,
    `${Math.round(field.coverage * 100)}%`,
    fieldTypes(field),
    field.localMeaning,
    fieldExamples(field),
  ]);
}

function makeMarkdown(profile) {
  const lines = [];
  lines.push('# NKC ArangoDB Variabelenwoordenboek');
  lines.push('');
  lines.push(`Gegenereerd: ${profile.generatedAt}`);
  lines.push(`Database: ${profile.database}`);
  lines.push(`Collecties: ${profile.collections.length}`);
  lines.push(`Documenten/edges gescand: ${profile.totals.scannedDocuments}`);
  lines.push('');
  lines.push('Belangrijk: dit rapport is gebaseerd op veldnamen, typen, distributies, patronen en gemaskeerde voorbeelden. De kolom "mogelijke betekenis" is een technische/business-hypothese, geen harde waarheid.');
  lines.push('');

  for (const collection of profile.collections) {
    lines.push(`## ${collection.name}`);
    lines.push('');
    lines.push(`Type: ${collection.type}`);
    lines.push(`Records in ArangoDB: ${collection.count}`);
    lines.push(`Records gescand: ${collection.scanned}`);
    lines.push(`Velden gevonden: ${collection.fields.length}`);
    lines.push('');

    if (collection.edgeRoutes.length) {
      lines.push('Edge-routes:');
      for (const route of collection.edgeRoutes.slice(0, 12)) {
        lines.push(`- ${route.from} -> ${route.to}: ${route.count}`);
      }
      lines.push('');
    }

    lines.push('| Variabele | Vulling | Type | Mogelijke betekenis | Signalen/voorbeelden |');
    lines.push('| --- | ---: | --- | --- | --- |');
    for (const row of markdownTableRows(collection.fields)) {
      lines.push(`| ${row.map(cell => String(cell).replace(/\|/g, '\\|')).join(' | ')} |`);
    }
    lines.push('');
  }

  return lines.join('\n');
}

function makeCsv(profile) {
  const rows = [[
    'collection',
    'collectionType',
    'collectionCount',
    'scanned',
    'field',
    'coverage',
    'types',
    'sensitive',
    'localMeaning',
    'examplesOrTopValues',
  ]];

  for (const collection of profile.collections) {
    for (const field of collection.fields) {
      rows.push([
        collection.name,
        collection.type,
        collection.count,
        collection.scanned,
        field.path,
        field.coverage,
        fieldTypes(field),
        field.sensitive,
        field.localMeaning,
        fieldExamples(field),
      ]);
    }
  }

  return rows.map(row => row.map(csvCell).join(',')).join('\n');
}

async function profileCollection(config, collection) {
  const count = await collectionCount(config, collection.name);
  const fields = new Map();
  const edgeRoutes = new Map();
  let scanned = 0;

  for await (const doc of streamCollection(config, collection.name)) {
    scanned += 1;
    walkValue(fields, '', doc);

    if (collection.type === 'edge' && typeof doc._from === 'string' && typeof doc._to === 'string') {
      const from = doc._from.split('/')[0] || doc._from;
      const to = doc._to.split('/')[0] || doc._to;
      const key = `${from} -> ${to}`;
      edgeRoutes.set(key, (edgeRoutes.get(key) || 0) + 1);
    }

    if (scanned % 5000 === 0) {
      console.log(`${collection.name}: ${scanned} records gescand`);
    }
  }

  return {
    name: collection.name,
    type: collection.type,
    count,
    scanned,
    scanWasCapped: maxDocsPerCollection > 0 && scanned >= maxDocsPerCollection && count > scanned,
    edgeRoutes: Array.from(edgeRoutes.entries())
      .sort((a, b) => b[1] - a[1])
      .map(([route, routeCount]) => {
        const [from, to] = route.split(' -> ');
        return { from, to, count: routeCount };
      }),
    fields: Array.from(fields.values())
      .map(field => serialiseField(collection, scanned, field))
      .sort((a, b) => a.path.localeCompare(b.path)),
  };
}

async function main() {
  const env = parseEnv(await readFile(envPath, 'utf8'));
  if ((env.ARANGO_TLS_INSECURE || '').toLowerCase() === 'true') {
    process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
  }

  const config = {
    url: required(env, 'ARANGO_URL'),
    database: required(env, 'ARANGO_DATABASE'),
    auth: basicAuth(required(env, 'ARANGO_USER'), required(env, 'ARANGO_PASSWORD')),
  };

  const domainContext = await readFile(contextPath, 'utf8').catch(() => '');
  const collections = await loadCollections(config);
  const profile = {
    generatedAt: new Date().toISOString(),
    database: config.database,
    domainContextAvailable: Boolean(domainContext.trim()),
    settings: {
      batchSize,
      maxDocsPerCollection,
      maxDepth,
      maxTrackedValues,
    },
    totals: {
      collections: collections.length,
      scannedDocuments: 0,
      fields: 0,
    },
    collections: [],
  };

  await mkdir(reportDir, { recursive: true });
  console.log(`Start data dictionary voor ${collections.length} collecties`);

  for (const collection of collections) {
    console.log(`Collectie ${collection.name} scannen...`);
    const collectionProfile = await profileCollection(config, collection);
    profile.collections.push(collectionProfile);
    profile.totals.scannedDocuments += collectionProfile.scanned;
    profile.totals.fields += collectionProfile.fields.length;
    console.log(`Klaar: ${collection.name} (${collectionProfile.scanned} records, ${collectionProfile.fields.length} velden)`);
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const jsonPath = resolve(reportDir, `nkc-data-dictionary-${stamp}.json`);
  const mdPath = resolve(reportDir, `nkc-data-dictionary-${stamp}.md`);
  const csvPath = resolve(reportDir, `nkc-data-dictionary-${stamp}.csv`);

  await writeFile(jsonPath, `${JSON.stringify(profile, null, 2)}\n`, 'utf8');
  await writeFile(mdPath, makeMarkdown(profile), 'utf8');
  await writeFile(csvPath, makeCsv(profile), 'utf8');
  await writeFile(resolve(reportDir, 'latest.json'), `${JSON.stringify(profile, null, 2)}\n`, 'utf8');
  await writeFile(resolve(reportDir, 'latest.md'), makeMarkdown(profile), 'utf8');
  await writeFile(resolve(reportDir, 'latest.csv'), makeCsv(profile), 'utf8');

  console.log('');
  console.log('Rapporten geschreven:');
  console.log(jsonPath);
  console.log(mdPath);
  console.log(csvPath);
  console.log(resolve(reportDir, 'latest.json'));
  console.log(resolve(reportDir, 'latest.md'));
  console.log(resolve(reportDir, 'latest.csv'));
  console.log(`Totaal gescand: ${profile.totals.scannedDocuments} records, ${profile.totals.fields} velden`);
}

main().catch(error => {
  if (error instanceof Error) {
    console.error(error.message);
    if (error.cause) console.error(`Cause: ${error.cause instanceof Error ? error.cause.message : String(error.cause)}`);
  } else {
    console.error(String(error));
  }
  process.exitCode = 1;
});
