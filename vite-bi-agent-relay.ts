/**
 * Vite-plugin: first BI agent proof of concept.
 *
 * Flow:
 * 1. Browser sends a natural-language question.
 * 2. Server reads safe ArangoDB schema metadata and, if configured, asks an LLM
 *    for a read-only AQL plan.
 * 3. Server validates the AQL before executing it.
 * 4. Browser receives dashboard-friendly data, not raw credentials.
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { Plugin } from 'vite';

interface ArangoConfig {
  url: string;
  database: string;
  user: string;
  password: string;
  tlsInsecure: boolean;
}

interface CollectionMeta {
  name: string;
  type: 'document' | 'edge' | 'unknown';
  status: number;
  fields: Array<{
    path: string;
    types: string[];
  }>;
  count?: number;
}

interface BiAskBody {
  question: string;
  useProfile?: boolean;
}

interface FieldProfile {
  path: string;
  types: string[];
  observed: number;
  nulls: number;
  examples: string[];
  topValues: Array<{ value: string; count: number }>;
  numeric?: {
    min: number;
    max: number;
  };
}

interface CollectionProfile {
  name: string;
  type: 'document' | 'edge' | 'unknown';
  sampleSize: number;
  count?: number;
  fields: FieldProfile[];
  edgeRoutes?: Array<{ from: string; to: string; count: number }>;
}

interface BusinessProfileSummary {
  domainSummary: string;
  likelyEntities: Array<{
    collection: string;
    meaning: string;
    confidence: number;
    usefulFields: string[];
  }>;
  likelyRelationships: Array<{
    edgeCollection: string;
    from: string;
    to: string;
    meaning: string;
    confidence: number;
  }>;
  metricIdeas: Array<{
    label: string;
    collections: string[];
    fields: string[];
    caveat: string;
    confidence: number;
  }>;
  warnings: string[];
}

interface BusinessProfile {
  builtAt: string;
  collectionCount: number;
  sampleSizePerCollection: number;
  collections: CollectionProfile[];
  llmSummary?: BusinessProfileSummary;
}

interface ProfileResponse {
  ok: boolean;
  mode: 'profile' | 'error';
  message?: string;
  durationMs?: number;
  profile?: {
    builtAt: string;
    collectionCount: number;
    sampleSizePerCollection: number;
    domainSummary?: string;
    likelyEntities: BusinessProfileSummary['likelyEntities'];
    likelyRelationships: BusinessProfileSummary['likelyRelationships'];
    metricIdeas: BusinessProfileSummary['metricIdeas'];
    warnings: string[];
  };
}

interface SavedQueryBody {
  title?: string;
  question?: string;
  answerLabel?: string;
  visualization?: 'metric' | 'bar' | 'table';
  aql?: string;
  bindVars?: Record<string, unknown>;
}

interface QueryPlan {
  status: 'query' | 'clarify';
  title: string;
  answerLabel: string;
  visualization: 'metric' | 'bar' | 'table';
  aql?: string;
  bindVars?: Record<string, unknown>;
  confidence: number;
  explanation: string;
  limitations: string[];
  followUps: string[];
}

interface BiAskResponse {
  ok: boolean;
  mode: 'llm' | 'saved' | 'safe-fallback' | 'clarify' | 'error';
  needsAiKey?: boolean;
  title?: string;
  answerLabel?: string;
  visualization?: 'metric' | 'bar' | 'table';
  rows?: unknown[];
  metrics?: Array<{ label: string; value: number | string }>;
  plan?: Pick<QueryPlan, 'confidence' | 'explanation' | 'limitations' | 'followUps'> & {
    aql?: string;
    collectionsUsed?: string[];
  };
  schemaSummary?: {
    collectionCount: number;
    documentCollections: number;
    edgeCollections: number;
  };
  durationMs?: number;
  message?: string;
}

const FORBIDDEN_AQL = /\b(INSERT|UPDATE|REPLACE|REMOVE|UPSERT|DROP|CREATE|ALTER|TRUNCATE|GRANT|REVOKE|SHUTDOWN)\b/i;
const MAX_ROWS = 1000;
const SCHEMA_CACHE_MS = 5 * 60 * 1000;
const PROFILE_SAMPLE_SIZE = 24;
const PROFILE_FIELD_LIMIT = 32;
const DOMAIN_CONTEXT_MAX_CHARS = 80000;
const DOMAIN_CONTEXT_CACHE_MS = 10 * 1000;
const DATA_DICTIONARY_CACHE_MS = 60 * 1000;
const SCHEMA_FIELD_LIMIT = 70;

let schemaCache: { loadedAt: number; collections: CollectionMeta[] } | null = null;
let profileCache: BusinessProfile | null = null;
let domainContextCache: { path: string; loadedAt: number; text: string } | null = null;
let dictionaryFieldsCache: {
  loadedAt: number;
  fieldsByCollection: Map<string, CollectionMeta['fields']>;
} | null = null;

function json(res: ServerResponse, status: number, body: BiAskResponse): void {
  res.statusCode = status;
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify(body));
}

function profileJson(res: ServerResponse, status: number, body: ProfileResponse): void {
  res.statusCode = status;
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify(body));
}

function clean(value: string | undefined): string {
  return (value || '').trim();
}

async function loadDomainContext(root: string, env: Record<string, string>): Promise<string> {
  const configuredPath = clean(env.BI_DOMAIN_CONTEXT_PATH) || 'context/nkc-enriched-business-context.md';
  const contextPath = resolve(root, configuredPath);
  const now = performance.now();

  if (
    domainContextCache &&
    domainContextCache.path === contextPath &&
    now - domainContextCache.loadedAt < DOMAIN_CONTEXT_CACHE_MS
  ) {
    return domainContextCache.text;
  }

  try {
    const text = (await readFile(contextPath, 'utf8')).slice(0, DOMAIN_CONTEXT_MAX_CHARS);
    domainContextCache = { path: contextPath, loadedAt: now, text };
    return text;
  } catch {
    const fallbackPath = resolve(root, 'context/nkc-domain-context.md');
    try {
      const text = (await readFile(fallbackPath, 'utf8')).slice(0, DOMAIN_CONTEXT_MAX_CHARS);
      domainContextCache = { path: fallbackPath, loadedAt: now, text };
      return text;
    } catch {
      domainContextCache = { path: contextPath, loadedAt: now, text: '' };
      return '';
    }
  }
}

function loadConfig(env: Record<string, string>): { config?: ArangoConfig; missing: string[] } {
  const config: ArangoConfig = {
    url: clean(env.ARANGO_URL).replace(/\/+$/, ''),
    database: clean(env.ARANGO_DATABASE),
    user: clean(env.ARANGO_USER),
    password: clean(env.ARANGO_PASSWORD),
    tlsInsecure: clean(env.ARANGO_TLS_INSECURE).toLowerCase() === 'true',
  };

  const missing = [
    ['ARANGO_URL', config.url],
    ['ARANGO_DATABASE', config.database],
    ['ARANGO_USER', config.user],
    ['ARANGO_PASSWORD', config.password],
  ]
    .filter(([, value]) => !value)
    .map(([key]) => key);

  return missing.length > 0 ? { missing } : { config, missing };
}

function dbUrl(config: ArangoConfig, path: string): string {
  return `${config.url}/_db/${encodeURIComponent(config.database)}${path}`;
}

function authHeader(config: ArangoConfig): string {
  return `Basic ${Buffer.from(`${config.user}:${config.password}`, 'utf8').toString('base64')}`;
}

function collectionType(type: number): 'document' | 'edge' | 'unknown' {
  if (type === 2) return 'document';
  if (type === 3) return 'edge';
  return 'unknown';
}

async function readRequestBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of req as AsyncIterable<Buffer>) chunks.push(chunk);
  const text = Buffer.concat(chunks).toString('utf-8');
  return text ? JSON.parse(text) as unknown : {};
}

async function readJson(response: Response): Promise<unknown> {
  const text = await response.text();
  if (!text) return {};

  try {
    return JSON.parse(text) as unknown;
  } catch {
    return { errorMessage: text.slice(0, 240) };
  }
}

async function arangoFetch(config: ArangoConfig, path: string, init: RequestInit = {}): Promise<unknown> {
  if (config.tlsInsecure) {
    process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
  }

  const response = await fetch(dbUrl(config, path), {
    ...init,
    headers: {
      accept: 'application/json',
      authorization: authHeader(config),
      ...(init.headers || {}),
    },
  });

  const body = await readJson(response);
  if (!response.ok) {
    const maybeError = body as { errorMessage?: string; message?: string };
    const detail = maybeError.errorMessage || maybeError.message || 'geen detail ontvangen';
    throw new Error(`ArangoDB gaf HTTP ${response.status}: ${detail}`);
  }

  return body;
}

async function runAql<T = unknown>(config: ArangoConfig, query: string, bindVars: Record<string, unknown> = {}): Promise<T[]> {
  const body = await arangoFetch(config, '/_api/cursor', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      query,
      bindVars,
      batchSize: MAX_ROWS,
      count: true,
      options: {
        maxRuntime: 10,
      },
    }),
  }) as { result?: T[] };

  return body.result || [];
}

async function collectionCount(config: ArangoConfig, name: string): Promise<number> {
  const body = await arangoFetch(config, `/_api/collection/${encodeURIComponent(name)}/count`, {
    method: 'GET',
  }) as { count?: number };

  return typeof body.count === 'number' ? body.count : 0;
}

function noteField(fields: Map<string, Set<string>>, path: string, value: unknown): void {
  const type = Array.isArray(value) ? 'array' : value === null ? 'null' : typeof value;
  if (!fields.has(path)) fields.set(path, new Set());
  fields.get(path)?.add(type);
}

function collectFields(value: unknown, fields: Map<string, Set<string>>, prefix = '', depth = 0): void {
  if (depth > 3 || value === null || typeof value !== 'object') return;
  if (Array.isArray(value)) return;

  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    const path = prefix ? `${prefix}.${key}` : key;
    noteField(fields, path, child);
    if (child && typeof child === 'object' && !Array.isArray(child)) {
      collectFields(child, fields, path, depth + 1);
    }
  }
}

function dictionaryFieldTypes(types: unknown): string[] {
  if (Array.isArray(types)) return types.map(String).sort();
  if (types && typeof types === 'object') return Object.keys(types).sort();
  return ['unknown'];
}

async function loadDictionaryFieldsByCollection(): Promise<Map<string, CollectionMeta['fields']>> {
  if (dictionaryFieldsCache && Date.now() - dictionaryFieldsCache.loadedAt < DATA_DICTIONARY_CACHE_MS) {
    return dictionaryFieldsCache.fieldsByCollection;
  }

  const fieldsByCollection = new Map<string, CollectionMeta['fields']>();
  const dictionaryPath = resolve(process.cwd(), 'reports', 'data-dictionary', 'latest.json');

  try {
    const dictionary = JSON.parse(await readFile(dictionaryPath, 'utf8')) as {
      collections?: Array<{
        name?: string;
        fields?: Array<{ path?: string; types?: unknown }>;
      }>;
    };

    for (const collection of dictionary.collections || []) {
      if (!collection.name) continue;
      const fields = (collection.fields || [])
        .filter(field => field.path)
        .map(field => ({
          path: String(field.path),
          types: dictionaryFieldTypes(field.types),
        }));
      fieldsByCollection.set(collection.name, fields);
    }
  } catch {
    // The app can still run without the offline dictionary; live samples are the fallback.
  }

  dictionaryFieldsCache = { loadedAt: Date.now(), fieldsByCollection };
  return fieldsByCollection;
}

function schemaFieldScore(field: CollectionMeta['fields'][number]): number {
  const path = field.path.toLowerCase();
  let score = 0;

  if (/^_(id|key|from|to|created|modified)$/.test(path)) score += 150;
  if (['status_offered', 'status_delivered', 'delivered', 'customer_type', 'customer_typ'].includes(path)) score += 220;
  if (/status|result|rating|phase|fase|stage|state/.test(path)) score += 90;
  if (/customer|supplier|lead|match|favorite|shortlist|longlist|dossier|organisation/.test(path)) score += 80;
  if (/date|created|modified|time|year|month/.test(path)) score += 70;
  if (/type|category|categorie|branche|sector|tag|source|lifecycle/.test(path)) score += 55;
  if (path.includes('.')) score -= 4;
  if (path.includes('[]')) score -= 12;
  if (path.length > 55) score -= 8;

  return score;
}

function compactSchemaFields(fields: CollectionMeta['fields']): CollectionMeta['fields'] {
  const byPath = new Map<string, Set<string>>();

  for (const field of fields) {
    if (!field.path || field.path === '_rev') continue;
    if (!byPath.has(field.path)) byPath.set(field.path, new Set());
    for (const type of field.types || []) byPath.get(field.path)?.add(type);
  }

  return Array.from(byPath.entries())
    .map(([path, types]) => ({ path, types: Array.from(types).sort() }))
    .sort((a, b) => {
      const scoreDelta = schemaFieldScore(b) - schemaFieldScore(a);
      return scoreDelta || a.path.localeCompare(b.path, 'nl');
    })
    .slice(0, SCHEMA_FIELD_LIMIT)
    .sort((a, b) => a.path.localeCompare(b.path, 'nl'));
}

async function loadSchema(config: ArangoConfig): Promise<CollectionMeta[]> {
  if (schemaCache && Date.now() - schemaCache.loadedAt < SCHEMA_CACHE_MS) {
    return schemaCache.collections;
  }

  const body = await arangoFetch(config, '/_api/collection?excludeSystem=true', {
    method: 'GET',
  }) as {
    result?: Array<{
      name: string;
      type: number;
      status: number;
      isSystem?: boolean;
    }>;
  };

  const collections = (body.result || [])
    .filter(collection => !collection.isSystem)
    .map(collection => ({
      name: collection.name,
      type: collectionType(collection.type),
      status: collection.status,
      fields: [] as CollectionMeta['fields'],
    }))
    .sort((a, b) => a.name.localeCompare(b.name, 'nl'));

  const dictionaryFields = await loadDictionaryFieldsByCollection();

  await Promise.all(collections.map(async collection => {
    const samples = await runAql<Record<string, unknown>>(
      config,
      'FOR doc IN @@collection LIMIT 8 RETURN doc',
      { '@collection': collection.name },
    );

    const fields = new Map<string, Set<string>>();
    for (const sample of samples) collectFields(sample, fields);

    const sampledFields = Array.from(fields.entries())
      .map(([path, types]) => ({ path, types: Array.from(types).sort() }))
      .sort((a, b) => a.path.localeCompare(b.path, 'nl'));

    collection.fields = compactSchemaFields([
      ...sampledFields,
      ...(dictionaryFields.get(collection.name) || []),
    ]);
  }));

  schemaCache = { loadedAt: Date.now(), collections };
  return collections;
}

function schemaSummary(collections: CollectionMeta[]): BiAskResponse['schemaSummary'] {
  return {
    collectionCount: collections.length,
    documentCollections: collections.filter(collection => collection.type === 'document').length,
    edgeCollections: collections.filter(collection => collection.type === 'edge').length,
  };
}

function schemaForPrompt(collections: CollectionMeta[]): string {
  return collections.map(collection => {
    const fieldText = collection.fields.length
      ? collection.fields.map(field => `${field.path}:${field.types.join('|')}`).join(', ')
      : 'geen velden gevonden in samples';
    return `- ${collection.name} (${collection.type}): ${fieldText}`;
  }).join('\n');
}

function valueAtPath(source: unknown, path: string): unknown {
  return path.split('.').reduce<unknown>((current, segment) => {
    if (!current || typeof current !== 'object' || Array.isArray(current)) return undefined;
    return (current as Record<string, unknown>)[segment];
  }, source);
}

function sensitivePath(path: string): boolean {
  return /(^|\.|_)(email|e-mail|mail|phone|telefoon|tel|mobile|mobiel|adres|address|street|straat|postcode|zip|token|password|secret|hash|ip|naam|name|firstname|lastname|voornaam|achternaam)($|\.|_)/i.test(path);
}

function valuePattern(value: string): string | null {
  if (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(value)) return '[email]';
  if (/https?:\/\//i.test(value)) return '[url]';
  if (/^\+?[\d\s().-]{8,}$/.test(value)) return '[phone-or-number]';
  if (/^[0-9a-f]{16,}$/i.test(value) || /^[0-9a-f-]{24,}$/i.test(value)) return '[id]';
  return null;
}

function maskValue(path: string, value: unknown): string {
  if (value === null) return 'null';
  if (typeof value === 'undefined') return 'undefined';
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) return `[array:${value.length}]`;
  if (typeof value === 'object') return '[object]';

  const raw = String(value).trim();
  if (!raw) return '[empty]';
  const pattern = valuePattern(raw);
  if (pattern) return pattern;
  if (sensitivePath(path)) return '[masked]';
  if (raw.length > 72) return `${raw.slice(0, 72)}...`;
  return raw;
}

function shortCollectionName(documentId: unknown): string {
  if (typeof documentId !== 'string') return '[unknown]';
  return documentId.split('/')[0] || '[unknown]';
}

function profileField(path: string, samples: Array<Record<string, unknown>>): FieldProfile {
  const types = new Set<string>();
  const examples = new Set<string>();
  const top = new Map<string, number>();
  let observed = 0;
  let nulls = 0;
  let numericMin = Number.POSITIVE_INFINITY;
  let numericMax = Number.NEGATIVE_INFINITY;

  for (const sample of samples) {
    const value = valueAtPath(sample, path);
    if (typeof value === 'undefined') continue;

    observed += 1;
    if (value === null) nulls += 1;
    const type = Array.isArray(value) ? 'array' : value === null ? 'null' : typeof value;
    types.add(type);

    if (typeof value === 'number' && Number.isFinite(value)) {
      numericMin = Math.min(numericMin, value);
      numericMax = Math.max(numericMax, value);
    }

    const masked = maskValue(path, value);
    if (examples.size < 4) examples.add(masked);
    top.set(masked, (top.get(masked) || 0) + 1);
  }

  const result: FieldProfile = {
    path,
    types: Array.from(types).sort(),
    observed,
    nulls,
    examples: Array.from(examples),
    topValues: Array.from(top.entries())
      .map(([value, count]) => ({ value, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 5),
  };

  if (Number.isFinite(numericMin) && Number.isFinite(numericMax)) {
    result.numeric = { min: numericMin, max: numericMax };
  }

  return result;
}

function profileEdgeRoutes(samples: Array<Record<string, unknown>>): CollectionProfile['edgeRoutes'] {
  const routes = new Map<string, { from: string; to: string; count: number }>();

  for (const sample of samples) {
    const from = shortCollectionName(sample._from);
    const to = shortCollectionName(sample._to);
    const key = `${from}->${to}`;
    const current = routes.get(key) || { from, to, count: 0 };
    current.count += 1;
    routes.set(key, current);
  }

  return Array.from(routes.values()).sort((a, b) => b.count - a.count).slice(0, 8);
}

async function buildCollectionProfile(config: ArangoConfig, collection: CollectionMeta): Promise<CollectionProfile> {
  const samples = await runAql<Record<string, unknown>>(
    config,
    'FOR doc IN @@collection SORT RAND() LIMIT @limit RETURN doc',
    { '@collection': collection.name, limit: PROFILE_SAMPLE_SIZE },
  );

  const count = await collectionCount(config, collection.name);
  const fieldPaths = new Set<string>();
  const fields = new Map<string, Set<string>>();
  for (const sample of samples) collectFields(sample, fields);
  for (const path of fields.keys()) fieldPaths.add(path);

  const profiledFields = Array.from(fieldPaths)
    .filter(path => path !== '_rev')
    .sort((a, b) => a.localeCompare(b, 'nl'))
    .slice(0, PROFILE_FIELD_LIMIT)
    .map(path => profileField(path, samples));

  return {
    name: collection.name,
    type: collection.type,
    count,
    sampleSize: samples.length,
    fields: profiledFields,
    edgeRoutes: collection.type === 'edge' ? profileEdgeRoutes(samples) : undefined,
  };
}

function profileForPrompt(profile: BusinessProfile): string {
  const compact = {
    builtAt: profile.builtAt,
    collections: profile.collections.map(collection => ({
      name: collection.name,
      type: collection.type,
      count: collection.count,
      fields: collection.fields.map(field => ({
        path: field.path,
        types: field.types,
        examples: field.examples,
        top: field.topValues.slice(0, 3),
        numeric: field.numeric,
      })),
      routes: collection.edgeRoutes,
    })),
    llmSummary: profile.llmSummary,
  };

  return JSON.stringify(compact);
}

function words(value: string): string[] {
  return value
    .toLowerCase()
    .split(/[^a-z0-9_]+/i)
    .filter(part => part.length > 2);
}

function overlapsQuestion(questionWords: Set<string>, value: string): boolean {
  return words(value).some(word => questionWords.has(word));
}

function queryProfileForPrompt(question: string, profile: BusinessProfile): Record<string, unknown> {
  const questionWords = new Set(words(question));
  const summary = profile.llmSummary;
  const relevantNames = new Set<string>();

  for (const collection of profile.collections) {
    if (question.toLowerCase().includes(collection.name.toLowerCase())) {
      relevantNames.add(collection.name);
    }
  }

  for (const entity of summary?.likelyEntities || []) {
    if (
      overlapsQuestion(questionWords, entity.collection) ||
      overlapsQuestion(questionWords, entity.meaning) ||
      entity.usefulFields.some(field => overlapsQuestion(questionWords, field))
    ) {
      relevantNames.add(entity.collection);
    }
  }

  for (const metric of summary?.metricIdeas || []) {
    if (overlapsQuestion(questionWords, metric.label) || metric.fields.some(field => overlapsQuestion(questionWords, field))) {
      metric.collections.forEach(collection => relevantNames.add(collection));
    }
  }

  if (relevantNames.size === 0) {
    for (const entity of (summary?.likelyEntities || []).slice(0, 8)) {
      relevantNames.add(entity.collection);
    }
  }

  const selectedCollections = profile.collections
    .filter(collection => relevantNames.has(collection.name))
    .slice(0, 10)
    .map(collection => ({
      name: collection.name,
      type: collection.type,
      count: collection.count,
      fields: collection.fields.slice(0, 18).map(field => ({
        path: field.path,
        types: field.types,
        examples: field.examples.slice(0, 2),
        top: field.topValues.slice(0, 2),
        numeric: field.numeric,
      })),
      routes: collection.edgeRoutes?.slice(0, 4),
    }));

  return {
    builtAt: profile.builtAt,
    domainSummary: summary?.domainSummary,
    likelyEntities: (summary?.likelyEntities || []).slice(0, 12),
    likelyRelationships: (summary?.likelyRelationships || []).slice(0, 12),
    metricIdeas: (summary?.metricIdeas || []).slice(0, 12),
    warnings: (summary?.warnings || []).slice(0, 8),
    selectedCollections,
  };
}

function profileSummarySchema(): Record<string, unknown> {
  return {
    type: 'object',
    additionalProperties: false,
    required: ['domainSummary', 'likelyEntities', 'likelyRelationships', 'metricIdeas', 'warnings'],
    properties: {
      domainSummary: { type: 'string' },
      likelyEntities: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['collection', 'meaning', 'confidence', 'usefulFields'],
          properties: {
            collection: { type: 'string' },
            meaning: { type: 'string' },
            confidence: { type: 'number', minimum: 0, maximum: 1 },
            usefulFields: { type: 'array', items: { type: 'string' } },
          },
        },
      },
      likelyRelationships: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['edgeCollection', 'from', 'to', 'meaning', 'confidence'],
          properties: {
            edgeCollection: { type: 'string' },
            from: { type: 'string' },
            to: { type: 'string' },
            meaning: { type: 'string' },
            confidence: { type: 'number', minimum: 0, maximum: 1 },
          },
        },
      },
      metricIdeas: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['label', 'collections', 'fields', 'caveat', 'confidence'],
          properties: {
            label: { type: 'string' },
            collections: { type: 'array', items: { type: 'string' } },
            fields: { type: 'array', items: { type: 'string' } },
            caveat: { type: 'string' },
            confidence: { type: 'number', minimum: 0, maximum: 1 },
          },
        },
      },
      warnings: { type: 'array', items: { type: 'string' } },
    },
  };
}

async function createBusinessSummary(
  env: Record<string, string>,
  profile: BusinessProfile,
  domainContext: string,
): Promise<BusinessProfileSummary | undefined> {
  const apiKey = clean(env.OPENAI_API_KEY);
  if (!apiKey) return undefined;

  const model = clean(env.OPENAI_MODEL) || 'gpt-5.5';
  const response = await fetch('https://api.openai.com/v1/responses', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${apiKey}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      model,
      input: [
        {
          role: 'system',
          content: [
            'Je bent een data-profiler voor een BI-tool.',
            'Je krijgt gemaskeerde samples, veldstatistieken en edge-routes uit ArangoDB.',
            domainContext
              ? 'Je krijgt ook domeincontext over Nederlands Kenniscentrum; gebruik die alleen om collecties/velden beter te interpreteren.'
              : 'Er is geen aanvullende domeincontext beschikbaar.',
            'Maak alleen voorzichtige hypotheses over businessbetekenis.',
            'Noem onzekerheden expliciet. Geen conclusies over prestaties.',
            'Gebruik alleen collecties en velden die in het profiel staan.',
          ].join('\n'),
        },
        {
          role: 'user',
          content: JSON.stringify({
            domainContext,
            profiledDatabase: JSON.parse(profileForPrompt(profile)) as unknown,
          }),
        },
      ],
      text: {
        format: {
          type: 'json_schema',
          name: 'business_profile_summary',
          strict: false,
          schema: profileSummarySchema(),
        },
      },
    }),
  });

  const body = await readJson(response);
  if (!response.ok) {
    const maybeError = body as { error?: { message?: string }; message?: string };
    throw new Error(maybeError.error?.message || maybeError.message || `OpenAI gaf HTTP ${response.status}`);
  }

  const text = extractOpenAiText(body);
  if (!text) throw new Error('OpenAI gaf geen tekst terug voor het profiel.');

  return parseJsonObject<BusinessProfileSummary>(text);
}

function publicProfile(profile: BusinessProfile): ProfileResponse['profile'] {
  return {
    builtAt: profile.builtAt,
    collectionCount: profile.collectionCount,
    sampleSizePerCollection: profile.sampleSizePerCollection,
    domainSummary: profile.llmSummary?.domainSummary,
    likelyEntities: profile.llmSummary?.likelyEntities || [],
    likelyRelationships: profile.llmSummary?.likelyRelationships || [],
    metricIdeas: profile.llmSummary?.metricIdeas || [],
    warnings: profile.llmSummary?.warnings || [],
  };
}

async function buildProfile(env: Record<string, string>, config: ArangoConfig, domainContext: string): Promise<BusinessProfile> {
  const collections = await loadSchema(config);
  const profiles = await Promise.all(collections.map(collection => buildCollectionProfile(config, collection)));
  const profile: BusinessProfile = {
    builtAt: new Date().toISOString(),
    collectionCount: profiles.length,
    sampleSizePerCollection: PROFILE_SAMPLE_SIZE,
    collections: profiles,
  };

  profile.llmSummary = await createBusinessSummary(env, profile, domainContext);
  profileCache = profile;
  return profile;
}

function findMentionedCollection(question: string, collections: CollectionMeta[]): CollectionMeta | null {
  const normalized = question.toLowerCase();

  return collections.find(collection => {
    const name = collection.name.toLowerCase();
    return normalized.includes(name) || normalized.includes(name.replaceAll('_', ' '));
  }) || null;
}

async function fallbackAnswer(config: ArangoConfig, question: string, collections: CollectionMeta[]): Promise<BiAskResponse> {
  const mentioned = findMentionedCollection(question, collections);

  if (mentioned) {
    const count = await collectionCount(config, mentioned.name);
    return {
      ok: true,
      mode: 'safe-fallback',
      needsAiKey: true,
      title: `Aantal records in ${mentioned.name}`,
      answerLabel: mentioned.name,
      visualization: 'metric',
      metrics: [{ label: 'Records', value: count }],
      rows: [{ label: mentioned.name, value: count, type: mentioned.type }],
      plan: {
        confidence: 0.55,
        explanation: 'Geen LLM-key gevonden. Daarom is alleen een veilige collectietelling uitgevoerd.',
        limitations: ['Nog geen betekenislaag of collega-toelichting toegepast.', 'Nog geen LLM gebruikt voor interpretatie.'],
        followUps: ['Welke velden zitten in deze collectie?', 'Welke collecties hebben de meeste records?'],
        collectionsUsed: [mentioned.name],
      },
      schemaSummary: schemaSummary(collections),
    };
  }

  const counted = await Promise.all(collections.slice(0, 52).map(async collection => ({
    label: collection.name,
    value: await collectionCount(config, collection.name),
    type: collection.type,
  })));

  const top = counted.sort((a, b) => b.value - a.value).slice(0, 12);

  return {
    ok: true,
    mode: 'safe-fallback',
    needsAiKey: true,
    title: 'Grootste collecties op recordaantal',
    answerLabel: 'Records',
    visualization: 'bar',
    rows: top,
    metrics: [
      { label: 'Collecties', value: collections.length },
      { label: 'Documentcollecties', value: collections.filter(collection => collection.type === 'document').length },
      { label: 'Edgecollecties', value: collections.filter(collection => collection.type === 'edge').length },
    ],
    plan: {
      confidence: 0.5,
      explanation: 'Geen LLM-key gevonden. Als veilige fallback toon ik de grootste collecties.',
      limitations: ['Dit is nog geen semantische analyse.', 'Voor vrije vragen is een LLM-key nodig.'],
      followUps: ['Hoeveel records zitten in LEADS?', 'Welke velden zitten in LEADS?'],
      collectionsUsed: top.map(row => row.label),
    },
    schemaSummary: schemaSummary(collections),
  };
}

function parseJsonObject<T = QueryPlan>(text: string): T {
  const cleaned = text
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/```$/i, '')
    .trim();

  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start < 0 || end < start) {
    throw new Error('LLM gaf geen JSON-object terug.');
  }

  return JSON.parse(cleaned.slice(start, end + 1)) as T;
}

function validatePlan(plan: QueryPlan, collections: CollectionMeta[]): void {
  if (plan.status === 'clarify') return;
  if (!plan.aql || typeof plan.aql !== 'string') throw new Error('LLM-plan mist AQL.');
  if (plan.aql.length > 5000) throw new Error('AQL is te lang voor deze POC.');
  if (FORBIDDEN_AQL.test(plan.aql)) throw new Error('AQL bevat een niet-toegestane schrijf- of beheeractie.');

  const knownCollections = new Set(collections.map(collection => collection.name));
  const used = collectionsUsedByQuery(plan.aql, collections);
  for (const collection of used) {
    if (!knownCollections.has(collection)) throw new Error(`Onbekende collectie in AQL: ${collection}`);
  }
}

function collectionsUsedByQuery(aql: string, collections: CollectionMeta[]): string[] {
  const used = new Set<string>();
  for (const collection of collections) {
    const escaped = collection.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (new RegExp(`\\b${escaped}\\b`).test(aql)) used.add(collection.name);
  }
  return Array.from(used);
}

async function createLlmPlan(
  env: Record<string, string>,
  question: string,
  collections: CollectionMeta[],
  useProfile = true,
  domainContext = '',
): Promise<QueryPlan | null> {
  const openAiKey = clean(env.OPENAI_API_KEY);
  if (openAiKey) {
    return createOpenAiPlan(env, openAiKey, question, collections, useProfile ? profileCache : null, domainContext);
  }
  return null;
}

function normalizeQuestionText(value: string): string {
  return value
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

interface ParsedPeriod {
  label: string;
  startIso: string;
  endIso: string;
  assumedCurrentYear: boolean;
}

const DUTCH_MONTHS: Record<string, number> = {
  januari: 1,
  jan: 1,
  februari: 2,
  feb: 2,
  maart: 3,
  mrt: 3,
  april: 4,
  apr: 4,
  mei: 5,
  juni: 6,
  jun: 6,
  juli: 7,
  jul: 7,
  augustus: 8,
  aug: 8,
  september: 9,
  sep: 9,
  sept: 9,
  oktober: 10,
  okt: 10,
  november: 11,
  nov: 11,
  december: 12,
  dec: 12,
};

function isoMonthStart(year: number, month: number): string {
  return `${year}-${String(month).padStart(2, '0')}-01T00:00:00.000Z`;
}

function monthRangeEnd(year: number, month: number): { year: number; month: number } {
  return month === 12 ? { year: year + 1, month: 1 } : { year, month: month + 1 };
}

function parseDutchPeriod(question: string): ParsedPeriod | null {
  const normalized = normalizeQuestionText(question).replace(/[.,;:()]/g, ' ');
  const yearMatch = normalized.match(/\b(20\d{2})\b/);
  const baseYear = yearMatch ? Number(yearMatch[1]) : new Date().getFullYear();
  const assumedCurrentYear = !yearMatch;
  const periodMarker = normalized.lastIndexOf('periode');
  const periodText = periodMarker >= 0 ? normalized.slice(periodMarker) : normalized;

  const monthMatches = Array.from(periodText.matchAll(
    /\b(januari|jan|februari|feb|maart|mrt|april|apr|mei|juni|jun|juli|jul|augustus|aug|september|sept|sep|oktober|okt|november|nov|december|dec)\b/g,
  ));

  if (!monthMatches.length) {
    if (yearMatch || /\bdit jaar\b/.test(normalized)) {
      return {
        label: `${baseYear}`,
        startIso: isoMonthStart(baseYear, 1),
        endIso: isoMonthStart(baseYear + 1, 1),
        assumedCurrentYear,
      };
    }

    if (/\bvorig jaar\b/.test(normalized)) {
      const previousYear = new Date().getFullYear() - 1;
      return {
        label: `${previousYear}`,
        startIso: isoMonthStart(previousYear, 1),
        endIso: isoMonthStart(previousYear + 1, 1),
        assumedCurrentYear: false,
      };
    }

    return null;
  }

  const firstMonthName = monthMatches[0][1];
  const lastMonthName = monthMatches[monthMatches.length - 1][1];
  const startMonth = DUTCH_MONTHS[firstMonthName];
  const endMonthInclusive = DUTCH_MONTHS[lastMonthName];
  if (!startMonth || !endMonthInclusive) return null;

  const endYearForRange = endMonthInclusive < startMonth ? baseYear + 1 : baseYear;
  const end = monthRangeEnd(endYearForRange, endMonthInclusive);
  const label = startMonth === endMonthInclusive
    ? `${firstMonthName} ${baseYear}`
    : `${firstMonthName}-${lastMonthName} ${baseYear}`;

  return {
    label,
    startIso: isoMonthStart(baseYear, startMonth),
    endIso: isoMonthStart(end.year, end.month),
    assumedCurrentYear,
  };
}

function isSupplierServiceDossierQuestion(question: string): boolean {
  const normalized = normalizeQuestionText(question);
  if (normalized.includes('nieuwe vervolgvraag:') || normalized.startsWith('vervolgvraag op')) return false;

  return (
    normalized.includes('leverancier') &&
    normalized.includes('shortlist') &&
    normalized.includes('longlist') &&
    normalized.includes('dossier')
  );
}

function isSupplierClickDisplayQuestion(question: string): boolean {
  const normalized = normalizeQuestionText(question);
  if (normalized.includes('nieuwe vervolgvraag:') || normalized.startsWith('vervolgvraag op')) return false;

  const hasSupplier = /leverancier|supplier|softwareleverancier/.test(normalized);
  const hasProfileClicks = /profielclick|profiel click|profile click|profileclick|clicks? op.*profiel|kliks? op.*profiel/.test(normalized);
  const hasDisplays = /lijstweergav|lijst weergav|weergaven in lijst|overzichtslijst|views?\b|vertoning|display/.test(normalized);

  return hasSupplier && hasProfileClicks && hasDisplays;
}

function isDossierSituationQuestion(question: string): boolean {
  const normalized = normalizeQuestionText(question);
  const hasExplicitFields =
    normalized.includes('dossier.situation.current') ||
    normalized.includes('dossier.situation.new') ||
    normalized.includes('situation.current') ||
    normalized.includes('situation.new');
  const hasSituationTerms =
    /huidige situatie|as-is|asis|bestaande situatie/.test(normalized) ||
    /gewenste situatie|nieuwe situatie|to-be|tobe|wenssituatie/.test(normalized);
  const hasDossierContext = /dossier|aanvrager|aanvraag|softwarezoekende|zoekende partij/.test(normalized);

  return hasExplicitFields || (hasSituationTerms && hasDossierContext);
}

function wantsActiveSelectionFilter(question: string): boolean {
  const normalized = normalizeQuestionText(question);
  const asksAllOrHistory = /\balle\b|historie|historisch|archief|afgerond|gewonnen|verloren|won\b|lost\b/.test(normalized);
  if (asksAllOrHistory) return false;

  return /selectie|lopende|openstaande|open dossiers|actuele|actieve|nog lopend|in behandeling|kandidaten/.test(normalized);
}

function wantsSupplierStatusSelectionFilter(question: string): boolean {
  const normalized = normalizeQuestionText(question);
  const hasSupplierContext = /leverancier|leveranciers|gekoppeld|match|matches/.test(normalized);
  const hasAllowedStatusContext =
    /reserverd|reserved|reserve|gereserveerd|definitive|defintive|definitief/.test(normalized);
  const hasTerminalExclusionContext =
    /won\b|lost\b|deliverd|delivered|gewonnen|verloren|geleverd/.test(normalized);
  const hasNoSupplierContext =
    /geen leveranciers|geen leverancier|zonder leveranciers|zonder leverancier|helemaal geen/.test(normalized);

  return hasSupplierContext && (hasAllowedStatusContext || hasTerminalExclusionContext || hasNoSupplierContext);
}

function requiresBothSituationFields(question: string): boolean {
  const normalized = normalizeQuestionText(question);
  const asksCurrentSituation =
    /huidige situatie|as-is|asis|bestaande situatie|situation\.current/.test(normalized) ||
    (normalized.includes('huidige') && normalized.includes('situatie'));
  const asksDesiredSituation =
    /gewenste situatie|nieuwe situatie|wenssituatie|to-be|tobe|situation\.new/.test(normalized) ||
    ((normalized.includes('gewenste') || normalized.includes('nieuwe') || normalized.includes('wens')) && normalized.includes('situatie'));

  return asksCurrentSituation && asksDesiredSituation && /\ben\b|zowel|beide/.test(normalized);
}

function dossierSituationPlan(question: string): QueryPlan | null {
  if (!isDossierSituationQuestion(question)) return null;

  const normalized = normalizeQuestionText(question);
  const userProvidedExactFields =
    normalized.includes('dossier.situation.current') ||
    normalized.includes('dossier.situation.new') ||
    normalized.includes('situation.current') ||
    normalized.includes('situation.new');
  const strictSupplierStatusSelection = wantsSupplierStatusSelectionFilter(question);
  const activeSelectionOnly = wantsActiveSelectionFilter(question) || strictSupplierStatusSelection;
  const requireBothSituations = requiresBothSituationFields(question);
  const dossierResultLimit = 1000;

  return {
    status: 'query',
    title: strictSupplierStatusSelection
      ? 'Dossiers zonder terminale leverancierstatus'
      : activeSelectionOnly
      ? 'Actieve selecties: huidige en gewenste situatie'
      : 'Aanvragersdossiers: huidige en gewenste situatie',
    answerLabel: 'Dossierinhoud',
    visualization: 'table',
    bindVars: {},
    confidence: activeSelectionOnly ? 0.88 : (userProvidedExactFields ? 0.96 : 0.9),
    explanation: [
      'Vaste NKC-definitie gebruikt: huidige situatie staat in dossier.situation.current en gewenste situatie in dossier.situation.new.',
      'Aanvragers worden via de DOSSIERS-relatie aan het dossier gekoppeld.',
      requireBothSituations
        ? 'Omdat om huidige én gewenste situatie wordt gevraagd, moeten beide velden gevuld zijn.'
        : '',
      strictSupplierStatusSelection
        ? 'Gekoppelde leveranciers worden beoordeeld via MATCHES vanaf de aanvrager: alleen geen leveranciers of uitsluitend reserved/definitive zonder won/lost/delivered komt door de filter.'
        : '',
      activeSelectionOnly
        ? 'Omdat om een selectie/actueel overzicht wordt gevraagd, worden dossiers met terminale leverancierstatussen uitgesloten.'
        : '',
      userProvidedExactFields
        ? 'De gebruiker gaf de exacte veldpaden mee; daarom wordt de data opgehaald, ook als aanvullende businesscontext beperkt is.'
        : '',
    ].filter(Boolean).join(' '),
    limitations: [
      'Dit zijn inhoudelijke dossier-tekstvelden en kunnen gevoelige bedrijfsinformatie bevatten.',
      `Er worden maximaal ${dossierResultLimit} dossiers getoond.`,
      'Als een dossier meerdere gekoppelde aanvragers heeft, wordt de eerste gevonden aanvrager als label gebruikt.',
      'Er wordt geen conclusie getrokken over kwaliteit, urgentie of passendheid; alleen de geregistreerde dossierinhoud wordt getoond.',
      strictSupplierStatusSelection
        ? 'Terminale leverancierstatus betekent hier: result/status/rating won, lost of delivered. Alleen reserved/reserve/definitive telt als toegestane open leverancierstatus.'
        : '',
      activeSelectionOnly
        ? 'Actieve selectie is benaderd via MATCHES vanaf de aanvrager: dossiers met won, lost of delivered in result/status/rating worden uitgesloten.'
        : '',
      userProvidedExactFields
        ? 'De exacte velden zijn door de gebruiker opgegeven; de tool controleert alleen dat ze als dossierinhoud worden opgehaald en presenteert dit met voorzichtigheid.'
        : '',
    ].filter(Boolean),
    followUps: [
      'Toon alleen dossiers met zowel huidige als gewenste situatie',
      'Vat deze tekstvelden samen per branche',
      'Toon ook requirements per dossier',
      'Toon de bronlogica',
    ],
    aql: `
WITH organisation

FOR d IN dossier
  LET huidigeSituatie = d.situation.current
  LET gewensteSituatie = d.situation.new
  ${requireBothSituations ? `
  FILTER huidigeSituatie != null AND TRIM(TO_STRING(huidigeSituatie)) != ""
  FILTER gewensteSituatie != null AND TRIM(TO_STRING(gewensteSituatie)) != ""` : `
  FILTER (huidigeSituatie != null AND TRIM(TO_STRING(huidigeSituatie)) != "")
     OR (gewensteSituatie != null AND TRIM(TO_STRING(gewensteSituatie)) != "")`}

  LET aanvragers = (
    FOR applicant IN INBOUND d DOSSIERS
      LET applicantName = FIRST(
        FOR value IN [applicant.name, applicant.full_name, applicant.title]
          FILTER value != null AND TRIM(TO_STRING(value)) != ""
          RETURN TO_STRING(value)
      )
      RETURN { id: applicant._id, naam: applicantName }
  )
  LET aanvrager = FIRST(aanvragers)
  ${activeSelectionOnly ? `
  LET applicantIds = aanvragers[*].id
  FILTER LENGTH(applicantIds) > 0
  LET matchSignals = (
    FOR applicantId IN applicantIds
      FOR m IN MATCHES
        FILTER m._from == applicantId
        LET statusNorm = LOWER(TRIM(TO_STRING(m.status)))
        LET resultNorm = LOWER(TRIM(TO_STRING(m.result)))
        LET ratingNorm = LOWER(TRIM(TO_STRING(m.rating)))
        LET statusCurrentNorm = LOWER(TRIM(TO_STRING(m.status_current)))
        LET statusDeliveredNorm = LOWER(TRIM(TO_STRING(m.status_delivered)))
        LET allowedOpenStatuses = ["reserved", "reserve", "reserverd", "gereserveerd", "definitive", "defintive", "definitief"]
        LET terminalStatuses = ["won", "lost", "delivered", "deliverd", "gewonnen", "verloren", "geleverd"]
        LET isTerminal = resultNorm IN terminalStatuses
          OR statusNorm IN terminalStatuses
          OR ratingNorm IN terminalStatuses
          OR statusCurrentNorm IN terminalStatuses
          OR statusDeliveredNorm IN terminalStatuses
        LET isAllowedOpenStatus = statusNorm IN allowedOpenStatuses
          OR ratingNorm IN allowedOpenStatuses
          OR resultNorm IN allowedOpenStatuses
          OR statusCurrentNorm IN allowedOpenStatuses
        RETURN {
          supplier: DOCUMENT(m._to).name,
          result: resultNorm,
          status: statusNorm,
          rating: ratingNorm,
          isTerminal,
          isAllowedOpenStatus
        }
  )
  LET terminalSignals = LENGTH(matchSignals[* FILTER CURRENT.isTerminal RETURN 1])
  LET disallowedOpenStatusSignals = LENGTH(matchSignals[* FILTER !CURRENT.isTerminal AND !CURRENT.isAllowedOpenStatus RETURN 1])
  FILTER terminalSignals == 0
  ${strictSupplierStatusSelection ? `FILTER LENGTH(matchSignals) == 0 OR disallowedOpenStatusSignals == 0` : ''}` : ''}
  LET dossierLabel = FIRST(
    FOR value IN [d.number, d._key]
      FILTER value != null AND TRIM(TO_STRING(value)) != ""
      RETURN TO_STRING(value)
  )

  SORT d.date DESC
  LIMIT ${dossierResultLimit}
  RETURN {
    dossier: dossierLabel,
    aanvrager: aanvrager != null ? aanvrager.naam : null,
    huidige_situatie: huidigeSituatie,
    gewenste_situatie: gewensteSituatie,
    ${strictSupplierStatusSelection ? `gekoppelde_leveranciers: matchSignals[* RETURN CONCAT_SEPARATOR(" ", CURRENT.supplier, CONCAT("(", CURRENT.status, "/", CURRENT.result, "/", CURRENT.rating, ")"))],` : ''}
    software: d.software,
    datum: d.date
  }
`,
  };
}

function supplierClickDisplayPlan(question: string): QueryPlan | null {
  if (!isSupplierClickDisplayQuestion(question)) return null;

  const period = parseDutchPeriod(question) || {
    label: `${new Date().getFullYear()}`,
    startIso: `${new Date().getFullYear()}-01-01T00:00:00.000Z`,
    endIso: `${new Date().getFullYear() + 1}-01-01T00:00:00.000Z`,
    assumedCurrentYear: true,
  };

  return {
    status: 'query',
    title: `Unieke lijstweergaves en profielclicks per leverancier - ${period.label}`,
    answerLabel: 'Leveranciersinteractie',
    visualization: 'table',
    bindVars: {},
    confidence: 1,
    explanation: [
      'Vaste NKC-definitie gebruikt: CLICKS.type == "profile" telt profielclicks en CLICKS.type == "display" telt lijstweergaves/views.',
      'Voor directie-overzichten worden unieke bezoekers voorlopig als primaire metric gebruikt, omdat ruwe eventcounts en unieke tellingen nu gelijk lijken te lopen.',
      'Leveranciers zijn beperkt tot NKC-suppliers via de SUPPLIERS-relatie vanaf space/nkc.',
      `Periode geinterpreteerd als ${period.startIso.slice(0, 10)} t/m ${period.endIso.slice(0, 10)} exclusief.`,
      period.assumedCurrentYear ? 'Omdat geen jaar genoemd is, is het huidige jaar gebruikt.' : '',
    ].filter(Boolean).join(' '),
    limitations: [
      'Een display is een lijstweergave/view, geen click.',
      'Een profile-event is een profielclick, geen lijstweergave.',
      'Alleen leveranciers met minimaal een unieke profielclick of unieke lijstweergave in de periode worden getoond.',
      'Ruwe eventcounts worden voorlopig niet standaard getoond om dubbele metrics te vermijden.',
      'Unieke bezoekers zijn gededupliceerd op CLICKS._from voor visitor-id’s.',
    ],
    followUps: [
      'Maak hiervan een staafdiagram',
      'Toon alleen de top 10',
      'Sorteer op unieke lijstweergaves',
      'Sorteer op unieke profielclicks',
      'Toon de bronlogica',
    ],
    aql: `
LET start = DATE_TIMESTAMP("${period.startIso}")
LET end = DATE_TIMESTAMP("${period.endIso}")

FOR e IN CLICKS
  FILTER e.type IN ["profile", "display"]
  LET eventRaw = e.date != null ? e.date : e._created
  LET eventTs = IS_NUMBER(eventRaw)
    ? eventRaw
    : (IS_STRING(eventRaw) AND LENGTH(TRIM(eventRaw)) > 0 ? DATE_TIMESTAMP(eventRaw) : null)
  FILTER eventTs != null AND eventTs >= start AND eventTs < end

  LET supplier = DOCUMENT(e._to)
  FILTER supplier != null AND supplier.type == "supplier"
  LET isNkcSupplier = LENGTH(
    FOR supplierEdge IN SUPPLIERS
      FILTER supplierEdge._from == "space/nkc" AND supplierEdge._to == supplier._id
      LIMIT 1
      RETURN 1
  ) > 0
  FILTER isNkcSupplier
  LET supplierName = FIRST(
    FOR value IN [supplier.name, supplier.full_name]
      FILTER value != null AND TRIM(TO_STRING(value)) != ""
      RETURN TO_STRING(value)
  )
  FILTER supplierName != null AND supplierName != ""

  COLLECT supplierId = supplier._id, leverancier = supplierName INTO grouped = {
    clickType: e.type,
    visitorId: STARTS_WITH(e._from, "visitors/") ? e._from : null
  }

  LET profileVisitors = UNIQUE(
    grouped[* FILTER CURRENT.clickType == "profile" AND CURRENT.visitorId != null RETURN CURRENT.visitorId]
  )
  LET displayVisitors = UNIQUE(
    grouped[* FILTER CURRENT.clickType == "display" AND CURRENT.visitorId != null RETURN CURRENT.visitorId]
  )

  SORT LENGTH(displayVisitors) DESC,
       LENGTH(profileVisitors) DESC,
       leverancier ASC

  RETURN {
    leverancier,
    supplierId,
    unieke_lijstweergaves: LENGTH(displayVisitors),
    unieke_profielclicks: LENGTH(profileVisitors)
  }
`,
  };
}

function supplierServiceDossierPlan(question: string): QueryPlan | null {
  if (!isSupplierServiceDossierQuestion(question)) return null;

  const period = parseDutchPeriod(question) || {
    label: '2026',
    startIso: '2026-01-01T00:00:00.000Z',
    endIso: '2027-01-01T00:00:00.000Z',
    assumedCurrentYear: false,
  };

  return {
    status: 'query',
    title: `Leveranciers: shortlist- en longlistdossiers - ${period.label}`,
    answerLabel: 'Dossiers per leverancier',
    visualization: 'table',
    bindVars: {},
    confidence: 1,
    explanation: [
      'Vaste NKC-definitie gebruikt: shortlist service is customer_type/customer_typ == "nkc" en longlist service is "own" op de zoekende organisatie.',
      'Aangeboden/geleverd komt uit de matchhistorie; dossiers worden via DOSSIERS aan de zoekende organisatie gekoppeld.',
      'Leveranciers zijn beperkt tot NKC-suppliers via de SUPPLIERS-relatie vanaf space/nkc.',
      `Periode geinterpreteerd als ${period.startIso.slice(0, 10)} t/m ${period.endIso.slice(0, 10)} exclusief.`,
      period.assumedCurrentYear ? 'Omdat geen jaar genoemd is, is het huidige jaar gebruikt.' : '',
    ].filter(Boolean).join(' '),
    limitations: [
      'MATCHES heeft geen direct dossier-id; de koppeling naar dossiers loopt via MATCHES._from -> DOSSIERS._from.',
      'MATCHES.result is niet gebruikt als primaire shortlist/longlist-definitie.',
      'Aantallen zijn unieke dossiers per leverancier per categorie, geen conclusies over omzet of conversie.',
    ],
    followUps: [
      'Toon alleen de top 10',
      'Sorteer op geleverde shortlist dossiers',
      'Toon de bronlogica',
    ],
    aql: `
LET start = DATE_TIMESTAMP("${period.startIso}")
LET end = DATE_TIMESTAMP("${period.endIso}")

FOR m IN MATCHES
  LET supplier = DOCUMENT(m._to)
  FILTER supplier != null AND supplier.type == "supplier"
  LET isNkcSupplier = LENGTH(
    FOR supplierEdge IN SUPPLIERS
      FILTER supplierEdge._from == "space/nkc" AND supplierEdge._to == supplier._id
      LIMIT 1
      RETURN 1
  ) > 0
  FILTER isNkcSupplier
  LET customer = DOCUMENT(m._from)
  FILTER customer != null
  LET customerTypeRaw = FIRST(
    FOR value IN [customer.customer_type, customer.customer_typ]
      FILTER value != null AND TRIM(TO_STRING(value)) != ""
      RETURN value
  )
  LET customerType = LOWER(TO_STRING(customerTypeRaw))
  FILTER customerType IN ["nkc", "own"]

  LET offeredTs = IS_NUMBER(m.status_offered)
    ? m.status_offered
    : (IS_STRING(m.status_offered) AND LENGTH(TRIM(m.status_offered)) > 0 ? DATE_TIMESTAMP(m.status_offered) : null)
  LET deliveredRaw = HAS(m, "status_delivered") ? m.status_delivered : m.delivered
  LET deliveredTs = IS_NUMBER(deliveredRaw)
    ? deliveredRaw
    : (IS_STRING(deliveredRaw) AND LENGTH(TRIM(deliveredRaw)) > 0 ? DATE_TIMESTAMP(deliveredRaw) : null)
  LET createdTs = IS_NUMBER(m._created)
    ? m._created
    : (IS_STRING(m._created) AND LENGTH(TRIM(m._created)) > 0 ? DATE_TIMESTAMP(m._created) : null)
  LET statusNorm = LOWER(TO_STRING(m.status))
  LET isOfferedInPeriod = (offeredTs != null AND offeredTs >= start AND offeredTs < end)
    OR (statusNorm == "offered" AND createdTs != null AND createdTs >= start AND createdTs < end)
  LET isDeliveredInPeriod = (deliveredTs != null AND deliveredTs >= start AND deliveredTs < end)
    OR (statusNorm == "delivered" AND createdTs != null AND createdTs >= start AND createdTs < end)
  FILTER isOfferedInPeriod OR isDeliveredInPeriod

  FOR de IN DOSSIERS
    FILTER de._from == m._from
    LET d = DOCUMENT(de._to)
    FILTER d != null
    LET supplierName = FIRST(
      FOR value IN [supplier.name, supplier.full_name]
        FILTER value != null AND TRIM(TO_STRING(value)) != ""
        RETURN TO_STRING(value)
    )
    FILTER supplierName != null AND supplierName != ""

    COLLECT supplierId = supplier._id, leverancier = supplierName INTO grouped = {
      dossierId: d._id,
      customerType,
      isOfferedInPeriod,
      isDeliveredInPeriod
    }

    LET offeredShortlistDossiers = UNIQUE(
      grouped[* FILTER CURRENT.isOfferedInPeriod AND CURRENT.customerType == "nkc" RETURN CURRENT.dossierId]
    )
    LET deliveredShortlistDossiers = UNIQUE(
      grouped[* FILTER CURRENT.isDeliveredInPeriod AND CURRENT.customerType == "nkc" RETURN CURRENT.dossierId]
    )
    LET offeredLonglistDossiers = UNIQUE(
      grouped[* FILTER CURRENT.isOfferedInPeriod AND CURRENT.customerType == "own" RETURN CURRENT.dossierId]
    )

    FILTER LENGTH(offeredShortlistDossiers) > 0
       OR LENGTH(deliveredShortlistDossiers) > 0
       OR LENGTH(offeredLonglistDossiers) > 0

    SORT LENGTH(deliveredShortlistDossiers) DESC,
         LENGTH(offeredShortlistDossiers) DESC,
         LENGTH(offeredLonglistDossiers) DESC,
         leverancier ASC

    RETURN {
      leverancier,
      supplierId,
      aangeboden_shortlist_dossiers: LENGTH(offeredShortlistDossiers),
      geleverde_shortlist_dossiers: LENGTH(deliveredShortlistDossiers),
      aangeboden_longlist_dossiers: LENGTH(offeredLonglistDossiers)
    }
`,
  };
}

function queryPlanJsonSchema(): Record<string, unknown> {
  return {
    type: 'object',
    additionalProperties: false,
    required: [
      'status',
      'title',
      'answerLabel',
      'visualization',
      'aql',
      'bindVars',
      'confidence',
      'explanation',
      'limitations',
      'followUps',
    ],
    properties: {
      status: { type: 'string', enum: ['query', 'clarify'] },
      title: { type: 'string' },
      answerLabel: { type: 'string' },
      visualization: { type: 'string', enum: ['metric', 'bar', 'table'] },
      aql: { type: 'string' },
      bindVars: { type: 'object', additionalProperties: true },
      confidence: { type: 'number', minimum: 0, maximum: 1 },
      explanation: { type: 'string' },
      limitations: { type: 'array', items: { type: 'string' } },
      followUps: { type: 'array', items: { type: 'string' } },
    },
  };
}

function llmSystemPrompt(hasProfile: boolean, hasDomainContext: boolean): string {
  return [
    'Je bent een voorzichtige BI-queryplanner voor een gevoelige ArangoDB.',
    'Je krijgt alleen collectienamen, edge/documenttypes en veldpaden, geen veldwaarden.',
    hasDomainContext
      ? 'Je krijgt ook NKC-domeincontext over softwarezoekende partijen, softwareleveranciers, dossiers, matches, longlists, shortlists, views en clicks.'
      : 'Er is geen aanvullende NKC-domeincontext beschikbaar.',
    hasProfile
      ? 'Je krijgt daarnaast businessContext uit de profiler: gemaskeerde voorbeelden, veldstatistieken, edge-routes en voorzichtige businesshypotheses.'
      : 'Er is nog geen profiler-businessContext beschikbaar, dus wees extra terughoudend met businessbetekenis.',
    'Maak alleen read-only AQL. Nooit INSERT, UPDATE, REPLACE, REMOVE, UPSERT of beheeracties.',
    'Gebruik alleen collecties en velden uit het schema of uit expliciet bevestigde NKC-domeincontext.',
    'Als de gebruiker letterlijk een collectie of veldpad noemt dat in het schema staat, mag je dat veld gebruiken ook als de businessbetekenis niet volledig in NKC-context bevestigd is; geef dan een lagere confidence en benoem in limitations dat de betekenis door de gebruiker is aangeleverd of minder hard bevestigd is.',
    'Weiger niet puur omdat businesslogica ontbreekt wanneer de gebruiker bestaande veldnamen expliciet noemt en een read-only overzicht mogelijk is.',
    'Als de domeincontext een "Hoogste prioriteit" of bevestigd AQL-recept bevat, volg die route boven profilerhypotheses of algemene shortlist/longlist-logica.',
    'Gebruik domeincontext alleen om de juiste collecties, velden en definities te kiezen; gebruik het nooit als bron voor cijfers.',
    'Voor leveranciers in zichtbare output: gebruik altijd `supplier.name` of `organisation.name`; toon geen `_key`, numerieke id of `organisation/...` als label wanneer een naamveld beschikbaar is.',
    'Zichtbare output moet vlak en direct leesbaar zijn: geef geen geneste arrays, objecten, JSON-blobs of dossierrecords terug als tabelkolom.',
    'Als je details nodig hebt, splits ze op in vlakke velden zoals `aantal_dossiers`, `dossier_namen`, `aanvrager_namen` of `leverancier`; gebruik technische ids alleen als verborgen bronvelden wanneer de gebruiker daar expliciet om vraagt.',
    'Bij dossieroverzichten: koppel dossier-id waar mogelijk aan de aanvrager/organisatie via DOSSIERS en toon de naam van de aanvrager of een leesbaar dossierlabel, niet het ruwe dossierobject.',
    'Gebruik profilerhypotheses alleen als ondersteuning; zet onzekerheden in limitations.',
    'Als de vraag semantisch niet betrouwbaar te beantwoorden is, geef status "clarify".',
    'Bij status "clarify" moet aql een lege string zijn en bindVars een leeg object.',
    'Geef geen conclusies. Presenteer alleen data en beperkingen.',
    'Return uitsluitend JSON met deze vorm:',
    '{"status":"query|clarify","title":"kort","answerLabel":"label","visualization":"metric|bar|table","aql":"...","bindVars":{},"confidence":0.0,"explanation":"...","limitations":["..."],"followUps":["..."]}',
  ].join('\n');
}

function llmUserPrompt(
  question: string,
  collections: CollectionMeta[],
  profile?: BusinessProfile | null,
  domainContext = '',
): string {
  return JSON.stringify({
    question,
    maxRows: MAX_ROWS,
    schema: schemaForPrompt(collections),
    domainContext,
    businessContext: profile ? queryProfileForPrompt(question, profile) : null,
  });
}

function extractOpenAiText(body: unknown): string {
  const response = body as {
    output_text?: string;
    output?: Array<{
      content?: Array<{
        type?: string;
        text?: string;
      }>;
    }>;
  };

  if (typeof response.output_text === 'string') return response.output_text;

  return (response.output || [])
    .flatMap(output => output.content || [])
    .filter(content => typeof content.text === 'string')
    .map(content => content.text)
    .join('\n');
}

async function createOpenAiPlan(
  env: Record<string, string>,
  apiKey: string,
  question: string,
  collections: CollectionMeta[],
  profile?: BusinessProfile | null,
  domainContext = '',
): Promise<QueryPlan> {
  const model = clean(env.OPENAI_MODEL) || 'gpt-5.5';

  const response = await fetch('https://api.openai.com/v1/responses', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${apiKey}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      model,
      input: [
        { role: 'system', content: llmSystemPrompt(Boolean(profile), Boolean(domainContext)) },
        { role: 'user', content: llmUserPrompt(question, collections, profile, domainContext) },
      ],
      text: {
        format: {
          type: 'json_schema',
          name: 'bi_query_plan',
          strict: false,
          schema: queryPlanJsonSchema(),
        },
      },
    }),
  });

  const body = await readJson(response);
  if (!response.ok) {
    const maybeError = body as { error?: { message?: string }; message?: string };
    throw new Error(maybeError.error?.message || maybeError.message || `OpenAI gaf HTTP ${response.status}`);
  }

  const text = extractOpenAiText(body);
  if (!text) throw new Error('OpenAI gaf geen tekst terug voor het queryplan.');

  return parseJsonObject<QueryPlan>(text);
}

function normalizeRows(rows: unknown[]): RowLike[] {
  return rows.slice(0, MAX_ROWS).map(row => {
    if (typeof row === 'number' || typeof row === 'string') return { label: 'Resultaat', value: row };
    return row && typeof row === 'object' && !Array.isArray(row) ? row as RowLike : { value: row };
  });
}

type RowLike = Record<string, unknown>;

function technicalSupplierLabel(value: unknown): boolean {
  if (value === null || typeof value === 'undefined') return true;
  const text = String(value).trim();
  if (!text) return true;
  if (/^organisation\//i.test(text)) return true;
  if (/^[a-z0-9_-]{12,}$/i.test(text) && !/\s/.test(text)) return true;
  if (/^\d+$/.test(text)) return true;
  return false;
}

function supplierIdFromRow(row: RowLike): string | null {
  const candidates = [
    row.supplierId,
    row.supplier_id,
    row.leverancierId,
    row.leverancier_id,
    row._supplier,
  ];

  for (const candidate of candidates) {
    if (typeof candidate !== 'string') continue;
    const text = candidate.trim();
    if (!text) continue;
    return text.startsWith('organisation/') ? text : `organisation/${text}`;
  }

  return null;
}

async function hydrateSupplierNames(config: ArangoConfig, rows: RowLike[]): Promise<RowLike[]> {
  const supplierIds = Array.from(new Set(rows.map(supplierIdFromRow).filter(Boolean))) as string[];
  if (!supplierIds.length) return rows;

  const suppliers = await runAql<{ id: string; name: string }>(
    config,
    `
      FOR id IN @ids
        LET supplier = DOCUMENT(id)
        FILTER supplier != null
        FILTER supplier.type == "supplier"
        LET name = FIRST(
          FOR value IN [supplier.name, supplier.full_name]
            FILTER value != null AND TRIM(TO_STRING(value)) != ""
            RETURN TO_STRING(value)
        )
        FILTER name != null AND name != ""
        RETURN { id, name }
    `,
    { ids: supplierIds },
  );

  const namesById = new Map(suppliers.map(supplier => [supplier.id, supplier.name]));

  return rows.map(row => {
    const supplierId = supplierIdFromRow(row);
    const supplierName = supplierId ? namesById.get(supplierId) : undefined;
    if (!supplierName) return row;

    return {
      ...row,
      leverancier: technicalSupplierLabel(row.leverancier) ? supplierName : row.leverancier,
    };
  });
}

function isRecordLike(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function dossierIdFromUnknown(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (!text) return null;
  return text.startsWith('dossier/') ? text : null;
}

function dossierIdFromRecord(value: Record<string, unknown>): string | null {
  const candidates = [
    value.dossier_id,
    value.dossierId,
    value.dossier,
    value._dossier,
    value._id,
    value.id,
  ];

  for (const candidate of candidates) {
    const id = dossierIdFromUnknown(candidate);
    if (id) return id;
  }

  return null;
}

function collectDossierIds(value: unknown, ids: Set<string>, depth = 0): void {
  if (depth > 6 || value === null || typeof value === 'undefined') return;

  const directId = dossierIdFromUnknown(value);
  if (directId) {
    ids.add(directId);
    return;
  }

  if (Array.isArray(value)) {
    for (const item of value) collectDossierIds(item, ids, depth + 1);
    return;
  }

  if (!isRecordLike(value)) return;

  const recordId = dossierIdFromRecord(value);
  if (recordId) ids.add(recordId);

  for (const nestedValue of Object.values(value)) {
    collectDossierIds(nestedValue, ids, depth + 1);
  }
}

function enrichDossierLabels(value: unknown, labelsById: Map<string, string>, depth = 0): unknown {
  if (depth > 6 || value === null || typeof value === 'undefined') return value;

  if (Array.isArray(value)) {
    return value.map(item => enrichDossierLabels(item, labelsById, depth + 1));
  }

  if (!isRecordLike(value)) return value;

  const enriched: Record<string, unknown> = {};
  for (const [key, nestedValue] of Object.entries(value)) {
    enriched[key] = enrichDossierLabels(nestedValue, labelsById, depth + 1);
  }

  const dossierId = dossierIdFromRecord(value);
  const label = dossierId ? labelsById.get(dossierId) : undefined;
  if (label && typeof enriched.dossier_naam === 'undefined' && typeof enriched.dossier_label === 'undefined') {
    enriched.dossier_naam = label;
  }

  return enriched;
}

async function hydrateDossierLabels(config: ArangoConfig, rows: RowLike[]): Promise<RowLike[]> {
  const ids = new Set<string>();
  for (const row of rows) collectDossierIds(row, ids);
  const dossierIds = Array.from(ids);
  if (!dossierIds.length) return rows;

  try {
    const labels = await runAql<{ id: string; label: string }>(
      config,
      `
        FOR id IN @ids
          LET dossier = DOCUMENT(id)
          FILTER dossier != null
          LET directLabel = FIRST(
            FOR value IN [
              dossier.name,
              dossier.title,
              dossier.label,
              dossier.subject,
              dossier.organisation_name,
              dossier.organization_name,
              dossier.company_name,
              dossier.company
            ]
              FILTER value != null AND TRIM(TO_STRING(value)) != ""
              RETURN TO_STRING(value)
          )
          LET applicantLabel = FIRST(
            FOR edge IN DOSSIERS
              FILTER edge._to == id
              LET applicant = DOCUMENT(edge._from)
              FILTER applicant != null
              LET name = FIRST(
                FOR value IN [
                  applicant.name,
                  applicant.full_name,
                  applicant.title,
                  applicant.label,
                  applicant.organisation_name,
                  applicant.organization_name,
                  applicant.company_name,
                  applicant.company
                ]
                  FILTER value != null AND TRIM(TO_STRING(value)) != ""
                  RETURN TO_STRING(value)
              )
              FILTER name != null AND name != ""
              RETURN name
          )
          LET label = FIRST(
            FOR value IN [applicantLabel, directLabel]
              FILTER value != null AND TRIM(TO_STRING(value)) != ""
              RETURN TO_STRING(value)
          )
          RETURN {
            id,
            label: label != null ? label : CONCAT("Dossier ", LAST(SPLIT(id, "/")))
          }
      `,
      { ids: dossierIds },
    );

    const labelsById = new Map(labels.map(item => [item.id, item.label]));
    if (!labelsById.size) return rows;

    return rows.map(row => enrichDossierLabels(row, labelsById) as RowLike);
  } catch {
    return rows;
  }
}

async function answerQuestion(
  env: Record<string, string>,
  config: ArangoConfig,
  question: string,
  useProfile = true,
  domainContext = '',
): Promise<BiAskResponse> {
  const started = performance.now();
  const collections = await loadSchema(config);
  const plan =
    supplierClickDisplayPlan(question) ||
    supplierServiceDossierPlan(question) ||
    dossierSituationPlan(question) ||
    await createLlmPlan(env, question, collections, useProfile, domainContext);

  if (!plan) {
    const fallback = await fallbackAnswer(config, question, collections);
    return { ...fallback, durationMs: Math.round(performance.now() - started) };
  }

  if (plan.status === 'clarify') {
    return {
      ok: false,
      mode: 'clarify',
      title: plan.title,
      message: plan.explanation,
      plan: {
        confidence: plan.confidence,
        explanation: plan.explanation,
        limitations: plan.limitations || [],
        followUps: plan.followUps || [],
      },
      schemaSummary: schemaSummary(collections),
      durationMs: Math.round(performance.now() - started),
    };
  }

  validatePlan(plan, collections);

  const rows = await hydrateDossierLabels(config, await hydrateSupplierNames(
    config,
    normalizeRows(await runAql(config, plan.aql || '', plan.bindVars || {})),
  ));
  return {
    ok: true,
    mode: 'llm',
    title: plan.title,
    answerLabel: plan.answerLabel,
    visualization: plan.visualization,
    rows,
    metrics: rows.length === 1 && typeof (rows[0] as { value?: unknown }).value !== 'undefined'
      ? [{ label: plan.answerLabel, value: (rows[0] as { value: number | string }).value }]
      : [{ label: 'Rijen', value: rows.length }],
    plan: {
      confidence: plan.confidence,
      explanation: plan.explanation,
      limitations: plan.limitations || [],
      followUps: plan.followUps || [],
      aql: plan.aql,
      collectionsUsed: collectionsUsedByQuery(plan.aql || '', collections),
    },
    schemaSummary: schemaSummary(collections),
    durationMs: Math.round(performance.now() - started),
  };
}

function isBiAskBody(body: unknown): body is BiAskBody {
  const maybe = body as BiAskBody;
  return typeof maybe.question === 'string' && maybe.question.trim().length > 0;
}

function isSavedQueryBody(body: unknown): body is SavedQueryBody {
  const maybe = body as SavedQueryBody;
  return (
    typeof maybe.aql === 'string' &&
    maybe.aql.trim().length > 0 &&
    (!maybe.bindVars || typeof maybe.bindVars === 'object') &&
    (!maybe.visualization || ['metric', 'bar', 'table'].includes(maybe.visualization))
  );
}

function upgradedSavedClickDisplayPlan(body: SavedQueryBody): QueryPlan | null {
  const haystack = `${body.question || ''} ${body.title || ''} ${body.aql || ''}`.toLowerCase();
  const looksLikeOldClickDisplay =
    haystack.includes('clicks') &&
    haystack.includes('display') &&
    haystack.includes('profile') &&
    (haystack.includes('lijstweergaves') || haystack.includes('profielclicks') || haystack.includes('unieke_bezoekers_lijstweergaves'));

  if (!looksLikeOldClickDisplay) return null;

  const questionCandidate = [body.question, body.title].filter(Boolean).join(' ');
  return supplierClickDisplayPlan(
    isSupplierClickDisplayQuestion(questionCandidate)
      ? questionCandidate
      : 'leveranciers profielclicks en lijstweergaves',
  );
}

function upgradedSavedDossierSituationPlan(body: SavedQueryBody): QueryPlan | null {
  const haystack = `${body.question || ''} ${body.title || ''} ${body.aql || ''}`.toLowerCase();
  const looksLikeDossierSituation =
    haystack.includes('dossier') &&
    (
      (haystack.includes('situation.current') && haystack.includes('situation.new')) ||
      (haystack.includes('huidige_situatie') && haystack.includes('gewenste_situatie')) ||
      (haystack.includes('huidige situatie') && haystack.includes('gewenste situatie'))
    );

  if (!looksLikeDossierSituation) return null;

  const questionCandidate = [body.question, body.title].filter(Boolean).join(' ');
  const fallbackQuestion = [
    'Toon mij de namen van alle dossiers die een gewenste en huidige situatie hebben',
    'en of helemaal geen leveranciers gekoppeld hebben',
    'of die leveranciers gekoppeld hebben staan in de status reserved of definitive.',
    'Zodra er een leverancier op zit met won of lost of delivered mag je hem buiten de selectie houden.',
  ].join(' ');

  return dossierSituationPlan(
    isDossierSituationQuestion(questionCandidate)
      ? questionCandidate
      : fallbackQuestion,
  );
}

async function runSavedQuestion(config: ArangoConfig, body: SavedQueryBody): Promise<BiAskResponse> {
  const started = performance.now();
  const collections = await loadSchema(config);
  const savedPlan: QueryPlan = {
    status: 'query',
    title: body.title || 'Opgeslagen overzicht',
    answerLabel: body.answerLabel || 'Resultaat',
    visualization: body.visualization || 'table',
    aql: body.aql || '',
    bindVars: body.bindVars || {},
    confidence: 1,
    explanation: 'Opnieuw uitgevoerd vanuit opgeslagen gevalideerd queryplan. De LLM is overgeslagen; data is vers uit ArangoDB opgehaald.',
    limitations: ['De querylogica is opgeslagen vanuit een eerdere LLM-analyse.', 'Bij gewijzigde databetekenis moet dit overzicht opnieuw worden opgebouwd.'],
    followUps: [],
  };
  const plan =
    upgradedSavedClickDisplayPlan(body) ||
    upgradedSavedDossierSituationPlan(body) ||
    savedPlan;

  validatePlan(plan, collections);
  const rows = await hydrateDossierLabels(config, await hydrateSupplierNames(
    config,
    normalizeRows(await runAql(config, plan.aql || '', plan.bindVars || {})),
  ));

  return {
    ok: true,
    mode: 'saved',
    title: plan.title,
    answerLabel: plan.answerLabel,
    visualization: plan.visualization,
    rows,
    metrics: rows.length === 1 && typeof (rows[0] as { value?: unknown }).value !== 'undefined'
      ? [{ label: plan.answerLabel, value: (rows[0] as { value: number | string }).value }]
      : [{ label: 'Rijen', value: rows.length }],
    plan: {
      confidence: 1,
      explanation: plan.explanation,
      limitations: plan.limitations,
      followUps: [],
      aql: plan.aql,
      collectionsUsed: collectionsUsedByQuery(plan.aql || '', collections),
    },
    schemaSummary: schemaSummary(collections),
    durationMs: Math.round(performance.now() - started),
  };
}

export async function handleBiAskRequest(
  req: IncomingMessage,
  res: ServerResponse,
  env: Record<string, string>,
  root: string,
): Promise<void> {
  if (req.method !== 'POST') {
    json(res, 405, { ok: false, mode: 'error', message: 'POST only' });
    return;
  }

  const { config, missing } = loadConfig(env);
  if (!config) {
    json(res, 200, {
      ok: false,
      mode: 'error',
      message: `ArangoDB mist configuratie: ${missing.join(', ')}`,
    });
    return;
  }

  let body: unknown;
  try {
    body = await readRequestBody(req);
  } catch (err) {
    json(res, 400, {
      ok: false,
      mode: 'error',
      message: `Ongeldige JSON-body: ${err instanceof Error ? err.message : String(err)}`,
    });
    return;
  }

  if (!isBiAskBody(body)) {
    json(res, 400, {
      ok: false,
      mode: 'error',
      message: 'Een vraag is verplicht.',
    });
    return;
  }

  try {
    const domainContext = await loadDomainContext(root, env);
    json(res, 200, await answerQuestion(
      env,
      config,
      body.question.trim(),
      body.useProfile !== false,
      domainContext,
    ));
  } catch (err) {
    json(res, 500, {
      ok: false,
      mode: 'error',
      message: err instanceof Error ? err.message : String(err),
    });
  }
}

export async function handleBiProfileRequest(
  req: IncomingMessage,
  res: ServerResponse,
  env: Record<string, string>,
  root: string,
): Promise<void> {
  if (req.method !== 'GET' && req.method !== 'POST') {
    profileJson(res, 405, { ok: false, mode: 'error', message: 'GET of POST only' });
    return;
  }

  if (req.method === 'GET') {
    if (!profileCache) {
      profileJson(res, 200, {
        ok: false,
        mode: 'profile',
        message: 'Nog geen profiel gebouwd.',
      });
      return;
    }

    profileJson(res, 200, {
      ok: true,
      mode: 'profile',
      profile: publicProfile(profileCache),
    });
    return;
  }

  const { config, missing } = loadConfig(env);
  if (!config) {
    profileJson(res, 200, {
      ok: false,
      mode: 'error',
      message: `ArangoDB mist configuratie: ${missing.join(', ')}`,
    });
    return;
  }

  const started = performance.now();
  try {
    const domainContext = await loadDomainContext(root, env);
    const profile = await buildProfile(env, config, domainContext);
    profileJson(res, 200, {
      ok: true,
      mode: 'profile',
      durationMs: Math.round(performance.now() - started),
      profile: publicProfile(profile),
    });
  } catch (err) {
    profileJson(res, 500, {
      ok: false,
      mode: 'error',
      message: err instanceof Error ? err.message : String(err),
      durationMs: Math.round(performance.now() - started),
    });
  }
}

export async function handleBiRunSavedRequest(
  req: IncomingMessage,
  res: ServerResponse,
  env: Record<string, string>,
): Promise<void> {
  if (req.method !== 'POST') {
    json(res, 405, { ok: false, mode: 'error', message: 'POST only' });
    return;
  }

  const { config, missing } = loadConfig(env);
  if (!config) {
    json(res, 200, {
      ok: false,
      mode: 'error',
      message: `ArangoDB mist configuratie: ${missing.join(', ')}`,
    });
    return;
  }

  let body: unknown;
  try {
    body = await readRequestBody(req);
  } catch (err) {
    json(res, 400, {
      ok: false,
      mode: 'error',
      message: `Ongeldige JSON-body: ${err instanceof Error ? err.message : String(err)}`,
    });
    return;
  }

  if (!isSavedQueryBody(body)) {
    json(res, 400, {
      ok: false,
      mode: 'error',
      message: 'Een opgeslagen AQL-query is verplicht.',
    });
    return;
  }

  try {
    json(res, 200, await runSavedQuestion(config, body));
  } catch (err) {
    json(res, 500, {
      ok: false,
      mode: 'error',
      message: err instanceof Error ? err.message : String(err),
    });
  }
}

export function biAgentRelayPlugin(env: Record<string, string>): Plugin {
  return {
    name: 'nkc-bi-agent-relay',
    configureServer(server) {
      server.middlewares.use('/api/bi/ask', async (req: IncomingMessage, res: ServerResponse) => {
        await handleBiAskRequest(req, res, env, server.config.root);
      });

      server.middlewares.use('/api/bi/profile', async (req: IncomingMessage, res: ServerResponse) => {
        await handleBiProfileRequest(req, res, env, server.config.root);
      });

      server.middlewares.use('/api/bi/run-saved', async (req: IncomingMessage, res: ServerResponse) => {
        await handleBiRunSavedRequest(req, res, env);
      });
    },
  };
}
