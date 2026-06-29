import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const envPath = resolve(rootDir, '.env.local');
const dictionaryPath = resolve(rootDir, 'reports', 'data-dictionary', 'latest.json');
const baseContextPath = resolve(rootDir, 'context', 'nkc-domain-context.md');
const businessOverridesPath = resolve(rootDir, 'context', 'nkc-business-overrides.md');
const enrichedContextPath = resolve(rootDir, 'context', 'nkc-enriched-business-context.md');
const promptProfilePath = resolve(rootDir, 'reports', 'data-dictionary', 'latest-llm-profile.json');

const MAX_FIELDS_PER_COLLECTION = 90;
const MAX_TOP_VALUES_PER_FIELD = 6;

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

function clean(value) {
  return (value || '').trim();
}

function fieldScore(field) {
  const path = field.path.toLowerCase();
  let score = Number(field.coverage || 0) * 25;

  if (/^_(from|to|created|id|key)$/.test(path)) score += 80;
  if (/status|result|rating|phase|fase|stage|state/.test(path)) score += 70;
  if (/lead|match|favorite|shortlist|longlist|hotlist|dossier|supplier|software|reseller|organisation|visitor|click|view|seen|profile|list/.test(path)) score += 65;
  if (/type|category|categorie|branche|sector|tag|source|medium|lifecycle|customer/.test(path)) score += 55;
  if (/date|created|updated|time|period|year|month/.test(path)) score += 45;
  if (/amount|budget|price|total|count|score|number|employees/.test(path)) score += 35;
  if (field.sensitive) score -= 30;
  if (/content|description|summary|message|note|html|css|image|banner/.test(path)) score -= 25;
  if (path.includes('[]')) score -= 8;
  if (path.length > 60) score -= 8;

  return score;
}

function compactField(field) {
  return {
    path: field.path,
    coverage: field.coverage,
    types: field.types,
    meaningHint: field.localMeaning,
    examples: (field.topValues?.length ? field.topValues : (field.examples || []).map(value => ({ value, count: null })))
      .slice(0, MAX_TOP_VALUES_PER_FIELD),
    numeric: field.numeric,
    date: field.date,
    sensitive: field.sensitive,
  };
}

function compactCollection(collection) {
  const sortedFields = [...(collection.fields || [])]
    .sort((a, b) => fieldScore(b) - fieldScore(a))
    .slice(0, MAX_FIELDS_PER_COLLECTION)
    .sort((a, b) => a.path.localeCompare(b.path));

  return {
    name: collection.name,
    type: collection.type,
    count: collection.count,
    fieldCount: collection.fields?.length || 0,
    edgeRoutes: (collection.edgeRoutes || []).slice(0, 14),
    importantFields: sortedFields.map(compactField),
  };
}

function buildPromptProfile(dictionary, baseContext) {
  return {
    generatedAt: new Date().toISOString(),
    task: 'Maak een brede, bruikbare businesscontext voor een NKC BI-agent. Cijfers moeten later altijd uit ArangoDB komen; deze context is alleen interpretatiehulp.',
    baseDomainContext: baseContext,
    databaseProfile: {
      generatedAt: dictionary.generatedAt,
      database: dictionary.database,
      totals: dictionary.totals,
      settings: dictionary.settings,
      collections: dictionary.collections
        .sort((a, b) => Number(b.count || 0) - Number(a.count || 0))
        .map(compactCollection),
    },
  };
}

function systemPrompt() {
  return [
    'Je schrijft de brede contextlaag voor een Nederlandse directie-BI-tool op basis van ArangoDB-profieldata.',
    'De tool hoort bij Nederlands Kenniscentrum: softwarezoekende organisaties, softwareleveranciers, selectiehulp, dossiers, leads, matches, longlists, shortlists, favorites, views/clicks en content.',
    'Schrijf in het Nederlands, zakelijk en precies. Gebruik markdown.',
    'Wees zeer uitgebreid, maar bruikbaar voor een queryplanner: definities, collectiebetekenis, relaties, meetrecepten, queryroutes, beperkingen en ambiguiteiten.',
    'Gebruik alleen de meegestuurde collecties, veldnamen, counts, edge-routes en patronen. Verzin geen velden.',
    'Cijfers uit het profiel mogen alleen als orientatie voor context gebruikt worden; instrueer de BI-agent dat echte dashboards altijd live uit ArangoDB moeten tellen.',
    'Geef geen prestatieconclusies of oorzaken. Formuleer betekenis als "waarschijnlijk", "kan duiden op" of "gebruik als".',
    'Neem expliciet op hoe om te gaan met typfouten, veldvarianten, ontbrekende datums en edge-richtingen.',
    'Gebruik ASCII waar mogelijk: geen fancy leestekens.',
  ].join('\n');
}

