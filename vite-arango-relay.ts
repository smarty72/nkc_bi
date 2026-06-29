/**
 * Vite-plugin: ArangoDB status relay for local BI development.
 *
 * The browser never receives database credentials. It calls this local
 * server-side endpoint, which checks whether ArangoDB is reachable and returns
 * only safe metadata: version and collection names/types.
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Plugin } from 'vite';

interface ArangoConfig {
  url: string;
  database: string;
  user: string;
  password: string;
  tlsInsecure: boolean;
}

interface ArangoCollection {
  name: string;
  type: number;
  status: number;
  isSystem?: boolean;
}

interface ArangoStatusBody {
  ok: boolean;
  configured: boolean;
  message: string;
  missing?: string[];
  endpointHost?: string;
  database?: string;
  server?: string;
  version?: string;
  checkedAt?: string;
  durationMs?: number;
  collections?: Array<{
    name: string;
    type: 'document' | 'edge' | 'unknown';
    status: number;
  }>;
}

function json(res: ServerResponse, status: number, body: ArangoStatusBody): void {
  res.statusCode = status;
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify(body));
}

function clean(value: string | undefined): string {
  return (value || '').trim();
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

function endpointHost(rawUrl: string): string {
  try {
    const url = new URL(rawUrl);
    return url.host;
  } catch {
    return 'onbekende host';
  }
}

function collectionType(type: number): 'document' | 'edge' | 'unknown' {
  if (type === 2) return 'document';
  if (type === 3) return 'edge';
  return 'unknown';
}

function dbUrl(config: ArangoConfig, path: string): string {
  return `${config.url}/_db/${encodeURIComponent(config.database)}${path}`;
}

function authHeader(config: ArangoConfig): string {
  return `Basic ${Buffer.from(`${config.user}:${config.password}`, 'utf8').toString('base64')}`;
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

async function arangoGet(config: ArangoConfig, path: string, signal: AbortSignal): Promise<unknown> {
  if (config.tlsInsecure) {
    process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
  }

  const response = await fetch(dbUrl(config, path), {
    method: 'GET',
    signal,
    headers: {
      accept: 'application/json',
      authorization: authHeader(config),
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

async function withTimeout<T>(timeoutMs: number, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);

  try {
    return await work(controller.signal);
  } finally {
    clearTimeout(timeout);
  }
}

async function status(config: ArangoConfig): Promise<ArangoStatusBody> {
  const started = performance.now();

  return withTimeout(8000, async signal => {
    const version = await arangoGet(config, '/_api/version', signal) as {
      server?: string;
      version?: string;
    };
    const collectionsBody = await arangoGet(config, '/_api/collection?excludeSystem=true', signal) as {
      result?: ArangoCollection[];
    };

    const collections = (collectionsBody.result || [])
      .filter(collection => !collection.isSystem)
      .map(collection => ({
        name: collection.name,
        type: collectionType(collection.type),
        status: collection.status,
      }))
      .sort((a, b) => a.name.localeCompare(b.name, 'nl'));

    return {
      ok: true,
      configured: true,
      message: 'ArangoDB is bereikbaar.',
      endpointHost: endpointHost(config.url),
      database: config.database,
      server: version.server,
      version: version.version,
      collections,
      checkedAt: new Date().toISOString(),
      durationMs: Math.round(performance.now() - started),
    };
  });
}

export async function handleArangoStatusRequest(
  req: IncomingMessage,
  res: ServerResponse,
  env: Record<string, string>,
): Promise<void> {
  if (req.method !== 'GET') {
    json(res, 405, {
      ok: false,
      configured: false,
      message: 'GET only',
    });
    return;
  }

  const { config, missing } = loadConfig(env);
  if (!config) {
    json(res, 200, {
      ok: false,
      configured: false,
      missing,
      message: 'ArangoDB is nog niet geconfigureerd in .env.local.',
    });
    return;
  }

  try {
    json(res, 200, await status(config));
  } catch (err) {
    json(res, 502, {
      ok: false,
      configured: true,
      endpointHost: endpointHost(config.url),
      database: config.database,
      message: err instanceof Error ? err.message : String(err),
      checkedAt: new Date().toISOString(),
    });
  }
}

export function arangoRelayPlugin(env: Record<string, string>): Plugin {
  return {
    name: 'nkc-arango-relay',
    configureServer(server) {
      server.middlewares.use('/api/arango/status', async (req: IncomingMessage, res: ServerResponse) => {
        await handleArangoStatusRequest(req, res, env);
      });
    },
  };
}