function userPrompt(promptProfile) {
  return [
    'Schrijf een contextfile met deze structuur:',
    '',
    '# NKC Enriched Business Context',
    '1. Doel en harde regels voor de BI-agent',
    '2. Business-ontologie van NKC',
    '3. Collection map: per collectie betekenis, rol, belangrijkste velden, relaties, waarschuwingen',
    '4. Relatiegrafen en queryroutes voor veelvoorkomende vragen',
    '5. Metric-recepten: leveranciers, zoekende partijen, dossiers, leads, matches, longlists/shortlists, favorites, clicks/views, tags, content, pipeline, tijdlijnen',
    '6. Variabelen- en veldinterpretatieregels',
    '7. Ambiguiteiten/datakwaliteit/typfouten',
    '8. AQL-planning heuristieken voor de agent',
    '9. Voorbeelden van follow-up suggesties per analysegebied',
    '',
    'Maak het breed genoeg om als centrale context voor de BI-tool te dienen.',
    '',
    JSON.stringify(promptProfile),
  ].join('\n');
}

function extractText(body) {
  if (typeof body.output_text === 'string') return body.output_text;
  return (body.output || [])
    .flatMap(item => item.content || [])
    .map(item => item.text || '')
    .join('\n')
    .trim();
}

async function callOpenAi(env, promptProfile) {
  const apiKey = clean(env.OPENAI_API_KEY);
  if (!apiKey) throw new Error('OPENAI_API_KEY ontbreekt in .env.local');

  const model = clean(env.OPENAI_MODEL) || 'gpt-5.5';
  const requestBody = {
    model,
    input: [
      { role: 'system', content: systemPrompt() },
      { role: 'user', content: userPrompt(promptProfile) },
    ],
  };

  const response = await fetch('https://api.openai.com/v1/responses', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${apiKey}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify(requestBody),
  });

  const body = await response.json().catch(async () => ({ raw: await response.text() }));
  if (!response.ok) {
    throw new Error(body?.error?.message || body?.message || `OpenAI HTTP ${response.status}`);
  }

  const text = extractText(body);
  if (!text) throw new Error('OpenAI gaf geen contexttekst terug.');
  return text;
}

async function main() {
  const env = parseEnv(await readFile(envPath, 'utf8'));
  const dictionary = JSON.parse(await readFile(dictionaryPath, 'utf8'));
  const baseContext = await readFile(baseContextPath, 'utf8');
  const businessOverrides = await readFile(businessOverridesPath, 'utf8').catch(() => '');
  const promptProfile = buildPromptProfile(dictionary, baseContext);

  await mkdir(resolve(rootDir, 'reports', 'data-dictionary'), { recursive: true });
  await writeFile(promptProfilePath, `${JSON.stringify(promptProfile, null, 2)}\n`, 'utf8');

  console.log(`Compact LLM-profiel geschreven: ${promptProfilePath}`);
  console.log(`Collecties in profiel: ${promptProfile.databaseProfile.collections.length}`);

  const generated = await callOpenAi(env, promptProfile);
  const header = [
    '<!--',
    'Generated from reports/data-dictionary/latest.json.',
    `Generated at ${new Date().toISOString()}.`,
    'Do not use this file as source for counts; it is interpretation context only.',
    '-->',
    '',
  ].join('\n');

  const overrideSection = businessOverrides.trim()
    ? `${businessOverrides.trim()}\n\n---\n\n`
    : '';

  await writeFile(enrichedContextPath, `${header}${overrideSection}${generated.trim()}\n`, 'utf8');
  console.log(`Verrijkte context geschreven: ${enrichedContextPath}`);
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
