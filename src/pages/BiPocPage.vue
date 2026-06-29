<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue';
import NkcLogo from '@/components/NkcLogo.vue';

type ConnectionState = 'unknown' | 'checking' | 'ok' | 'missing' | 'error';
type ResultMode = 'llm' | 'saved' | 'safe-fallback' | 'clarify' | 'error';
type Visualization = 'metric' | 'bar' | 'table';
type Row = Record<string, unknown>;
type ResultView = 'visual' | 'bar' | 'table' | 'source';

interface ArangoConnectionStatus {
  ok: boolean;
  configured: boolean;
  message: string;
  missing?: string[];
  endpointHost?: string;
  database?: string;
  durationMs?: number;
  collections?: Array<{
    name: string;
    type: 'document' | 'edge' | 'unknown';
    status: number;
  }>;
}

interface LiveBiResult {
  ok: boolean;
  mode: ResultMode;
  needsAiKey?: boolean;
  title?: string;
  answerLabel?: string;
  visualization?: Visualization;
  rows?: Row[];
  metrics?: Array<{ label: string; value: number | string }>;
  plan?: {
    confidence?: number;
    explanation?: string;
    limitations?: string[];
    followUps?: string[];
    aql?: string;
    collectionsUsed?: string[];
  };
  durationMs?: number;
  message?: string;
}

interface SavedOverview {
  id: string;
  title: string;
  question: string;
  answerLabel: string;
  visualization: Visualization;
  aql: string;
  createdAt: string;
  collectionsUsed: string[];
}

interface AuthSession {
  ok: boolean;
  user?: {
    email: string;
  };
}

interface AnalysisOutput {
  id: string;
  question: string;
  result: LiveBiResult;
  view: ResultView;
  selectedMetric: string;
  presentationLimit: number | null;
  note?: string;
}

interface PeriodPreset {
  label: string;
  phrase: string;
}

const favoriteStorageKey = 'nkc-bi-arango-favorites';
const defaultVisualLimit = 12;
const currentYear = new Date().getFullYear();
const periodPresets: PeriodPreset[] = [
  { label: 'Dit jaar', phrase: `${currentYear}` },
  { label: 'Jan-mrt', phrase: `januari maart ${currentYear}` },
  { label: 'Apr-jun', phrase: `april juni ${currentYear}` },
  { label: 'Mei-jun', phrase: `mei juni ${currentYear}` },
  { label: 'Jul-sep', phrase: `juli september ${currentYear}` },
  { label: 'Okt-dec', phrase: `oktober december ${currentYear}` },
];

const query = ref('Ik wil van alle leveranciers de aangeboden shortlist dossiers, de daadwerkelijk geleverde shortlist dossiers en de aangeboden longlist dossiers in 2026');
const followUpQuery = ref('');
const result = ref<LiveBiResult | null>(null);
const followUpOutputs = ref<AnalysisOutput[]>([]);
const status = ref<ArangoConnectionStatus | null>(null);
const favorites = ref<SavedOverview[]>([]);
const isAsking = ref(false);
const isFollowUpAsking = ref(false);
const isChecking = ref(false);
const notice = ref('');
const followUpStatus = ref('');
const resultView = ref<ResultView>('visual');
const selectedMetric = ref('');
const presentationLimit = ref<number | null>(null);
const activeQuestion = ref(query.value);
const followUpInput = ref<HTMLInputElement | null>(null);
const editingFavoriteId = ref('');
const editingFavoriteTitle = ref('');
const draggedFavoriteId = ref('');
const dragOverFavoriteId = ref('');
const customPeriod = ref('');
const sessionUser = ref<AuthSession['user'] | null>(null);

const connectionState = computed<ConnectionState>(() => {
  if (isChecking.value) return 'checking';
  if (!status.value) return 'unknown';
  if (status.value.ok) return 'ok';
  if (!status.value.configured) return 'missing';
  return 'error';
});

const connectionLabel = computed(() => {
  if (connectionState.value === 'ok') return 'Live ArangoDB';
  if (connectionState.value === 'checking') return 'Verbinden';
  if (connectionState.value === 'missing') return 'Config ontbreekt';
  if (connectionState.value === 'error') return 'Offline';
  return 'Status onbekend';
});

const rows = computed(() => result.value?.rows || []);
const metrics = computed(() => result.value?.metrics || []);
const canSave = computed(() => Boolean(result.value?.ok && result.value.plan?.aql && result.value.mode === 'llm'));
const canExport = computed(() => Boolean(result.value?.ok));
const periodBaseQuestion = computed(() => {
  const [base] = activeQuestion.value.split('\nVervolgvraag:');
  return (base || query.value).trim();
});

const allColumns = computed(() => {
  const columns = new Set<string>();
  for (const row of rows.value) {
    for (const key of Object.keys(row)) columns.add(key);
  }
  return Array.from(columns);
});

function isIdColumn(column: string): boolean {
  return /(^_|id$|Id$|_id$|supplierId|leverancierId)/.test(column);
}

function numericValue(row: Row, column: string): number | null {
  const value = row[column];
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value.replace(/\./g, '').replace(',', '.'));
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

const numericColumns = computed(() => allColumns.value.filter(column =>
  rows.value.some(row => numericValue(row, column) !== null),
));

const dimensionColumns = computed(() => dimensionColumnsFor(result.value));

const primaryDimension = computed(() => primaryDimensionFor(result.value));

const displayColumns = computed(() => displayColumnsFor(result.value));

const activeMetric = computed(() => {
  if (selectedMetric.value && numericColumns.value.includes(selectedMetric.value)) return selectedMetric.value;
  return numericColumns.value[0] || '';
});

const presentedRows = computed(() => {
  const sorted = [...rows.value];
  const metric = activeMetric.value;

  if (metric) {
    sorted.sort((a, b) => (numericValue(b, metric) || 0) - (numericValue(a, metric) || 0));
  }

  return presentationLimit.value ? sorted.slice(0, presentationLimit.value) : sorted;
});

watch(numericColumns, columns => {
  if (!columns.includes(selectedMetric.value)) selectedMetric.value = columns[0] || '';
});

const summaryCards = computed(() => {
  const rowMetrics = numericColumns.value.slice(0, 4).map(column => ({
    label: prettyLabel(column),
    value: rows.value.reduce((total, row) => total + (numericValue(row, column) || 0), 0),
  }));

  const explicitMetrics = metrics.value
    .filter(metric => typeof metric.value === 'number')
    .map(metric => ({ label: metric.label, value: metric.value as number }));

  if (rowMetrics.length) {
    return [
      { label: 'Leveranciers', value: rows.value.length },
      ...rowMetrics,
    ].slice(0, 4);
  }

  return explicitMetrics.slice(0, 4);
});

const matrixMetricColumns = computed(() => numericColumns.value.slice(0, 4));

const performanceRows = computed(() => {
  const sorted = [...rows.value].sort((a, b) => {
    const scoreDiff = rowMetricTotal(b, matrixMetricColumns.value) - rowMetricTotal(a, matrixMetricColumns.value);
    if (scoreDiff !== 0) return scoreDiff;
    return rowLabel(a, 0).localeCompare(rowLabel(b, 0), 'nl');
  });

  return sorted.slice(0, presentationLimit.value || defaultVisualLimit);
});

const rankingRows = computed(() => presentedRows.value.slice(0, presentationLimit.value || defaultVisualLimit));

const matrixRows = computed(() => {
  const metricsForMatrix = matrixMetricColumns.value;
  if (metricsForMatrix.length < 2) return [];

  return performanceRows.value
    .map((row, index) => {
      const values = metricsForMatrix.map(column => ({
        column,
        label: prettyLabel(column),
        value: Math.max(0, numericValue(row, column) || 0),
      }));
      const total = values.reduce((sum, item) => sum + item.value, 0);
      return {
        index,
        label: rowLabel(row, index),
        total,
        values,
      };
    })
    .filter(item => item.total > 0)
    .sort((a, b) => b.total - a.total);
});

const rankedRows = computed(() => {
  const metric = activeMetric.value;
  if (!metric) return [];

  return rankingRows.value
    .map((row, index) => ({
      index,
      label: rowLabel(row, index),
      value: numericValue(row, metric) || 0,
      row,
    }))
    .filter(item => Number.isFinite(item.value))
    .sort((a, b) => b.value - a.value)
    .slice(0, 12);
});

const rankMax = computed(() => Math.max(1, ...rankedRows.value.map(row => row.value)));

const barChartTitle = computed(() => activeMetric.value ? shortMetricLabel(activeMetric.value) : 'Waarde');

const resultContext = computed(() => {
  if (!result.value || !rows.value.length) return '';
  const parts = [
    resultView.value === 'visual' || resultView.value === 'bar'
      ? `${formatNumber(performanceRows.value.length)} van ${formatNumber(rows.value.length)} rijen in beeld`
      : `${formatNumber(presentedRows.value.length)} van ${formatNumber(rows.value.length)} rijen`,
  ];

  if (resultView.value === 'visual') {
    parts.push(`matrix op totaal dossiermix`);
    if (activeMetric.value) parts.push(`ranking op ${shortMetricLabel(activeMetric.value)}`);
  } else if (resultView.value === 'bar') {
    parts.push(`staafdiagram op ${barChartTitle.value}`);
  } else if (activeMetric.value) {
    parts.push(`gesorteerd op ${shortMetricLabel(activeMetric.value)}`);
  }
  if (presentationLimit.value && presentationLimit.value < rows.value.length) parts.push(`top ${presentationLimit.value}`);

  return parts.join(' - ');
});

const performanceContext = computed(() => {
  if (!rows.value.length) return '';
  const parts = [
    `${formatNumber(performanceRows.value.length)} van ${formatNumber(rows.value.length)} rijen`,
    'vast gesorteerd op totaal dossiermix',
  ];
  if (presentationLimit.value && presentationLimit.value < rows.value.length) parts.push(`top ${presentationLimit.value}`);
  return parts.join(' - ');
});

const answerLine = computed(() => {
  if (!result.value?.ok || !summaryCards.value.length) return '';

  const [first, ...totals] = summaryCards.value;
  return [
    `${formatNumber(first.value)} ${shortMetricLabel(first.label).toLowerCase()}`,
    ...totals.map(metric => `${formatNumber(metric.value)} ${shortMetricLabel(metric.label).toLowerCase()}`),
  ].join(' - ');
});

const metricMaxima = computed(() => {
  const maxima: Record<string, number> = {};
  for (const column of numericColumns.value) {
    maxima[column] = Math.max(1, ...rows.value.map(row => numericValue(row, column) || 0));
  }
  return maxima;
});

const followUpSuggestions = computed(() => {
  const fromPlan = result.value?.plan?.followUps || [];
  return [
    'Maak hiervan een staafdiagram',
    'Toon alleen de top 10',
    'Splits dit uit per type klant',
    ...fromPlan,
  ].slice(0, 5);
});

function prettyLabel(value: string): string {
  return value
    .replace(/_/g, ' ')
    .replace(/\b\w/g, letter => letter.toUpperCase())
    .replace(/\bId\b/g, 'ID');
}

function shortMetricLabel(value: string): string {
  const normalized = value.toLowerCase();
  if (normalized.includes('aangeboden') && normalized.includes('shortlist')) return 'Shortlist aangeboden';
  if ((normalized.includes('geleverd') || normalized.includes('geleverde')) && normalized.includes('shortlist')) return 'Shortlist geleverd';
  if (normalized.includes('aangeboden') && normalized.includes('longlist')) return 'Longlist aangeboden';
  if (normalized.includes('leveranciers')) return 'Leveranciers';
  return prettyLabel(value);
}

function formatNumber(value: number): string {
  return new Intl.NumberFormat('nl-NL').format(value);
}

function isPlainRecord(value: unknown): value is Row {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function primitiveValueLabel(value: unknown, column = ''): string {
  if (value === null || typeof value === 'undefined') return '';
  if (typeof value === 'number') return Number.isFinite(value) ? formatNumber(value) : '';
  if (typeof value === 'boolean') return value ? 'Ja' : 'Nee';
  if (typeof value !== 'string') return '';

  const text = value.trim();
  if (!text) return '';

  const technicalId = text.match(/^(dossier|organisation|organization|supplier|match)\/(.+)$/i);
  if (!technicalId) return text;

  const [, type, key] = technicalId;
  if (type.toLowerCase() === 'dossier') return column.toLowerCase().includes('naam') ? text : `Dossier ${key}`;
  if (['organisation', 'organization', 'supplier'].includes(type.toLowerCase())) return column.toLowerCase().includes('naam') ? text : `Organisatie ${key}`;
  return key;
}

const objectLabelKeys = [
  'naam',
  'name',
  'leverancier',
  'leverancier_naam',
  'supplier',
  'supplier_name',
  'organisatie',
  'organisatie_naam',
  'organization',
  'organization_name',
  'aanvrager',
  'aanvrager_naam',
  'customer',
  'customer_name',
  'dossier_naam',
  'dossier_label',
  'dossier_name',
  'label',
  'title',
  'bedrijf',
  'company',
  'company_name',
];

function objectValueLabel(value: unknown): string {
  if (!isPlainRecord(value)) return '';

  for (const key of objectLabelKeys) {
    const label = primitiveValueLabel(value[key], key);
    if (label) return label;
  }

  const fuzzyLabel = Object.entries(value).find(([key, candidate]) =>
    /(naam|name|label|title|leverancier|supplier|organisatie|organization|aanvrager|customer|bedrijf|company)/i.test(key) &&
    Boolean(primitiveValueLabel(candidate, key)),
  );
  if (fuzzyLabel) return primitiveValueLabel(fuzzyLabel[1], fuzzyLabel[0]);

  for (const key of ['dossier_id', 'dossierId', 'id', '_id']) {
    const label = primitiveValueLabel(value[key], key);
    if (label) return label;
  }

  return '';
}

function valueNoun(column = ''): string {
  const normalized = column.toLowerCase();
  if (normalized.includes('dossier')) return 'dossiers';
  if (normalized.includes('leverancier') || normalized.includes('supplier')) return 'leveranciers';
  if (normalized.includes('organisatie') || normalized.includes('organization') || normalized.includes('aanvrager')) return 'organisaties';
  return 'items';
}

function compactLabels(labels: string[], total: number, column = ''): string {
  const uniqueLabels = Array.from(new Set(labels.map(label => label.trim()).filter(Boolean)));
  const allTechnicalDossiers = uniqueLabels.length > 0 && uniqueLabels.every(label => /^Dossier\s+\S+$/i.test(label));

  if (!uniqueLabels.length || allTechnicalDossiers) {
    return total ? `${formatNumber(total)} ${valueNoun(column)}` : '';
  }

  const visible = uniqueLabels.slice(0, 4);
  const remaining = uniqueLabels.length - visible.length;
  return `${visible.join('; ')}${remaining > 0 ? ` +${formatNumber(remaining)}` : ''}`;
}

function formatStructuredValue(value: unknown, column = ''): string {
  if (Array.isArray(value)) {
    const labels = value
      .map(item => isPlainRecord(item) ? objectValueLabel(item) : primitiveValueLabel(item, column))
      .filter(Boolean);
    return compactLabels(labels, value.length, column);
  }

  if (isPlainRecord(value)) {
    const label = objectValueLabel(value);
    if (label) return label;

    const primitiveFields = Object.entries(value)
      .map(([key, candidate]) => [prettyLabel(key), primitiveValueLabel(candidate, key)] as const)
      .filter(([, labelValue]) => Boolean(labelValue))
      .slice(0, 3);

    if (primitiveFields.length) {
      return primitiveFields.map(([key, labelValue]) => `${key}: ${labelValue}`).join('; ');
    }
  }

  return '';
}

function parsedStructuredString(value: string): unknown | null {
  const text = value.trim();
  if (!((text.startsWith('[') && text.endsWith(']')) || (text.startsWith('{') && text.endsWith('}')))) return null;

  try {
    const parsed = JSON.parse(text) as unknown;
    return isStructuredCell(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function formatValue(value: unknown, column = ''): string {
  if (value === null || typeof value === 'undefined') return '';
  if (typeof value === 'number') return formatNumber(value);
  if (typeof value === 'string') {
    const parsed = parsedStructuredString(value);
    return parsed ? formatStructuredValue(parsed, column) : value;
  }
  if (typeof value === 'boolean') return value ? 'Ja' : 'Nee';
  return formatStructuredValue(value, column);
}

function rowLabel(row: Row, index: number): string {
  return formatValue(row[primaryDimension.value] ?? row.leverancier ?? row.supplier ?? row.name ?? row.naam ?? `Rij ${index + 1}`);
}

function rowMetricTotal(row: Row, columns: string[]): number {
  return columns.reduce((total, column) => total + (numericValue(row, column) || 0), 0);
}

function metricToneClass(index: number): string {
  return `tone-bar-${index % 4}`;
}

function rowsFor(resultLike: LiveBiResult | null): Row[] {
  return resultLike?.rows || [];
}

function allColumnsFor(resultLike: LiveBiResult | null): string[] {
  const columns = new Set<string>();
  for (const row of rowsFor(resultLike)) {
    for (const key of Object.keys(row)) columns.add(key);
  }
  return Array.from(columns);
}

function numericColumnsFor(resultLike: LiveBiResult | null): string[] {
  const resultRows = rowsFor(resultLike);
  return allColumnsFor(resultLike).filter(column =>
    resultRows.some(row => numericValue(row, column) !== null),
  );
}

function normalizedColumnName(column: string): string {
  return column
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function comparableColumnBase(column: string): string {
  return normalizedColumnName(column)
    .replace(/\b(aantal|count|counts|totaal|total|totals|details?|records?|items?|ids?|dossiers?|documenten?|objecten?)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function isStructuredCell(value: unknown): boolean {
  return Array.isArray(value) || isPlainRecord(value);
}

function columnHasStructuredValues(resultLike: LiveBiResult | null, column: string): boolean {
  return rowsFor(resultLike).some(row => isStructuredCell(row[column]));
}

function hasNumericCountSibling(resultLike: LiveBiResult | null, column: string): boolean {
  const base = comparableColumnBase(column);
  if (!base) return false;

  return allColumnsFor(resultLike).some(otherColumn => {
    if (otherColumn === column) return false;
    const normalizedOther = normalizedColumnName(otherColumn);
    if (!/\b(aantal|count|counts|totaal|total|totals)\b/.test(normalizedOther)) return false;
    const otherBase = comparableColumnBase(otherColumn);
    if (!otherBase) return false;
    return base === otherBase || base.includes(otherBase) || otherBase.includes(base);
  });
}

function shouldHideStructuredColumn(resultLike: LiveBiResult | null, column: string): boolean {
  if (!columnHasStructuredValues(resultLike, column)) return false;

  const normalized = normalizedColumnName(column);
  if (/\b(raw|json|payload|debug|details?|records?|items?|ids?|objecten?)\b/.test(normalized)) return true;
  return hasNumericCountSibling(resultLike, column);
}

function dimensionColumnsFor(resultLike: LiveBiResult | null): string[] {
  const resultNumericColumns = numericColumnsFor(resultLike);
  const resultAllColumns = allColumnsFor(resultLike);
  const preferred = resultAllColumns.filter(column =>
    !resultNumericColumns.includes(column) &&
    !isIdColumn(column) &&
    !shouldHideStructuredColumn(resultLike, column),
  );
  const fallback = resultAllColumns.filter(column => !resultNumericColumns.includes(column) && !isIdColumn(column));
  return preferred.length ? preferred : fallback;
}

function primaryDimensionFor(resultLike: LiveBiResult | null): string {
  const resultAllColumns = allColumnsFor(resultLike);
  const resultDimensionColumns = dimensionColumnsFor(resultLike);
  const preferred = ['leverancier', 'supplier', 'name', 'naam', 'label', 'collection'];
  return preferred.find(column => resultAllColumns.includes(column)) || resultDimensionColumns[0] || resultAllColumns[0] || 'label';
}

function displayColumnsFor(resultLike: LiveBiResult | null): string[] {
  const primary = primaryDimensionFor(resultLike);
  const resultNumericColumns = numericColumnsFor(resultLike);
  const resultDimensionColumns = dimensionColumnsFor(resultLike);
  const columns = [
    primary,
    ...resultNumericColumns,
    ...resultDimensionColumns.filter(column => column !== primary),
  ].filter((column, index, list) =>
    column &&
    list.indexOf(column) === index &&
    !isIdColumn(column) &&
    !shouldHideStructuredColumn(resultLike, column),
  );

  return (columns.length ? columns : allColumnsFor(resultLike).filter(column => !isIdColumn(column))).slice(0, 8);
}

function activeMetricFor(output: AnalysisOutput): string {
  const outputNumericColumns = numericColumnsFor(output.result);
  if (output.selectedMetric && outputNumericColumns.includes(output.selectedMetric)) return output.selectedMetric;
  return outputNumericColumns[0] || '';
}

function rowLabelFor(resultLike: LiveBiResult | null, row: Row, index: number): string {
  const primary = primaryDimensionFor(resultLike);
  return formatValue(row[primary] ?? row.leverancier ?? row.supplier ?? row.name ?? row.naam ?? `Rij ${index + 1}`);
}

function presentedRowsFor(output: AnalysisOutput): Row[] {
  const metric = activeMetricFor(output);
  const sorted = [...rowsFor(output.result)];
  if (metric) sorted.sort((a, b) => (numericValue(b, metric) || 0) - (numericValue(a, metric) || 0));
  return output.presentationLimit ? sorted.slice(0, output.presentationLimit) : sorted;
}

function rankingRowsFor(output: AnalysisOutput): Row[] {
  return presentedRowsFor(output).slice(0, output.presentationLimit || defaultVisualLimit);
}

function matrixMetricColumnsFor(output: AnalysisOutput): string[] {
  return numericColumnsFor(output.result).slice(0, 4);
}

function performanceRowsFor(output: AnalysisOutput): Row[] {
  const outputMatrixColumns = matrixMetricColumnsFor(output);
  return [...rowsFor(output.result)]
    .sort((a, b) => {
      const scoreDiff = rowMetricTotal(b, outputMatrixColumns) - rowMetricTotal(a, outputMatrixColumns);
      if (scoreDiff !== 0) return scoreDiff;
      return rowLabelFor(output.result, a, 0).localeCompare(rowLabelFor(output.result, b, 0), 'nl');
    })
    .slice(0, output.presentationLimit || defaultVisualLimit);
}

function matrixRowsFor(output: AnalysisOutput): Array<{
  index: number;
  label: string;
  total: number;
  values: Array<{ column: string; label: string; value: number }>;
}> {
  const outputMetricColumns = matrixMetricColumnsFor(output);
  if (outputMetricColumns.length < 2) return [];

  return performanceRowsFor(output)
    .map((row, index) => {
      const values = outputMetricColumns.map(column => ({
        column,
        label: prettyLabel(column),
        value: Math.max(0, numericValue(row, column) || 0),
      }));
      const total = values.reduce((sum, item) => sum + item.value, 0);
      return {
        index,
        label: rowLabelFor(output.result, row, index),
        total,
        values,
      };
    })
    .filter(item => item.total > 0)
    .sort((a, b) => b.total - a.total);
}

function rankedRowsFor(output: AnalysisOutput): Array<{ index: number; label: string; value: number; row: Row }> {
  const metric = activeMetricFor(output);
  if (!metric) return [];

  return rankingRowsFor(output)
    .map((row, index) => ({
      index,
      label: rowLabelFor(output.result, row, index),
      value: numericValue(row, metric) || 0,
      row,
    }))
    .filter(item => Number.isFinite(item.value))
    .sort((a, b) => b.value - a.value)
    .slice(0, 12);
}

function rankMaxFor(output: AnalysisOutput): number {
  return Math.max(1, ...rankedRowsFor(output).map(row => row.value));
}

function metricMaximaFor(output: AnalysisOutput): Record<string, number> {
  const maxima: Record<string, number> = {};
  for (const column of numericColumnsFor(output.result)) {
    maxima[column] = Math.max(1, ...rowsFor(output.result).map(row => numericValue(row, column) || 0));
  }
  return maxima;
}

function summaryCardsFor(resultLike: LiveBiResult | null): Array<{ label: string; value: number }> {
  const resultRows = rowsFor(resultLike);
  const resultNumericColumns = numericColumnsFor(resultLike);
  const rowMetrics = resultNumericColumns.slice(0, 4).map(column => ({
    label: prettyLabel(column),
    value: resultRows.reduce((total, row) => total + (numericValue(row, column) || 0), 0),
  }));
  const explicitMetrics = (resultLike?.metrics || [])
    .filter(metric => typeof metric.value === 'number')
    .map(metric => ({ label: metric.label, value: metric.value as number }));

  if (rowMetrics.length) return [{ label: 'Leveranciers', value: resultRows.length }, ...rowMetrics].slice(0, 4);
  return explicitMetrics.slice(0, 4);
}

function answerLineFor(resultLike: LiveBiResult | null): string {
  const cards = summaryCardsFor(resultLike);
  if (!resultLike?.ok || !cards.length) return '';
  const [first, ...totals] = cards;
  return [
    `${formatNumber(first.value)} ${shortMetricLabel(first.label).toLowerCase()}`,
    ...totals.map(metric => `${formatNumber(metric.value)} ${shortMetricLabel(metric.label).toLowerCase()}`),
  ].join(' - ');
}

function barChartTitleFor(output: AnalysisOutput): string {
  const metric = activeMetricFor(output);
  return metric ? shortMetricLabel(metric) : 'Waarde';
}

function resultContextFor(output: AnalysisOutput): string {
  const outputRows = rowsFor(output.result);
  if (!outputRows.length) return '';
  const parts = [
    output.view === 'visual' || output.view === 'bar'
      ? `${formatNumber(performanceRowsFor(output).length)} van ${formatNumber(outputRows.length)} rijen in beeld`
      : `${formatNumber(presentedRowsFor(output).length)} van ${formatNumber(outputRows.length)} rijen`,
  ];

  const metric = activeMetricFor(output);
  if (output.view === 'visual') {
    parts.push('matrix op totaal dossiermix');
    if (metric) parts.push(`ranking op ${shortMetricLabel(metric)}`);
  } else if (output.view === 'bar') {
    parts.push(`staafdiagram op ${barChartTitleFor(output)}`);
  } else if (metric) {
    parts.push(`gesorteerd op ${shortMetricLabel(metric)}`);
  }
  if (output.presentationLimit && output.presentationLimit < outputRows.length) parts.push(`top ${output.presentationLimit}`);
  return parts.join(' - ');
}

function performanceContextFor(output: AnalysisOutput): string {
  const outputRows = rowsFor(output.result);
  if (!outputRows.length) return '';
  const parts = [
    `${formatNumber(performanceRowsFor(output).length)} van ${formatNumber(outputRows.length)} rijen`,
    'vast gesorteerd op totaal dossiermix',
  ];
  if (output.presentationLimit && output.presentationLimit < outputRows.length) parts.push(`top ${output.presentationLimit}`);
  return parts.join(' - ');
}

function appendFollowUpOutput(
  question: string,
  outputResult: LiveBiResult,
  view: ResultView,
  outputMetric = '',
  outputLimit: number | null = null,
  note = '',
): void {
  const output: AnalysisOutput = {
    id: `${Date.now()}-${Math.random().toString(16).slice(2)}`,
    question,
    result: outputResult,
    view,
    selectedMetric: outputMetric,
    presentationLimit: outputLimit,
    note,
  };

  if (!output.selectedMetric) output.selectedMetric = activeMetricFor(output);
  followUpOutputs.value = [...followUpOutputs.value, output];
}

function currentAnalysisOutput(): AnalysisOutput | null {
  if (!result.value) return null;
  return {
    id: 'main',
    question: query.value,
    result: result.value,
    view: resultView.value,
    selectedMetric: activeMetric.value,
    presentationLimit: presentationLimit.value,
  };
}

function reportOutputs(): AnalysisOutput[] {
  const current = currentAnalysisOutput();
  return current ? [current, ...followUpOutputs.value] : [];
}

function escapeHtml(value: unknown, column = ''): string {
  return formatValue(value, column)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

function escapeXml(value: unknown, column = ''): string {
  return excelValue(value, column)
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function excelValue(value: unknown, column = ''): string {
  if (value === null || typeof value === 'undefined') return '';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '';
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
  if (Array.isArray(value) || isPlainRecord(value)) return formatStructuredValue(value, column);
  if (typeof value === 'string') {
    const parsed = parsedStructuredString(value);
    return parsed ? formatStructuredValue(parsed, column) : value;
  }
  return String(value);
}

function excelCellType(value: unknown): 'Number' | 'Boolean' | 'String' {
  if (typeof value === 'number' && Number.isFinite(value)) return 'Number';
  if (typeof value === 'boolean') return 'Boolean';
  return 'String';
}

function excelCell(value: unknown, style = 'Text', column = ''): string {
  const type = excelCellType(value);
  return `<Cell ss:StyleID="${style}"><Data ss:Type="${type}">${escapeXml(value, column)}</Data></Cell>`;
}

function excelRow(values: unknown[], style = 'Text', columns: string[] = []): string {
  return `<Row>${values.map((value, index) => excelCell(value, style, columns[index] || '')).join('')}</Row>`;
}

function excelColumns(count: number): string {
  return Array.from({ length: Math.max(1, count) }, (_, index) => {
    const width = index === 0 ? 180 : index < 4 ? 150 : 120;
    return `<Column ss:AutoFitWidth="0" ss:Width="${width}"/>`;
  }).join('');
}

function excelColumnsForOutput(output: AnalysisOutput): string[] {
  const columns = allColumnsFor(output.result);
  const usefulColumns = columns.filter(column => !isIdColumn(column) && !shouldHideStructuredColumn(output.result, column));
  return usefulColumns.length ? usefulColumns : columns;
}

function excelSheetName(base: string, usedNames: Set<string>): string {
  const cleaned = (base || 'Overzicht')
    .replace(/[\[\]:*?/\\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 31) || 'Overzicht';

  let name = cleaned;
  let suffix = 2;
  while (usedNames.has(name.toLowerCase())) {
    const tail = ` ${suffix}`;
    name = `${cleaned.slice(0, 31 - tail.length)}${tail}`;
    suffix += 1;
  }

  usedNames.add(name.toLowerCase());
  return name;
}

function excelFileName(): string {
  const date = new Date().toISOString().slice(0, 10);
  const title = (result.value?.title || 'rapportage')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 48) || 'rapportage';
  return `nkc-bi-${title}-${date}.xls`;
}

function excelWorksheet(name: string, rowsXml: string[], columnCount: number): string {
  return `
    <Worksheet ss:Name="${escapeXml(name)}">
      <Table>
        ${excelColumns(columnCount)}
        ${rowsXml.join('\n')}
      </Table>
      <WorksheetOptions xmlns="urn:schemas-microsoft-com:office:excel">
        <FreezePanes/>
        <FrozenNoSplit/>
        <SplitHorizontal>6</SplitHorizontal>
        <TopRowBottomPane>6</TopRowBottomPane>
        <ActivePane>2</ActivePane>
      </WorksheetOptions>
    </Worksheet>`;
}

function excelWorkbookXml(): string {
  const outputs = reportOutputs();
  const usedNames = new Set<string>();
  const generatedAt = new Intl.DateTimeFormat('nl-NL', {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date());

  const summaryRows = [
    excelRow(['NKC BI Intelligence'], 'Title'),
    excelRow(['Excel export', `Gegenereerd op ${generatedAt}`], 'Subtle'),
    excelRow([]),
    excelRow(['Nr', 'Type', 'Titel', 'Vraag', 'Rijen', 'Weergave', 'Confidence'], 'Header'),
    ...outputs.map((output, index) => excelRow([
      index + 1,
      index === 0 ? 'Hoofdoverzicht' : `Doorvraag ${index}`,
      output.result.title || '',
      output.question,
      rowsFor(output.result).length,
      output.view,
      output.result.plan?.confidence ?? '',
    ])),
  ];

  const worksheets = [
    excelWorksheet(excelSheetName('Samenvatting', usedNames), summaryRows, 7),
    ...outputs.map((output, index) => {
      const columns = excelColumnsForOutput(output);
      const rows = rowsFor(output.result);
      const title = index === 0 ? output.result.title || 'Hoofdoverzicht' : output.question;
      const rowsXml = [
        excelRow(['NKC BI Intelligence'], 'Title'),
        excelRow([title], 'Title'),
        excelRow(['Vraag', output.question], 'Subtle'),
        excelRow(['Antwoord', answerLineFor(output.result) || ''], 'Subtle'),
        excelRow(['Rijen', rows.length], 'Subtle'),
        excelRow([]),
        excelRow(columns.map(prettyLabel), 'Header'),
        ...rows.map(row => excelRow(columns.map(column => row[column]), 'Text', columns)),
      ];
      return excelWorksheet(excelSheetName(`${index + 1} ${title}`, usedNames), rowsXml, Math.max(2, columns.length));
    }),
  ];

  return `<?xml version="1.0" encoding="UTF-8"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook
  xmlns="urn:schemas-microsoft-com:office:spreadsheet"
  xmlns:o="urn:schemas-microsoft-com:office:office"
  xmlns:x="urn:schemas-microsoft-com:office:excel"
  xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet"
  xmlns:html="http://www.w3.org/TR/REC-html40">
  <Styles>
    <Style ss:ID="Default" ss:Name="Normal">
      <Alignment ss:Vertical="Top" ss:WrapText="1"/>
      <Font ss:FontName="Inter" ss:Size="10" ss:Color="#00302E"/>
    </Style>
    <Style ss:ID="Title">
      <Alignment ss:Vertical="Center" ss:WrapText="1"/>
      <Font ss:FontName="Inter" ss:Size="16" ss:Bold="1" ss:Color="#00302E"/>
    </Style>
    <Style ss:ID="Subtle">
      <Alignment ss:Vertical="Top" ss:WrapText="1"/>
      <Font ss:FontName="Inter" ss:Size="10" ss:Color="#496B66"/>
    </Style>
    <Style ss:ID="Header">
      <Alignment ss:Vertical="Center" ss:WrapText="1"/>
      <Interior ss:Color="#00302E" ss:Pattern="Solid"/>
      <Font ss:FontName="Inter" ss:Size="10" ss:Bold="1" ss:Color="#FFFFFF"/>
    </Style>
    <Style ss:ID="Text">
      <Alignment ss:Vertical="Top" ss:WrapText="1"/>
      <Font ss:FontName="Inter" ss:Size="10" ss:Color="#00302E"/>
      <Borders>
        <Border ss:Position="Bottom" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#DCE8DF"/>
      </Borders>
    </Style>
  </Styles>
  ${worksheets.join('\n')}
</Workbook>`;
}

function reportMetricsHtml(output: AnalysisOutput): string {
  return summaryCardsFor(output.result).map(metric => `
    <article class="metric">
      <span>${escapeHtml(shortMetricLabel(metric.label))}</span>
      <strong>${escapeHtml(formatNumber(metric.value))}</strong>
    </article>
  `).join('');
}

function reportBarsHtml(output: AnalysisOutput): string {
  const rows = rankedRowsFor(output);
  const max = rankMaxFor(output);
  if (!rows.length) return '';

  return `
    <section class="report-bars">
      <h3>${escapeHtml(barChartTitleFor(output))}</h3>
      ${rows.map(item => `
        <div class="bar-line">
          <span>${escapeHtml(item.label)}</span>
          <i><b style="width:${Math.max(3, Math.round((item.value / max) * 100))}%"></b></i>
          <strong>${escapeHtml(formatNumber(item.value))}</strong>
        </div>
      `).join('')}
    </section>
  `;
}

function reportTableHtml(output: AnalysisOutput): string {
  const columns = displayColumnsFor(output.result);
  const reportRows = presentedRowsFor(output);
  if (!columns.length || !reportRows.length) return '<p class="muted">Geen tabeldata beschikbaar.</p>';

  return `
    <div class="report-table-wrap">
      <table>
        <thead>
          <tr>${columns.map(column => `<th>${escapeHtml(prettyLabel(column))}</th>`).join('')}</tr>
        </thead>
        <tbody>
          ${reportRows.map(row => `
            <tr>
              ${columns.map(column => `<td>${escapeHtml(row[column], column)}</td>`).join('')}
            </tr>
          `).join('')}
        </tbody>
      </table>
    </div>
  `;
}

function reportLimitationsHtml(output: AnalysisOutput): string {
  const limitations = output.result.plan?.limitations || [];
  if (!limitations.length && !output.note) return '';

  return `
    <section class="report-note">
      ${output.note ? `<p>${escapeHtml(output.note)}</p>` : ''}
      ${limitations.map(item => `<p>${escapeHtml(item)}</p>`).join('')}
    </section>
  `;
}

function reportSectionHtml(output: AnalysisOutput, index: number): string {
  const title = index === 0 ? output.result.title || 'Hoofdoverzicht' : output.question;
  const subtitle = index === 0 ? output.question : output.result.title || 'Doorvraag';

  return `
    <section class="report-section">
      <div class="section-head">
        <span>${index === 0 ? 'Hoofdoverzicht' : `Doorvraag ${index}`}</span>
        <h2>${escapeHtml(title)}</h2>
        <p>${escapeHtml(subtitle)}</p>
      </div>
      <div class="answer">${escapeHtml(answerLineFor(output.result) || 'Geen samenvatting beschikbaar.')}</div>
      <div class="metrics">${reportMetricsHtml(output)}</div>
      ${reportBarsHtml(output)}
      ${reportTableHtml(output)}
      ${reportLimitationsHtml(output)}
    </section>
  `;
}

function reportHtml(): string {
  const outputs = reportOutputs();
  const generatedAt = new Intl.DateTimeFormat('nl-NL', {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date());

  return `<!doctype html>
<html lang="nl">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>NKC BI rapportage</title>
  <style>
    @page {
      margin: 12mm;
      size: A4 portrait;
    }
    @font-face {
      font-family: "APK Futural";
      src: url("/fonts/APK-Futural-Regular.otf") format("opentype");
      font-weight: 400;
      font-style: normal;
      font-display: swap;
    }
    @font-face {
      font-family: "Inter";
      src: url("/fonts/Inter-VariableFont_opsz,wght.ttf") format("truetype");
      font-weight: 100 900;
      font-style: normal;
      font-display: swap;
    }
    * {
      box-sizing: border-box;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    html {
      background: #eef5e9;
    }
    body {
      background:
        linear-gradient(90deg, rgba(0, 48, 46, .035) 1px, transparent 1px),
        linear-gradient(0deg, rgba(0, 48, 46, .035) 1px, transparent 1px),
        #eef5e9;
      background-size: 48px 48px;
      color: #00302e;
      font-family: Inter, Public Sans, Arial, sans-serif;
      margin: 0;
      padding: 28px;
    }
    .report {
      background: #fff;
      border: 1px solid rgba(0, 48, 46, .12);
      border-radius: 12px;
      box-shadow: 0 28px 72px rgba(0, 48, 46, .1);
      margin: 0 auto;
      max-width: 1120px;
      overflow: hidden;
    }
    header {
      background:
        radial-gradient(circle at 86% 18%, rgba(22, 181, 150, .18), transparent 28%),
        linear-gradient(135deg, #00302e 0%, #003f3b 58%, #073934 100%);
      color: #fff;
      padding: 28px 30px 30px;
    }
    header span {
      color: #16b596;
      display: block;
      font-size: 12px;
      font-weight: 900;
      margin-bottom: 9px;
    }
    h1, h2, h3, p { margin: 0; }
    h1 {
      font-family: "APK Futural", Inter, sans-serif;
      font-size: 31px;
      font-weight: 400;
      line-height: 1.05;
    }
    header p {
      color: rgba(255,255,255,.78);
      margin-top: 10px;
    }
    .report-section {
      border-top: 1px solid rgba(0, 48, 46, .12);
      padding: 24px 30px 30px;
      break-inside: auto;
      page-break-inside: auto;
    }
    .section-head span {
      color: #16b596;
      display: block;
      font-size: 12px;
      font-weight: 900;
      margin-bottom: 7px;
    }
    .section-head h2 {
      font-family: "APK Futural", Inter, sans-serif;
      font-size: 25px;
      font-weight: 400;
      line-height: 1.1;
    }
    .section-head p {
      color: rgba(0,48,46,.62);
      font-size: 13px;
      font-weight: 700;
      margin-top: 8px;
    }
    .answer {
      background: #eff8f4;
      border: 1px solid rgba(0, 48, 46, .1);
      border-radius: 10px;
      font-weight: 900;
      margin-top: 18px;
      padding: 13px 14px;
    }
    .metrics {
      display: grid;
      gap: 10px;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      margin-top: 14px;
    }
    .metric {
      background: #fbfdf8;
      border: 1px solid rgba(0, 48, 46, .1);
      border-radius: 10px;
      padding: 12px;
      break-inside: avoid;
    }
    .metric span {
      color: rgba(0,48,46,.62);
      display: block;
      font-size: 11px;
      font-weight: 900;
    }
    .metric strong {
      display: block;
      font-family: "APK Futural", Inter, sans-serif;
      font-size: 29px;
      font-weight: 400;
      margin-top: 8px;
    }
    .report-bars {
      border: 1px solid rgba(0, 48, 46, .1);
      border-radius: 10px;
      margin-top: 14px;
      padding: 14px;
      break-inside: avoid;
    }
    .report-bars h3 {
      font-family: "APK Futural", Inter, sans-serif;
      font-size: 17px;
      font-weight: 400;
      margin-bottom: 10px;
    }
    .bar-line {
      align-items: center;
      display: grid;
      gap: 12px;
      grid-template-columns: minmax(160px, .8fr) minmax(160px, 1fr) minmax(44px, auto);
      min-height: 30px;
      break-inside: avoid;
    }
    .bar-line span {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .bar-line i {
      background: #edf3ea;
      border-radius: 999px;
      display: block;
      height: 11px;
      overflow: hidden;
    }
    .bar-line b {
      background: linear-gradient(90deg, #16b596, #8bd0dc);
      display: block;
      height: 100%;
    }
    .bar-line strong {
      background: #f4f8f1;
      border: 1px solid rgba(0, 48, 46, .08);
      border-radius: 8px;
      min-width: 38px;
      padding: 3px 7px;
      text-align: right;
    }
    .report-table-wrap {
      border: 1px solid rgba(0, 48, 46, .1);
      border-radius: 10px;
      margin-top: 14px;
      overflow: hidden;
    }
    table {
      border-collapse: collapse;
      table-layout: fixed;
      width: 100%;
    }
    thead { display: table-header-group; }
    tr {
      break-inside: avoid;
      page-break-inside: avoid;
    }
    th, td {
      border-bottom: 1px solid rgba(0, 48, 46, .08);
      font-size: 12px;
      line-height: 1.25;
      padding: 9px 10px;
      text-align: left;
      vertical-align: top;
      word-break: break-word;
    }
    th {
      background: #f4f8f1;
      color: rgba(0,48,46,.66);
      font-weight: 900;
    }
    tr:last-child td { border-bottom: 0; }
    .report-note {
      background: #fff8e8;
      border: 1px solid rgba(0, 48, 46, .1);
      border-radius: 10px;
      color: rgba(0,48,46,.68);
      display: grid;
      gap: 6px;
      font-size: 12px;
      margin-top: 14px;
      padding: 12px 14px;
      break-inside: avoid;
    }
    .muted { color: rgba(0,48,46,.62); margin-top: 14px; }
    .section-head,
    .answer,
    .metrics {
      break-inside: avoid;
      page-break-inside: avoid;
    }
    @media print {
      html,
      body {
        background:
          linear-gradient(90deg, rgba(0, 48, 46, .03) 1px, transparent 1px),
          linear-gradient(0deg, rgba(0, 48, 46, .03) 1px, transparent 1px),
          #eef5e9 !important;
        background-size: 42px 42px !important;
      }
      body {
        padding: 0;
      }
      .report {
        border: 1px solid rgba(0, 48, 46, .12);
        border-radius: 12px;
        box-shadow: none;
        max-width: none;
        overflow: visible;
        width: 100%;
      }
      header {
        border-radius: 12px 12px 0 0;
      }
      .report-section {
        padding: 20px 24px 24px;
      }
      .metrics {
        gap: 8px;
      }
      .metric strong {
        font-size: 26px;
      }
      .report-bars,
      .report-table-wrap,
      .report-note {
        margin-top: 12px;
      }
      th,
      td {
        font-size: 10.5px;
        padding: 7px 8px;
      }
    }
  </style>
</head>
<body>
  <main class="report">
    <header>
      <span>NKC BI Intelligence</span>
      <h1>BI rapportage</h1>
      <p>Gegenereerd op ${escapeHtml(generatedAt)} - ${outputs.length} overzicht${outputs.length === 1 ? '' : 'en'}</p>
    </header>
    ${outputs.map((output, index) => reportSectionHtml(output, index)).join('')}
  </main>
</body>
</html>`;
}

function exportReport(): void {
  if (!canExport.value) return;

  const html = reportHtml();
  const reportWindow = window.open('', '_blank');
  if (reportWindow) {
    reportWindow.document.open();
    reportWindow.document.write(html);
    reportWindow.document.close();
    reportWindow.focus();
    window.setTimeout(() => {
      const fontsReady = reportWindow.document.fonts?.ready || Promise.resolve();
      fontsReady
        .catch(() => undefined)
        .finally(() => reportWindow.print());
    }, 250);
    setNotice('Rapportage geopend. Kies in het printvenster voor opslaan als PDF.');
    return;
  }

  const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `nkc-bi-rapportage-${new Date().toISOString().slice(0, 10)}.html`;
  link.click();
  URL.revokeObjectURL(url);
  setNotice('Rapportage gedownload als HTML. Open dit bestand en sla via printen op als PDF.');
}

function exportExcel(): void {
  if (!canExport.value) return;

  const workbook = excelWorkbookXml();
  const blob = new Blob([workbook], { type: 'application/vnd.ms-excel;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = excelFileName();
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 500);
  setNotice('Excel-export gedownload met alle rijen uit het hoofdoverzicht en eventuele doorvragen.');
}

async function pickFollowUpSuggestion(question: string): Promise<void> {
  followUpQuery.value = question;
  followUpStatus.value = 'Suggestie ingevuld. Pas hem eventueel aan en druk op Vraag door.';
  await nextTick();
  followUpInput.value?.focus();
}

function selectMetricFromText(text: string): boolean {
  const found = metricFromText(text, numericColumns.value);
  if (found) {
    selectedMetric.value = found;
    return true;
  }

  return false;
}

function metricFromText(text: string, columns: string[]): string {
  const normalized = text.toLowerCase();
  const aliases: Array<[RegExp, string[]]> = [
    [/aangeboden.*short|short.*aangeboden/, ['aangeboden_shortlist_dossiers', 'aangeboden_shortlist_dossiers_2026']],
    [/geleverd.*short|short.*geleverd|daadwerkelijk/, ['geleverde_shortlist_dossiers', 'geleverde_shortlist_dossiers_2026']],
    [/aangeboden.*long|long.*aangeboden/, ['aangeboden_longlist_dossiers', 'aangeboden_longlist_dossiers_2026']],
    [/lijstweergav|views?\b|display|vertoning/, ['unieke_lijstweergaves', 'unieke_bezoekers_lijstweergaves', 'lijstweergaves']],
    [/profielclick|profiel click|profile click|profileclick|clicks? op.*profiel/, ['unieke_profielclicks', 'unieke_bezoekers_profielclicks', 'profielclicks']],
  ];

  for (const [pattern, candidates] of aliases) {
    if (!pattern.test(normalized)) continue;
    const found = candidates.find(column => columns.includes(column));
    if (found) return found;
  }

  return columns.find(column =>
    normalized.includes(column.toLowerCase()) ||
    normalized.includes(prettyLabel(column).toLowerCase()),
  ) || '';
}

function handlePresentationFollowUp(question: string): boolean {
  if (!result.value || !rows.value.length) return false;

  const normalized = question.toLowerCase();
  let handled = false;
  let outputView: ResultView = 'visual';
  let outputLimit: number | null = presentationLimit.value;
  let outputMetric = activeMetric.value;
  let outputNote = '';
  followUpStatus.value = '';

  if (/bron|aql|query|logica|uitleg|context|beperking|limitation/.test(normalized)) {
    outputView = 'source';
    handled = true;
  }

  if (/tabel|table|rijen|details/.test(normalized)) {
    outputView = 'table';
    handled = true;
  }

  if (/staaf|bar/.test(normalized)) {
    outputView = 'bar';
    handled = true;
  } else if (/visual|diagram|grafiek|chart|lijn|presentatie/.test(normalized)) {
    outputView = 'visual';
    handled = true;
  }

  if (/type klant|klanttype|customer type/.test(normalized) && /splits|verdeel|per|uitsplits/.test(normalized)) {
    outputView = 'visual';
    handled = true;
    outputNote = 'Dit overzicht is al per Type klant uitgesplitst: shortlist service (nkc) en longlist service (own).';
    followUpStatus.value = outputNote;
  }

  const topMatch = normalized.match(/top\s*(\d{1,3})/);
  if (topMatch) {
    outputLimit = Math.max(1, Math.min(100, Number(topMatch[1])));
    if (outputView === 'table' || outputView === 'source') outputView = 'visual';
    handled = true;
  }

  if (/alles|alle rijen|reset|volledig|toon alles/.test(normalized)) {
    outputLimit = rows.value.length;
    handled = true;
  }

  const textMetric = metricFromText(question, numericColumns.value);
  if (textMetric) {
    outputMetric = textMetric;
    if (!/staaf|bar/.test(normalized)) outputView = /tabel|table/.test(normalized) ? 'table' : 'visual';
    handled = true;
  }

  if (/sorteer|rangschik|ranking|hoogste|meeste|laagste|minste/.test(normalized)) {
    if (!/staaf|bar|tabel|table/.test(normalized)) outputView = 'visual';
    handled = true;
  }

  if (handled) {
    followUpQuery.value = '';
    appendFollowUpOutput(question, result.value, outputView, outputMetric, outputLimit, outputNote);
    if (!followUpStatus.value) followUpStatus.value = 'Vervolgweergave toegevoegd onder het originele overzicht.';
    setNotice(followUpStatus.value);
  }

  return handled;
}

function setNotice(message: string): void {
  notice.value = message;
  window.setTimeout(() => {
    if (notice.value === message) notice.value = '';
  }, 3200);
}

function startFavoriteDrag(id: string, event: DragEvent): void {
  draggedFavoriteId.value = id;
  dragOverFavoriteId.value = '';
  event.dataTransfer?.setData('text/plain', id);
  if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
}

function hoverFavoriteDropTarget(id: string): void {
  if (!draggedFavoriteId.value || draggedFavoriteId.value === id) return;
  dragOverFavoriteId.value = id;
}

function dropFavorite(targetId: string, event: DragEvent): void {
  const sourceId = draggedFavoriteId.value || event.dataTransfer?.getData('text/plain') || '';
  draggedFavoriteId.value = '';
  dragOverFavoriteId.value = '';
  if (!sourceId || sourceId === targetId) return;

  const sourceIndex = favorites.value.findIndex(item => item.id === sourceId);
  const targetIndex = favorites.value.findIndex(item => item.id === targetId);
  if (sourceIndex < 0 || targetIndex < 0) return;

  const next = [...favorites.value];
  const [item] = next.splice(sourceIndex, 1);
  next.splice(targetIndex, 0, item);
  persistFavorites(next);
  setNotice('Favorietenvolgorde bijgewerkt.');
}

function endFavoriteDrag(): void {
  draggedFavoriteId.value = '';
  dragOverFavoriteId.value = '';
}

function questionWithPeriod(periodPhrase: string): string {
  return `${periodBaseQuestion.value}\nPeriode: ${periodPhrase}`;
}

async function applyPeriod(periodPhrase: string): Promise<void> {
  const phrase = periodPhrase.trim();
  if (!phrase) {
    setNotice('Vul een periode in, bijvoorbeeld mei juni 2026.');
    return;
  }

  customPeriod.value = '';
  setNotice(`Periode toegepast: ${phrase}.`);
  await ask(questionWithPeriod(phrase));
}

function loadFavorites(): SavedOverview[] {
  try {
    const raw = window.localStorage.getItem(favoriteStorageKey);
    return raw ? JSON.parse(raw) as SavedOverview[] : [];
  } catch {
    return [];
  }
}

function persistFavorites(next: SavedOverview[]): void {
  favorites.value = next;
  window.localStorage.setItem(favoriteStorageKey, JSON.stringify(next));
}

async function checkConnection(): Promise<void> {
  isChecking.value = true;
  try {
    const response = await fetch('/api/arango/status', {
      method: 'GET',
      headers: { accept: 'application/json' },
    });
    status.value = await response.json() as ArangoConnectionStatus;
  } catch (err) {
    status.value = {
      ok: false,
      configured: false,
      message: err instanceof Error ? err.message : String(err),
    };
  } finally {
    isChecking.value = false;
  }
}

async function loadSession(): Promise<void> {
  try {
    const response = await fetch('/api/auth/me', {
      method: 'GET',
      headers: { accept: 'application/json' },
    });
    if (!response.ok) return;

    const body = await response.json() as AuthSession;
    sessionUser.value = body.user || null;
  } catch {
    sessionUser.value = null;
  }
}

async function logout(): Promise<void> {
  try {
    await fetch('/logout', { method: 'POST' });
  } finally {
    window.location.href = '/login';
  }
}

async function ask(question = query.value): Promise<void> {
  const cleanQuestion = question.trim();
  if (!cleanQuestion) return;

  query.value = cleanQuestion;
  activeQuestion.value = cleanQuestion;
  isAsking.value = true;
  isFollowUpAsking.value = false;
  followUpStatus.value = '';
  result.value = null;
  followUpOutputs.value = [];
  resultView.value = 'visual';
  presentationLimit.value = null;

  try {
    const response = await fetch('/api/bi/ask', {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ question: cleanQuestion, useProfile: true }),
    });
    result.value = await response.json() as LiveBiResult;
  } catch (err) {
    result.value = {
      ok: false,
      mode: 'error',
      message: err instanceof Error ? err.message : String(err),
    };
  } finally {
    isAsking.value = false;
  }
}

function followUpPrompt(question: string): string {
  const current = result.value;
  if (!current?.plan?.aql) return question;

  return [
    'Vervolgvraag op het vorige BI-overzicht.',
    `Vorige vraag: ${activeQuestion.value}`,
    `Vorige titel: ${current.title || 'onbekend'}`,
    `Beschikbare kolommen: ${allColumns.value.join(', ') || 'onbekend'}`,
    `Huidige sorteer/metric-context: ${resultContext.value || 'onbekend'}`,
    'Gebruik dezelfde definities en bronroute tenzij de vervolgvraag die expliciet verandert.',
    'Als de vervolgvraag alleen over weergave, diagram, sortering, top-N, tabel of bronlogica gaat, hoeft er geen nieuwe dataset bedacht te worden.',
    'Eerdere AQL als context:',
    current.plan.aql,
    `Nieuwe vervolgvraag: ${question}`,
  ].join('\n');
}

async function askFollowUp(question = followUpQuery.value): Promise<void> {
  const cleanQuestion = question.trim();
  if (!cleanQuestion) {
    followUpStatus.value = 'Typ eerst een vervolgvraag of klik op een suggestie.';
    followUpInput.value?.focus();
    return;
  }

  if (handlePresentationFollowUp(cleanQuestion)) {
    return;
  }

  followUpQuery.value = '';
  isAsking.value = true;
  isFollowUpAsking.value = true;
  followUpStatus.value = 'Vervolgvraag wordt verwerkt op basis van het huidige overzicht.';
  setNotice('Vervolgvraag wordt verwerkt op basis van het huidige overzicht.');

  try {
    const response = await fetch('/api/bi/ask', {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ question: followUpPrompt(cleanQuestion), useProfile: true }),
    });
    const next = await response.json() as LiveBiResult;

    if (next.ok) {
      appendFollowUpOutput(cleanQuestion, next, 'visual');
      activeQuestion.value = `${activeQuestion.value}\nVervolgvraag: ${cleanQuestion}`;
      followUpStatus.value = 'Vervolgvraag toegevoegd onder het originele overzicht.';
      setNotice(followUpStatus.value);
    } else {
      followUpStatus.value = next.message || 'Vervolgvraag kon niet betrouwbaar worden beantwoord. Huidig overzicht blijft staan.';
      setNotice(followUpStatus.value);
    }
  } catch (err) {
    followUpStatus.value = err instanceof Error ? err.message : String(err);
    setNotice(followUpStatus.value);
  } finally {
    isAsking.value = false;
    isFollowUpAsking.value = false;
  }
}

async function runFavorite(favorite: SavedOverview): Promise<void> {
  query.value = favorite.question;
  activeQuestion.value = favorite.question;
  isAsking.value = true;
  isFollowUpAsking.value = false;
  result.value = null;
  followUpOutputs.value = [];
  resultView.value = 'visual';
  presentationLimit.value = null;

  try {
    const response = await fetch('/api/bi/run-saved', {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        title: favorite.title,
        question: favorite.question,
        answerLabel: favorite.answerLabel,
        visualization: favorite.visualization,
        aql: favorite.aql,
      }),
    });
    result.value = await response.json() as LiveBiResult;
  } catch (err) {
    result.value = {
      ok: false,
      mode: 'error',
      message: err instanceof Error ? err.message : String(err),
    };
  } finally {
    isAsking.value = false;
  }
}

function saveCurrent(): void {
  const current = result.value;
  if (!current?.plan?.aql || !current.title || !current.visualization) return;

  const favorite: SavedOverview = {
    id: `${Date.now()}-${Math.random().toString(16).slice(2)}`,
    title: current.title,
    question: activeQuestion.value,
    answerLabel: current.answerLabel || current.title,
    visualization: current.visualization,
    aql: current.plan.aql,
    createdAt: new Date().toISOString(),
    collectionsUsed: current.plan.collectionsUsed || [],
  };

  const withoutDuplicate = favorites.value.filter(item => item.aql !== favorite.aql || item.question !== favorite.question);
  persistFavorites([favorite, ...withoutDuplicate].slice(0, 12));
  setNotice('Overzicht opgeslagen. Deze favoriet draait straks zonder LLM en met verse ArangoDB-data.');
}

function removeFavorite(id: string): void {
  persistFavorites(favorites.value.filter(item => item.id !== id));
}

function startRenameFavorite(favorite: SavedOverview): void {
  editingFavoriteId.value = favorite.id;
  editingFavoriteTitle.value = favorite.title;
}

function cancelRenameFavorite(): void {
  editingFavoriteId.value = '';
  editingFavoriteTitle.value = '';
}

function commitRenameFavorite(id: string): void {
  const title = editingFavoriteTitle.value.trim();
  if (!title) {
    cancelRenameFavorite();
    return;
  }

  persistFavorites(favorites.value.map(item =>
    item.id === id ? { ...item, title } : item,
  ));
  cancelRenameFavorite();
  setNotice('Favoriet hernoemd.');
}

function moveFavorite(id: string, direction: -1 | 1): void {
  const index = favorites.value.findIndex(item => item.id === id);
  const target = index + direction;
  if (index < 0 || target < 0 || target >= favorites.value.length) return;

  const next = [...favorites.value];
  const [item] = next.splice(index, 1);
  next.splice(target, 0, item);
  persistFavorites(next);
  setNotice('Favorietenvolgorde bijgewerkt.');
}

onMounted(() => {
  favorites.value = loadFavorites();
  void loadSession();
  void checkConnection();
});
</script>

<template>
  <div class="bi-page">
    <header class="topbar">
      <div class="brand">
        <NkcLogo variant="kort" :height="30" />
        <span>NKC BI</span>
      </div>
      <div class="topbar-actions">
        <button class="status-pill" type="button" @click="checkConnection">
          <i :class="`is-${connectionState}`"></i>
          {{ connectionLabel }}
        </button>
        <button v-if="sessionUser" class="session-pill" type="button" @click="logout">
          <span>{{ sessionUser.email }}</span>
          <strong>Uitloggen</strong>
        </button>
      </div>
    </header>

    <main class="shell">
      <aside class="favorites-rail" aria-label="Favorieten">
        <div class="rail-head">
          <span class="kicker">Favorieten</span>
          <strong>{{ favorites.length }}</strong>
        </div>

        <button class="save-current" type="button" :disabled="!canSave" @click="saveCurrent">
          Sla huidig overzicht op
        </button>

        <p v-if="notice" class="notice">{{ notice }}</p>

        <div class="favorite-list">
          <article
            v-for="favorite in favorites"
            :key="favorite.id"
            class="favorite-card"
            :class="{
              'is-dragging': draggedFavoriteId === favorite.id,
              'is-drop-target': dragOverFavoriteId === favorite.id,
            }"
            @dragenter.prevent="hoverFavoriteDropTarget(favorite.id)"
            @dragover.prevent="hoverFavoriteDropTarget(favorite.id)"
            @drop.prevent="dropFavorite(favorite.id, $event)"
          >
            <form
              v-if="editingFavoriteId === favorite.id"
              class="favorite-rename"
              @submit.prevent="commitRenameFavorite(favorite.id)"
            >
              <input
                v-model="editingFavoriteTitle"
                autocomplete="off"
                aria-label="Favorietnaam"
                @keydown.esc.prevent="cancelRenameFavorite"
              />
              <div>
                <button type="submit">Opslaan</button>
                <button type="button" @click="cancelRenameFavorite">Annuleer</button>
              </div>
            </form>

            <template v-else>
              <div class="favorite-row">
                <button
                  class="favorite-drag"
                  type="button"
                  draggable="true"
                  title="Sleep"
                  aria-label="Sleep favoriet"
                  @dragstart="startFavoriteDrag(favorite.id, $event)"
                  @dragend="endFavoriteDrag"
                >
                  <span></span>
                </button>
                <button class="favorite-run" type="button" title="Open favoriet" @click="runFavorite(favorite)">
                  <strong>{{ favorite.title }}</strong>
                </button>
                <div class="favorite-actions">
                  <button type="button" title="Hernoem" aria-label="Favoriet hernoemen" @click="startRenameFavorite(favorite)">Aa</button>
                  <button class="remove" type="button" title="Verwijder" aria-label="Favoriet verwijderen" @click="removeFavorite(favorite.id)">X</button>
                </div>
              </div>
            </template>
          </article>
          <p v-if="!favorites.length" class="empty-favorites">
            Nog geen favorieten. Sla straks je beste overzichten hier op.
          </p>
        </div>
      </aside>

      <section class="workspace">
        <section class="question-card">
          <div class="question-copy">
            <span class="kicker">Vraag aan ArangoDB</span>
            <h1>Wat wil je weten?</h1>
          </div>

          <form class="ask-form" @submit.prevent="ask()">
            <input v-model="query" autocomplete="off" aria-label="Vraag aan ArangoDB" />
            <button type="submit" :disabled="isAsking">
              {{ isAsking ? 'Analyseren' : 'Analyseer' }}
            </button>
          </form>
        </section>

        <section v-if="isAsking" class="loading">
          <span></span>
          <div>
            <strong>{{ isFollowUpAsking ? 'Vervolgvraag wordt verwerkt' : 'Dashboard wordt opgebouwd' }}</strong>
            <p>
              {{ isFollowUpAsking
                ? 'Het huidige overzicht blijft staan terwijl de agent de context uitbreidt.'
                : 'De agent plant AQL, haalt verse data op en vertaalt die naar een directie-overzicht.' }}
            </p>
          </div>
        </section>

        <section v-if="result" class="result-card" :class="{ 'is-error': !result.ok }">
          <div class="result-toolbar">
            <div>
              <span class="kicker">{{ result.mode === 'saved' ? 'Favoriet' : result.mode === 'llm' ? 'Live analyse' : result.mode }}</span>
              <h2>{{ result.title || 'Geen resultaat' }}</h2>
            </div>
            <div class="toolbar-actions">
              <button type="button" :class="{ active: resultView === 'visual' }" @click="resultView = 'visual'">Visual</button>
              <button type="button" :class="{ active: resultView === 'bar' }" @click="resultView = 'bar'">Staafdiagram</button>
              <button type="button" :class="{ active: resultView === 'table' }" @click="resultView = 'table'">Tabel</button>
              <button type="button" :class="{ active: resultView === 'source' }" @click="resultView = 'source'">Bronlogica</button>
              <button class="export-action" type="button" :disabled="!canExport" @click="exportReport">PDF</button>
              <button class="export-action" type="button" :disabled="!canExport" @click="exportExcel">Excel</button>
            </div>
          </div>

          <div v-if="result.ok" class="period-panel">
            <div class="period-head">
              <span class="kicker">Periode</span>
              <strong>{{ currentYear }}</strong>
            </div>
            <div class="period-actions">
              <button
                v-for="preset in periodPresets"
                :key="preset.label"
                type="button"
                :disabled="isAsking"
                @click="applyPeriod(preset.phrase)"
              >
                {{ preset.label }}
              </button>
              <form class="period-custom" @submit.prevent="applyPeriod(customPeriod)">
                <input
                  v-model="customPeriod"
                  autocomplete="off"
                  aria-label="Aangepaste periode"
                  placeholder="mei juni 2026"
                  :disabled="isAsking"
                />
                <button type="submit" :disabled="isAsking">Pas toe</button>
              </form>
            </div>
          </div>

          <p v-if="result.message" class="message">{{ result.message }}</p>
          <div v-if="answerLine" class="answer-strip">
            <span>Antwoord</span>
            <strong>{{ answerLine }}</strong>
          </div>
          <div v-if="summaryCards.length" class="metric-grid">
            <article v-for="(metric, index) in summaryCards" :key="metric.label" :class="`tone-${index % 4}`">
              <span>{{ shortMetricLabel(metric.label) }}</span>
              <strong>{{ formatNumber(metric.value) }}</strong>
            </article>
          </div>

          <div v-if="resultView === 'visual'" class="visual-board">
            <div v-if="numericColumns.length" class="metric-switch">
              <button
                v-for="column in numericColumns"
                :key="column"
                type="button"
                :class="{ active: activeMetric === column }"
                @click="selectedMetric = column"
              >
                {{ shortMetricLabel(column) }}
              </button>
            </div>

            <p v-if="resultContext" class="result-context">{{ resultContext }}</p>

            <div class="insight-layout">
              <div v-if="matrixRows.length" class="performance-panel">
                <div class="panel-head">
                  <div>
                    <span class="kicker">Prestatiematrix</span>
                    <strong>Leveranciers en dossierstatus</strong>
                  </div>
                  <span>{{ performanceContext }}</span>
                </div>

                <div class="performance-table">
                  <div class="perf-row perf-head">
                    <span>Leverancier</span>
                    <span v-for="column in matrixMetricColumns" :key="column">{{ shortMetricLabel(column) }}</span>
                    <span>Totaal</span>
                  </div>

                  <article v-for="row in matrixRows" :key="`${row.index}-${row.label}`" class="perf-row">
                    <strong class="supplier-name">{{ row.label }}</strong>
                    <div
                      v-for="(item, index) in row.values"
                      :key="item.column"
                      class="perf-metric"
                    >
                      <b>{{ formatNumber(item.value) }}</b>
                      <i>
                        <em
                          :class="metricToneClass(index)"
                          :style="{ width: `${Math.max(3, Math.round((item.value / (metricMaxima[item.column] || 1)) * 100))}%` }"
                        ></em>
                      </i>
                    </div>
                    <strong class="perf-total">{{ formatNumber(row.total) }}</strong>
                  </article>
                </div>
              </div>

              <div v-if="rankedRows.length" class="ranking-panel">
                <div class="ranking-head">
                  <div>
                    <span class="kicker">Ranking</span>
                    <strong>{{ shortMetricLabel(activeMetric) }}</strong>
                  </div>
                  <small>Top {{ rankedRows.length }}</small>
                </div>
                <div class="rank-list">
                  <article v-for="item in rankedRows" :key="`${item.index}-${item.label}`" class="rank-row">
                    <span>{{ item.label }}</span>
                    <i><b :style="{ width: `${Math.max(3, Math.round((item.value / rankMax) * 100))}%` }"></b></i>
                    <strong>{{ formatNumber(item.value) }}</strong>
                  </article>
                </div>
              </div>
            </div>

            <div v-if="!summaryCards.length && !rankedRows.length" class="soft-empty">
              Deze uitkomst heeft geen numerieke kolommen voor een diagram. Gebruik de tabelweergave of vraag om een andere uitsplitsing.
            </div>
          </div>

          <div v-if="resultView === 'bar'" class="bar-stage">
            <div class="panel-head">
              <div>
                <span class="kicker">Staafdiagram</span>
                <strong>{{ barChartTitle }}</strong>
              </div>
              <span>{{ resultContext }}</span>
            </div>
            <div class="bar-chart">
              <article v-for="item in rankedRows" :key="`${item.index}-${item.label}`" class="bar-row">
                <div>
                  <strong>{{ item.label }}</strong>
                  <span>{{ barChartTitle }}</span>
                </div>
                <i><b :style="{ width: `${Math.max(3, Math.round((item.value / rankMax) * 100))}%` }"></b></i>
                <strong>{{ formatNumber(item.value) }}</strong>
              </article>
            </div>
            <div v-if="!rankedRows.length" class="soft-empty">
              Geen numerieke waarden beschikbaar voor een staafdiagram.
            </div>
          </div>

          <div v-if="resultView === 'table'" class="table-stage">
            <div class="table-meta">
              <div>
                <span class="kicker">Datagrid</span>
                <strong>{{ resultContext }}</strong>
              </div>
              <span>{{ displayColumns.length }} kolommen</span>
            </div>
            <div v-if="presentedRows.length" class="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th v-for="column in displayColumns" :key="column" :class="{ numeric: numericColumns.includes(column) }">
                      {{ prettyLabel(column) }}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="(row, rowIndex) in presentedRows" :key="rowIndex">
                    <td
                      v-for="column in displayColumns"
                      :key="column"
                      :class="{ numeric: numericColumns.includes(column) }"
                    >
                      <span v-if="numericColumns.includes(column)" class="number-cell">
                        <strong>{{ formatValue(row[column], column) }}</strong>
                        <i>
                          <b
                            :class="metricToneClass(numericColumns.indexOf(column))"
                            :style="{ width: `${Math.max(3, Math.round(((numericValue(row, column) || 0) / (metricMaxima[column] || 1)) * 100))}%` }"
                          ></b>
                        </i>
                      </span>
                      <span v-else>{{ formatValue(row[column], column) }}</span>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
            <div v-else class="soft-empty">Geen rijen om te tonen.</div>
          </div>

          <div v-if="resultView === 'source'" class="source-drawer">
            <div class="source-grid">
              <article>
                <span class="kicker">Uitleg</span>
                <p>{{ result.plan?.explanation || 'Geen toelichting beschikbaar.' }}</p>
              </article>
              <article v-if="result.plan?.limitations?.length">
                <span class="kicker">Beperkingen</span>
                <p v-for="item in result.plan.limitations" :key="item">{{ item }}</p>
              </article>
            </div>
            <div v-if="result.plan?.collectionsUsed?.length" class="source-tags">
              <span v-for="collection in result.plan.collectionsUsed" :key="collection">{{ collection }}</span>
            </div>
            <pre v-if="result.plan?.aql">{{ result.plan.aql }}</pre>
          </div>

          <form class="follow-up" @submit.prevent="askFollowUp()">
            <label for="follow-up">Vraag door op dit resultaat</label>
            <div>
              <input
                id="follow-up"
                ref="followUpInput"
                v-model="followUpQuery"
                autocomplete="off"
                placeholder="Bijv. maak hiervan een staafdiagram, splits uit per type klant, of voeg meer context toe..."
              />
              <button type="submit" :disabled="isAsking">Vraag door</button>
            </div>
            <p v-if="followUpStatus" class="follow-up-status">{{ followUpStatus }}</p>
          </form>

          <div class="suggestions">
            <button
              v-for="item in followUpSuggestions"
              :key="item"
              type="button"
              @click="pickFollowUpSuggestion(item)"
            >
              {{ item }}
            </button>
          </div>
        </section>

        <section
          v-for="(output, outputIndex) in followUpOutputs"
          :key="output.id"
          class="result-card follow-up-output"
          :class="{ 'is-error': !output.result.ok }"
        >
          <div class="result-toolbar">
            <div>
              <span class="kicker">Doorvraag {{ outputIndex + 1 }}</span>
              <h2>{{ output.question }}</h2>
              <p class="output-subtitle">{{ output.result.title || 'Vervolgoutput' }}</p>
            </div>
            <div class="toolbar-actions">
              <button type="button" :class="{ active: output.view === 'visual' }" @click="output.view = 'visual'">Visual</button>
              <button type="button" :class="{ active: output.view === 'bar' }" @click="output.view = 'bar'">Staafdiagram</button>
              <button type="button" :class="{ active: output.view === 'table' }" @click="output.view = 'table'">Tabel</button>
              <button type="button" :class="{ active: output.view === 'source' }" @click="output.view = 'source'">Bronlogica</button>
            </div>
          </div>

          <p v-if="output.note" class="message">{{ output.note }}</p>
          <p v-if="output.result.message" class="message">{{ output.result.message }}</p>

          <div v-if="answerLineFor(output.result)" class="answer-strip">
            <span>Antwoord</span>
            <strong>{{ answerLineFor(output.result) }}</strong>
          </div>

          <div v-if="summaryCardsFor(output.result).length" class="metric-grid">
            <article v-for="(metric, index) in summaryCardsFor(output.result)" :key="metric.label" :class="`tone-${index % 4}`">
              <span>{{ shortMetricLabel(metric.label) }}</span>
              <strong>{{ formatNumber(metric.value) }}</strong>
            </article>
          </div>

          <div v-if="output.view === 'visual'" class="visual-board">
            <div v-if="numericColumnsFor(output.result).length" class="metric-switch">
              <button
                v-for="column in numericColumnsFor(output.result)"
                :key="column"
                type="button"
                :class="{ active: activeMetricFor(output) === column }"
                @click="output.selectedMetric = column"
              >
                {{ shortMetricLabel(column) }}
              </button>
            </div>

            <p v-if="resultContextFor(output)" class="result-context">{{ resultContextFor(output) }}</p>

            <div class="insight-layout">
              <div v-if="matrixRowsFor(output).length" class="performance-panel">
                <div class="panel-head">
                  <div>
                    <span class="kicker">Prestatiematrix</span>
                    <strong>Leveranciers en dossierstatus</strong>
                  </div>
                  <span>{{ performanceContextFor(output) }}</span>
                </div>

                <div class="performance-table">
                  <div class="perf-row perf-head">
                    <span>Leverancier</span>
                    <span v-for="column in matrixMetricColumnsFor(output)" :key="column">{{ shortMetricLabel(column) }}</span>
                    <span>Totaal</span>
                  </div>

                  <article v-for="row in matrixRowsFor(output)" :key="`${row.index}-${row.label}`" class="perf-row">
                    <strong class="supplier-name">{{ row.label }}</strong>
                    <div
                      v-for="(item, index) in row.values"
                      :key="item.column"
                      class="perf-metric"
                    >
                      <b>{{ formatNumber(item.value) }}</b>
                      <i>
                        <em
                          :class="metricToneClass(index)"
                          :style="{ width: `${Math.max(3, Math.round((item.value / (metricMaximaFor(output)[item.column] || 1)) * 100))}%` }"
                        ></em>
                      </i>
                    </div>
                    <strong class="perf-total">{{ formatNumber(row.total) }}</strong>
                  </article>
                </div>
              </div>

              <div v-if="rankedRowsFor(output).length" class="ranking-panel">
                <div class="ranking-head">
                  <div>
                    <span class="kicker">Ranking</span>
                    <strong>{{ shortMetricLabel(activeMetricFor(output)) }}</strong>
                  </div>
                  <small>Top {{ rankedRowsFor(output).length }}</small>
                </div>
                <div class="rank-list">
                  <article v-for="item in rankedRowsFor(output)" :key="`${item.index}-${item.label}`" class="rank-row">
                    <span>{{ item.label }}</span>
                    <i><b :style="{ width: `${Math.max(3, Math.round((item.value / rankMaxFor(output)) * 100))}%` }"></b></i>
                    <strong>{{ formatNumber(item.value) }}</strong>
                  </article>
                </div>
              </div>
            </div>
          </div>

          <div v-if="output.view === 'bar'" class="bar-stage">
            <div class="panel-head">
              <div>
                <span class="kicker">Staafdiagram</span>
                <strong>{{ barChartTitleFor(output) }}</strong>
              </div>
              <span>{{ resultContextFor(output) }}</span>
            </div>
            <div class="bar-chart">
              <article v-for="item in rankedRowsFor(output)" :key="`${item.index}-${item.label}`" class="bar-row">
                <div>
                  <strong>{{ item.label }}</strong>
                  <span>{{ barChartTitleFor(output) }}</span>
                </div>
                <i><b :style="{ width: `${Math.max(3, Math.round((item.value / rankMaxFor(output)) * 100))}%` }"></b></i>
                <strong>{{ formatNumber(item.value) }}</strong>
              </article>
            </div>
            <div v-if="!rankedRowsFor(output).length" class="soft-empty">
              Geen numerieke waarden beschikbaar voor een staafdiagram.
            </div>
          </div>

          <div v-if="output.view === 'table'" class="table-stage">
            <div class="table-meta">
              <div>
                <span class="kicker">Datagrid</span>
                <strong>{{ resultContextFor(output) }}</strong>
              </div>
              <span>{{ displayColumnsFor(output.result).length }} kolommen</span>
            </div>
            <div v-if="presentedRowsFor(output).length" class="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th v-for="column in displayColumnsFor(output.result)" :key="column" :class="{ numeric: numericColumnsFor(output.result).includes(column) }">
                      {{ prettyLabel(column) }}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="(row, rowIndex) in presentedRowsFor(output)" :key="rowIndex">
                    <td
                      v-for="column in displayColumnsFor(output.result)"
                      :key="column"
                      :class="{ numeric: numericColumnsFor(output.result).includes(column) }"
                    >
                      <span v-if="numericColumnsFor(output.result).includes(column)" class="number-cell">
                        <strong>{{ formatValue(row[column], column) }}</strong>
                        <i>
                          <b
                            :class="metricToneClass(numericColumnsFor(output.result).indexOf(column))"
                            :style="{ width: `${Math.max(3, Math.round(((numericValue(row, column) || 0) / (metricMaximaFor(output)[column] || 1)) * 100))}%` }"
                          ></b>
                        </i>
                      </span>
                      <span v-else>{{ formatValue(row[column], column) }}</span>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
            <div v-else class="soft-empty">Geen rijen om te tonen.</div>
          </div>

          <div v-if="output.view === 'source'" class="source-drawer">
            <div class="source-grid">
              <article>
                <span class="kicker">Uitleg</span>
                <p>{{ output.result.plan?.explanation || 'Geen toelichting beschikbaar.' }}</p>
              </article>
              <article v-if="output.result.plan?.limitations?.length">
                <span class="kicker">Beperkingen</span>
                <p v-for="item in output.result.plan.limitations" :key="item">{{ item }}</p>
              </article>
            </div>
            <div v-if="output.result.plan?.collectionsUsed?.length" class="source-tags">
              <span v-for="collection in output.result.plan.collectionsUsed" :key="collection">{{ collection }}</span>
            </div>
            <pre v-if="output.result.plan?.aql">{{ output.result.plan.aql }}</pre>
          </div>
        </section>
      </section>
    </main>
  </div>
</template>

<style scoped>
:global(body) {
  background: #f4f7f1;
}

.bi-page {
  --green: #00302e;
  --ink: #0a2c2a;
  --mint: #16b596;
  --cyan: #8bd0dc;
  --yellow: #ffda99;
  --peach: #ffb888;
  --paper: #fbfdf8;
  --panel: #ffffff;
  --line: rgba(0, 48, 46, 0.12);
  --soft: rgba(0, 48, 46, 0.62);
  --shadow: 0 12px 30px rgba(0, 48, 46, 0.055);
  color: var(--ink);
  min-height: 100vh;
}

button,
input {
  font: inherit;
}

button {
  cursor: pointer;
}

button:disabled {
  cursor: not-allowed;
  opacity: 0.45;
}

h1,
h2,
p {
  margin: 0;
}

h1,
h2 {
  font-family: "APK Futural", "Public Sans", sans-serif;
  font-weight: 400;
  letter-spacing: 0;
}

.topbar {
  align-items: center;
  background: rgba(251, 253, 248, 0.94);
  border-bottom: 1px solid var(--line);
  display: flex;
  justify-content: space-between;
  gap: 16px;
  margin: 0 auto;
  max-width: 1280px;
  padding: 10px 20px;
  position: sticky;
  top: 0;
  z-index: 20;
}

.brand,
.topbar-actions,
.status-pill,
.session-pill,
.toolbar-actions,
.metric-switch,
.suggestions,
.source-tags,
.legend {
  align-items: center;
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
}

.brand span {
  font-family: "APK Futural", "Public Sans", sans-serif;
  font-size: 15px;
}

.status-pill {
  background: #fff;
  border: 1px solid var(--line);
  border-radius: 12px;
  color: var(--ink);
  font-weight: 800;
  font-size: 14px;
  min-height: 36px;
  padding: 7px 12px;
}

.session-pill {
  background: rgba(255, 255, 255, 0.74);
  border: 1px solid var(--line);
  border-radius: 12px;
  color: var(--ink);
  cursor: pointer;
  font-size: 12px;
  min-height: 36px;
  padding: 5px 8px 5px 12px;
}

.session-pill span {
  color: var(--muted);
  max-width: 210px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.session-pill strong {
  background: #eef5ec;
  border-radius: 8px;
  color: var(--green);
  font-size: 11px;
  padding: 5px 8px;
}

.status-pill i {
  border-radius: 999px;
  display: inline-block;
  height: 10px;
  width: 10px;
}

.status-pill i.is-ok {
  background: var(--mint);
}

.status-pill i.is-error,
.status-pill i.is-missing {
  background: var(--peach);
}

.status-pill i.is-checking {
  background: var(--cyan);
}

.status-pill i.is-unknown {
  background: var(--yellow);
}

.shell {
  align-items: start;
  display: grid;
  gap: 16px;
  grid-template-columns: 260px minmax(0, 1fr);
  margin: 0 auto;
  max-width: 1280px;
  padding: 18px 20px 36px;
}

.favorites-rail {
  align-self: start;
  background: var(--paper);
  border: 1px solid var(--line);
  border-radius: 14px;
  box-shadow: 0 8px 22px rgba(0, 48, 46, 0.045);
  display: grid;
  gap: 14px;
  min-width: 0;
  padding: 14px;
  position: sticky;
  top: 70px;
}

.rail-head {
  align-items: center;
  display: flex;
  justify-content: space-between;
}

.rail-head strong {
  background: #fff;
  border: 1px solid var(--line);
  border-radius: 10px;
  min-width: 34px;
  padding: 6px 10px;
  text-align: center;
}

.kicker {
  color: var(--mint);
  display: block;
  font-size: 13px;
  font-weight: 800;
  letter-spacing: 0;
  text-transform: none;
}

.save-current,
.favorite-card button,
.ask-form button,
.follow-up button,
.toolbar-actions button,
.metric-switch button,
.suggestions button {
  border: 1px solid var(--line);
  border-radius: 12px;
  font-size: 14px;
  min-height: 38px;
  padding: 8px 12px;
}

.save-current,
.ask-form button,
.follow-up button {
  background: var(--green);
  border-color: var(--green);
  color: #fff;
  font-weight: 900;
}

.notice {
  background: var(--yellow);
  border-radius: 10px;
  color: var(--green);
  font-size: 13px;
  line-height: 1.35;
  padding: 12px;
}

.favorite-list {
  display: grid;
  gap: 10px;
}

.favorite-card {
  display: grid;
  gap: 8px;
  grid-template-columns: minmax(0, 1fr) auto;
}

.favorite-card button:first-child {
  background: #fff;
  color: var(--green);
  min-width: 0;
  border-radius: 12px;
  text-align: left;
}

.favorite-card strong,
.favorite-card span {
  display: block;
}

.favorite-card span,
.empty-favorites,
.message,
.loading p,
.blank-canvas p,
.source-drawer p {
  color: var(--soft);
  line-height: 1.45;
}

.favorite-card .remove {
  background: #f7fbf4;
  color: var(--green);
  min-height: 0;
  padding: 9px 10px;
}

.empty-favorites {
  background: rgba(255, 255, 255, 0.62);
  border: 1px dashed var(--line);
  border-radius: 12px;
  font-size: 14px;
  padding: 14px;
}

.workspace {
  display: grid;
  gap: 14px;
  min-width: 0;
}

.question-card,
.blank-canvas,
.loading,
.result-card {
  background: var(--paper);
  border: 1px solid var(--line);
  border-radius: 14px;
  box-shadow: var(--shadow);
  min-width: 0;
}

.question-card {
  align-items: center;
  background: var(--paper);
  color: var(--green);
  display: grid;
  gap: 12px;
  grid-template-columns: minmax(150px, 210px) minmax(0, 1fr);
  overflow: hidden;
  padding: 14px;
}

.question-card .kicker {
  color: var(--mint);
}

.question-copy {
  max-width: 760px;
}

.question-copy h1 {
  font-size: 22px;
  line-height: 1.05;
  margin-top: 5px;
}

.ask-form {
  background: #fff;
  border: 1px solid var(--line);
  border-radius: 14px;
  display: grid;
  gap: 10px;
  grid-template-columns: minmax(0, 1fr) auto;
  padding: 6px;
}

.ask-form input {
  background: transparent;
  border: 0;
  color: var(--green);
  font-size: 15px;
  min-height: 40px;
  min-width: 0;
  outline: 0;
  padding: 0 18px;
}

.blank-canvas,
.loading,
.result-card {
  padding: 18px;
}

.blank-canvas {
  min-height: 92px;
}

.blank-canvas h2 {
  font-size: 21px;
  line-height: 1.05;
  margin: 7px 0 8px;
}

.loading {
  align-items: center;
  display: flex;
  gap: 16px;
}

.loading span {
  animation: pulse 0.9s infinite alternate;
  background: var(--mint);
  border-radius: 999px;
  height: 18px;
  width: 18px;
}

.loading strong {
  display: block;
  font-family: "APK Futural", "Public Sans", sans-serif;
  font-size: 22px;
  font-weight: 400;
}

.result-card.is-error {
  background: #ffe6d4;
}

.follow-up-output {
  position: relative;
}

.follow-up-output::before {
  background: var(--mint);
  border-radius: 999px;
  content: "";
  height: 100%;
  left: -10px;
  opacity: 0.45;
  position: absolute;
  top: 0;
  width: 3px;
}

.output-subtitle {
  color: var(--soft);
  font-size: 13px;
  font-weight: 800;
  line-height: 1.35;
  margin-top: 8px;
}

.result-toolbar {
  align-items: flex-start;
  display: flex;
  gap: 20px;
  justify-content: space-between;
}

.result-toolbar h2 {
  font-size: clamp(24px, 2vw, 34px);
  line-height: 1;
  margin-top: 6px;
}

.toolbar-actions button,
.metric-switch button,
.suggestions button {
  background: #fff;
  color: var(--green);
  font-weight: 800;
}

.toolbar-actions button.active,
.metric-switch button.active {
  background: var(--green);
  border-color: var(--green);
  color: #fff;
}

.visual-board {
  display: grid;
  gap: 18px;
  margin-top: 24px;
}

.metric-grid {
  display: grid;
  gap: 14px;
  grid-template-columns: repeat(4, minmax(0, 1fr));
}

.metric-grid article {
  border: 1px solid var(--line);
  border-radius: 14px;
  min-width: 0;
  padding: 14px;
}

.metric-grid article.tone-0 {
  background: #dff4ef;
}

.metric-grid article.tone-1 {
  background: #e4f4f7;
}

.metric-grid article.tone-2 {
  background: #fff0d1;
}

.metric-grid article.tone-3 {
  background: #ffe2d0;
}

.metric-grid span {
  color: var(--soft);
  display: block;
  font-size: 13px;
  font-weight: 800;
}

.metric-grid strong {
  display: block;
  font-family: "APK Futural", "Public Sans", sans-serif;
  font-size: clamp(28px, 3vw, 44px);
  font-weight: 400;
  line-height: 0.95;
  margin-top: 12px;
}

.result-context {
  color: var(--soft);
  font-size: 14px;
  font-weight: 800;
  line-height: 1.35;
}

.ranking-panel {
  background: #fff;
  border: 1px solid var(--line);
  border-radius: 14px;
  overflow: hidden;
}

.chart-grid {
  display: grid;
  gap: 18px;
  grid-template-columns: minmax(0, 1.35fr) minmax(340px, 0.9fr);
}

.comparison-panel {
  background:
    linear-gradient(180deg, rgba(255, 255, 255, 0.94), rgba(251, 253, 248, 0.98));
  border: 1px solid var(--line);
  border-radius: 14px;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.7);
  overflow: hidden;
}

.comparison-head {
  align-items: flex-start;
  border-bottom: 1px solid var(--line);
  display: flex;
  gap: 18px;
  justify-content: space-between;
  padding: 14px 16px;
}

.comparison-head strong {
  display: block;
  font-family: "APK Futural", "Public Sans", sans-serif;
  font-size: 24px;
  font-weight: 400;
  line-height: 1.05;
  margin-top: 4px;
}

.legend {
  justify-content: flex-end;
}

.legend span {
  align-items: center;
  color: var(--soft);
  display: inline-flex;
  font-size: 12px;
  font-weight: 800;
  gap: 7px;
}

.legend span::before {
  border-radius: 999px;
  content: "";
  height: 9px;
  width: 9px;
}

.legend-0::before,
.segment-0 {
  background: var(--mint);
}

.legend-1::before,
.segment-1 {
  background: var(--cyan);
}

.legend-2::before,
.segment-2 {
  background: var(--yellow);
}

.legend-3::before,
.segment-3 {
  background: var(--peach);
}

.matrix-list {
  display: grid;
  gap: 8px;
  padding: 12px;
}

.matrix-row {
  display: grid;
  gap: 12px;
  grid-template-columns: minmax(150px, 0.55fr) minmax(300px, 1fr);
  min-height: 72px;
}

.matrix-label {
  min-width: 0;
}

.matrix-label strong,
.matrix-label span {
  display: block;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.matrix-label span {
  color: var(--soft);
  font-size: 12px;
  margin-top: 3px;
}

.matrix-detail {
  display: grid;
  gap: 8px;
  min-width: 0;
}

.stack-line {
  align-items: center;
  display: grid;
  gap: 12px;
  grid-template-columns: minmax(0, 1fr) minmax(34px, auto);
}

.stack-line > strong {
  color: var(--green);
  font-weight: 900;
  text-align: right;
}

.stack-track {
  align-self: center;
  background: #edf2eb;
  border-radius: 999px;
  display: flex;
  height: 24px;
  min-width: 28px;
  overflow: hidden;
  width: 100%;
}

.stack-track i {
  display: block;
  min-width: 0;
}

.matrix-values {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.matrix-values span {
  align-items: center;
  background: #f7fbf4;
  border: 1px solid rgba(0, 48, 46, 0.08);
  border-radius: 8px;
  color: var(--soft);
  display: inline-flex;
  font-size: 11px;
  font-weight: 800;
  gap: 5px;
  min-height: 24px;
  padding: 4px 7px;
}

.matrix-values span > i {
  border-radius: 999px;
  display: inline-block;
  height: 7px;
  width: 7px;
}

.matrix-values strong {
  color: var(--green);
  font-weight: 900;
}

.value-0 > i {
  background: var(--mint);
}

.value-1 > i {
  background: var(--cyan);
}

.value-2 > i {
  background: var(--yellow);
}

.value-3 > i {
  background: var(--peach);
}

.ranking-head {
  align-items: end;
  border-bottom: 1px solid var(--line);
  display: flex;
  justify-content: space-between;
  gap: 16px;
  padding: 14px 16px;
}

.ranking-head strong {
  font-family: "APK Futural", "Public Sans", sans-serif;
  font-size: 22px;
  font-weight: 400;
}

.rank-list {
  display: grid;
  gap: 2px;
  padding: 12px;
}

.rank-row {
  align-items: center;
  display: grid;
  gap: 14px;
  grid-template-columns: minmax(150px, 0.9fr) minmax(110px, 1fr) minmax(44px, auto);
  min-height: 44px;
  padding: 8px;
}

.rank-row span {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.rank-row i {
  background: #edf2eb;
  border-radius: 999px;
  display: block;
  height: 16px;
  overflow: hidden;
  min-width: 0;
}

.rank-row b {
  background: linear-gradient(90deg, var(--mint), var(--cyan));
  border-radius: inherit;
  display: block;
  height: 100%;
}

.rank-row strong {
  background: #f7fbf4;
  border: 1px solid rgba(0, 48, 46, 0.08);
  border-radius: 999px;
  color: var(--green);
  min-width: 34px;
  padding: 4px 8px;
  text-align: right;
}

.table-stage {
  background: #fff;
  border: 1px solid var(--line);
  border-radius: 14px;
  margin-top: 24px;
  overflow: auto;
}

table {
  border-collapse: collapse;
  min-width: 760px;
  width: 100%;
}

th,
td {
  border-bottom: 1px solid rgba(0, 48, 46, 0.08);
  font-size: 14px;
  padding: 15px 16px;
  text-align: left;
  vertical-align: top;
}

th {
  background: #f5f8f1;
  color: var(--soft);
  font-size: 12px;
  font-weight: 900;
  letter-spacing: 0.03em;
  position: sticky;
  text-transform: uppercase;
  top: 0;
}

tr:hover td {
  background: #fbfdf8;
}

.numeric {
  text-align: right;
}

.number-cell {
  background: #f3f8f4;
  border: 1px solid rgba(0, 48, 46, 0.08);
  border-radius: 8px;
  display: inline-block;
  font-weight: 900;
  min-width: 56px;
  padding: 6px 10px;
  text-align: center;
}

.source-drawer {
  display: grid;
  gap: 16px;
  margin-top: 24px;
}

.source-grid {
  display: grid;
  gap: 14px;
  grid-template-columns: repeat(2, minmax(0, 1fr));
}

.source-grid article,
.soft-empty {
  background: #fff;
  border: 1px solid var(--line);
  border-radius: 12px;
  padding: 16px;
}

.source-grid p + p {
  margin-top: 10px;
}

.source-tags span {
  background: #fff;
  border: 1px solid var(--line);
  border-radius: 999px;
  font-size: 12px;
  font-weight: 800;
  padding: 7px 10px;
}

pre {
  background: var(--green);
  border-radius: 12px;
  color: #fff;
  font-size: 12px;
  line-height: 1.5;
  margin: 0;
  max-height: 360px;
  overflow: auto;
  padding: 16px;
  white-space: pre-wrap;
}

.follow-up {
  border-top: 1px solid var(--line);
  display: grid;
  gap: 10px;
  margin-top: 24px;
  padding-top: 20px;
}

.follow-up label {
  color: var(--soft);
  font-size: 13px;
  font-weight: 900;
}

.follow-up div {
  background: #fff;
  border: 1px solid var(--line);
  border-radius: 14px;
  display: grid;
  gap: 8px;
  grid-template-columns: minmax(0, 1fr) auto;
  padding: 8px;
}

.follow-up input {
  background: transparent;
  border: 0;
  color: var(--green);
  min-height: 44px;
  min-width: 0;
  outline: 0;
  padding: 0 16px;
}

.suggestions {
  margin-top: 12px;
}

.suggestions button {
  background: #f7fbf4;
  font-size: 13px;
}

.soft-empty {
  color: var(--soft);
  line-height: 1.45;
}

@keyframes pulse {
  from { opacity: 0.35; transform: scale(0.86); }
  to { opacity: 1; transform: scale(1); }
}

@media (max-width: 1120px) {
  .shell,
  .metric-grid,
  .chart-grid,
  .source-grid {
    grid-template-columns: 1fr;
  }

  .favorites-rail {
    order: 2;
    position: static;
  }

  .workspace {
    order: 1;
  }
}

@media (max-width: 760px) {
  .topbar,
  .result-toolbar,
  .comparison-head,
  .ask-form,
  .follow-up div,
  .rank-row,
  .matrix-row {
    align-items: stretch;
    grid-template-columns: 1fr;
  }

  .topbar,
  .result-toolbar,
  .comparison-head {
    flex-direction: column;
  }

  .shell {
    padding: 14px;
  }

  .question-card,
  .blank-canvas,
  .loading,
  .result-card,
  .favorites-rail {
    border-radius: 22px;
    padding: 18px;
  }

  .question-card {
    grid-template-columns: 1fr;
  }

  .rank-row strong {
    text-align: left;
  }

  .stack-line {
    grid-template-columns: minmax(0, 1fr) auto;
  }
}

/* Executive BI layer */
:global(body) {
  background:
    linear-gradient(180deg, #f8faf4 0%, #f1f6ec 100%);
}

.bi-page {
  --line: rgba(0, 48, 46, 0.13);
  --soft: rgba(0, 48, 46, 0.58);
  --paper: #ffffff;
  --shadow: 0 18px 54px rgba(0, 48, 46, 0.07);
  background:
    linear-gradient(90deg, rgba(0, 48, 46, 0.035) 1px, transparent 1px),
    linear-gradient(180deg, rgba(0, 48, 46, 0.025) 1px, transparent 1px);
  background-size: 72px 72px;
}

.topbar {
  background: rgba(255, 255, 255, 0.95);
  max-width: none;
  padding: 10px max(22px, calc((100vw - 1440px) / 2));
}

.brand {
  gap: 12px;
}

.brand span {
  border-left: 1px solid var(--line);
  color: var(--green);
  font-family: "Public Sans", system-ui, sans-serif;
  font-size: 13px;
  font-weight: 900;
  padding-left: 12px;
}

.status-pill,
.session-pill,
.save-current,
.favorite-card button,
.ask-form,
.ask-form button,
.follow-up div,
.follow-up button,
.toolbar-actions,
.toolbar-actions button,
.metric-switch,
.metric-switch button,
.suggestions button,
.source-grid article,
.soft-empty,
.source-tags span,
pre {
  border-radius: 8px;
}

.shell {
  gap: 18px;
  grid-template-columns: 240px minmax(0, 1fr);
  max-width: 1440px;
  padding: 20px 18px 44px;
}

.favorites-rail,
.question-card,
.loading,
.result-card {
  background: #fff;
  border-radius: 8px;
  box-shadow: var(--shadow);
}

.favorites-rail {
  gap: 12px;
  padding: 14px;
  top: 64px;
}

.rail-head strong {
  border-radius: 8px;
  font-size: 14px;
  min-width: 32px;
  padding: 5px 9px;
}

.kicker {
  font-size: 12px;
  font-weight: 900;
}

.save-current,
.favorite-card button,
.ask-form button,
.follow-up button,
.toolbar-actions button,
.metric-switch button,
.suggestions button {
  min-height: 34px;
  padding: 7px 11px;
}

.save-current {
  font-size: 12px;
}

.favorite-card {
  grid-template-columns: 1fr;
  background:
    linear-gradient(180deg, rgba(255, 255, 255, 0.98) 0%, rgba(247, 251, 244, 0.95) 100%);
  border: 1px solid rgba(0, 48, 46, 0.11);
  border-radius: 8px;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.75);
  gap: 0;
  overflow: hidden;
  transition: border-color 0.16s ease, box-shadow 0.16s ease, opacity 0.16s ease, transform 0.16s ease;
}

.favorite-card.is-dragging {
  opacity: 0.42;
  transform: scale(0.985);
}

.favorite-card.is-drop-target {
  border-color: rgba(22, 181, 150, 0.62);
  box-shadow: 0 0 0 3px rgba(22, 181, 150, 0.1);
}

.favorite-row {
  align-items: center;
  display: grid;
  gap: 6px;
  grid-template-columns: 24px minmax(0, 1fr) auto;
  min-height: 50px;
  padding: 7px;
}

.favorite-drag {
  background: #f2f7ed !important;
  border: 1px solid rgba(0, 48, 46, 0.08) !important;
  cursor: grab;
  height: 26px;
  min-height: 26px !important;
  padding: 0 !important;
  width: 22px;
}

.favorite-drag:active {
  cursor: grabbing;
}

.favorite-drag span {
  background-image: radial-gradient(circle, rgba(0, 48, 46, 0.44) 1.2px, transparent 1.3px);
  background-size: 5px 5px;
  display: block;
  height: 15px;
  margin: 0 auto;
  width: 10px;
}

.favorite-run {
  background: transparent !important;
  border: 0 !important;
  color: var(--green);
  min-height: 0 !important;
  padding: 6px 4px !important;
  text-align: left;
  width: 100%;
}

.favorite-run strong {
  display: block;
  font-size: 13px;
  line-height: 1.25;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.favorite-actions {
  align-items: center;
  display: flex;
  gap: 4px;
  justify-content: flex-end;
}

.favorite-actions button,
.favorite-rename button {
  background: #f7fbf4;
  color: var(--green);
  font-size: 10px;
  font-weight: 900;
}

.favorite-actions button {
  border-radius: 7px;
  display: grid;
  height: 26px;
  line-height: 1;
  min-height: 26px !important;
  min-width: 28px;
  padding: 0 !important;
  place-items: center;
  width: 28px;
}

.favorite-actions button:disabled {
  opacity: 0.28;
}

.favorite-actions .remove {
  background: #fff4ec;
  color: #7d2e16;
}

.favorite-rename {
  display: grid;
  gap: 8px;
}

.favorite-rename input {
  background: #fff;
  border: 1px solid var(--line);
  border-radius: 8px;
  color: var(--green);
  min-height: 34px;
  outline: 0;
  padding: 7px 9px;
  width: 100%;
}

.favorite-rename div {
  display: grid;
  gap: 6px;
  grid-template-columns: 1fr 1fr;
}

.export-action {
  background: #e0f5ef !important;
  color: var(--green) !important;
}

.empty-favorites,
.notice {
  border-radius: 8px;
  font-size: 13px;
  padding: 12px;
}

.workspace {
  gap: 14px;
}

.question-card {
  grid-template-columns: 170px minmax(0, 1fr);
  padding: 12px;
}

.question-copy h1 {
  font-size: 21px;
  line-height: 1.05;
}

.ask-form {
  background: #fbfdf8;
  gap: 8px;
}

.ask-form input {
  font-size: 15px;
  min-height: 38px;
}

.ask-form button {
  min-width: 118px;
}

.loading,
.result-card {
  padding: 16px;
}

.loading strong {
  font-size: 20px;
}

.result-toolbar {
  align-items: center;
  border-bottom: 1px solid rgba(0, 48, 46, 0.08);
  padding-bottom: 14px;
}

.result-toolbar h2 {
  font-size: clamp(22px, 1.8vw, 30px);
  line-height: 1.08;
}

.toolbar-actions,
.metric-switch {
  background: #f4f8f1;
  border: 1px solid rgba(0, 48, 46, 0.08);
  gap: 4px;
  padding: 4px;
}

.toolbar-actions button,
.metric-switch button {
  background: transparent;
  border: 0;
  color: var(--soft);
  font-size: 13px;
  font-weight: 900;
}

.toolbar-actions button.active,
.metric-switch button.active {
  background: var(--green);
  box-shadow: 0 8px 16px rgba(0, 48, 46, 0.12);
  color: #fff;
}

.period-panel {
  align-items: center;
  background:
    linear-gradient(135deg, rgba(244, 248, 241, 0.94), rgba(255, 255, 255, 0.98));
  border: 1px solid rgba(0, 48, 46, 0.09);
  border-radius: 8px;
  display: grid;
  gap: 14px;
  grid-template-columns: auto minmax(0, 1fr);
  margin-top: 14px;
  padding: 10px;
}

.period-head {
  min-width: 86px;
}

.period-head strong {
  color: var(--green);
  display: block;
  font-family: "APK Futural", "Public Sans", sans-serif;
  font-size: 18px;
  font-weight: 400;
  line-height: 1;
  margin-top: 3px;
}

.period-actions {
  align-items: center;
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  justify-content: flex-end;
}

.period-actions > button,
.period-custom,
.period-custom button {
  border-radius: 8px;
}

.period-actions > button {
  background: #fff;
  border: 1px solid rgba(0, 48, 46, 0.09);
  color: var(--green);
  font-size: 12px;
  font-weight: 900;
  min-height: 30px;
  padding: 6px 9px;
}

.period-actions > button:hover,
.favorite-card:hover {
  border-color: rgba(22, 181, 150, 0.32);
}

.period-custom {
  align-items: center;
  background: #fff;
  border: 1px solid rgba(0, 48, 46, 0.09);
  display: grid;
  gap: 4px;
  grid-template-columns: minmax(116px, 1fr) auto;
  padding: 4px;
}

.period-custom input {
  background: transparent;
  border: 0;
  color: var(--green);
  font-size: 12px;
  min-height: 24px;
  outline: 0;
  padding: 0 6px;
}

.period-custom button {
  background: var(--green);
  border: 0;
  color: #fff;
  font-size: 11px;
  font-weight: 900;
  min-height: 24px;
  padding: 4px 8px;
}

.message {
  margin-top: 14px;
}

.answer-strip {
  align-items: center;
  background:
    linear-gradient(135deg, #00302e, #0a4a45);
  border-radius: 8px;
  color: #fff;
  display: flex;
  gap: 16px;
  justify-content: space-between;
  margin-top: 14px;
  min-height: 48px;
  padding: 12px 14px;
}

.answer-strip span {
  color: var(--cyan);
  font-size: 12px;
  font-weight: 900;
}

.answer-strip strong {
  font-size: 14px;
  font-weight: 900;
  line-height: 1.35;
  text-align: right;
}

.metric-grid {
  gap: 10px;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  margin-top: 12px;
}

.metric-grid article {
  border-radius: 8px;
  min-height: 82px;
  padding: 12px;
}

.metric-grid span {
  font-size: 12px;
}

.metric-grid strong {
  font-size: clamp(25px, 2.4vw, 34px);
  margin-top: 9px;
}

.visual-board {
  gap: 12px;
  margin-top: 14px;
}

.metric-switch {
  justify-self: start;
  max-width: 100%;
}

.result-context {
  font-size: 13px;
  margin-top: -2px;
}

.insight-layout {
  display: grid;
  gap: 14px;
  grid-template-columns: minmax(720px, 1fr) minmax(300px, 0.42fr);
  overflow-x: auto;
}

.performance-panel,
.ranking-panel,
.bar-stage {
  background: #fff;
  border: 1px solid var(--line);
  border-radius: 8px;
  overflow: hidden;
}

.panel-head,
.ranking-head,
.table-meta {
  align-items: center;
  background: #fbfdf8;
  border-bottom: 1px solid rgba(0, 48, 46, 0.09);
  display: flex;
  gap: 14px;
  justify-content: space-between;
  padding: 12px 14px;
}

.panel-head strong,
.ranking-head strong,
.table-meta strong {
  display: block;
  font-family: "APK Futural", "Public Sans", sans-serif;
  font-size: 20px;
  font-weight: 400;
  line-height: 1.05;
  margin-top: 3px;
}

.panel-head > span,
.ranking-head small,
.table-meta > span {
  color: var(--soft);
  font-size: 12px;
  font-weight: 900;
  text-align: right;
}

.performance-table {
  display: grid;
  min-width: 760px;
}

.perf-row {
  align-items: center;
  border-bottom: 1px solid rgba(0, 48, 46, 0.07);
  display: grid;
  gap: 12px;
  grid-auto-columns: minmax(122px, 0.7fr);
  grid-auto-flow: column;
  grid-template-columns: minmax(210px, 1.18fr);
  min-height: 54px;
  padding: 9px 14px;
}

.perf-row:last-child {
  border-bottom: 0;
}

.perf-head {
  background: #f4f8f1;
  color: var(--soft);
  font-size: 11px;
  font-weight: 900;
  min-height: 38px;
  text-transform: none;
}

.supplier-name {
  color: var(--green);
  font-size: 14px;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.perf-metric {
  display: grid;
  gap: 7px;
  min-width: 0;
}

.perf-metric b,
.perf-total {
  color: var(--green);
  font-size: 14px;
  font-weight: 900;
}

.perf-metric i,
.number-cell i {
  background: #edf3ea;
  border-radius: 999px;
  display: block;
  height: 5px;
  overflow: hidden;
}

.perf-metric em,
.number-cell b {
  border-radius: inherit;
  display: block;
  height: 100%;
}

.tone-bar-0 {
  background: var(--mint);
}

.tone-bar-1 {
  background: var(--cyan);
}

.tone-bar-2 {
  background: var(--yellow);
}

.tone-bar-3 {
  background: var(--peach);
}

.perf-total {
  background: #f4f8f1;
  border: 1px solid rgba(0, 48, 46, 0.08);
  border-radius: 8px;
  justify-self: start;
  min-width: 42px;
  padding: 5px 8px;
  text-align: center;
}

.ranking-head {
  align-items: flex-start;
}

.rank-list {
  gap: 0;
  padding: 8px;
}

.rank-row {
  gap: 10px;
  grid-template-columns: minmax(118px, 0.95fr) minmax(90px, 1fr) minmax(38px, auto);
  min-height: 38px;
  padding: 7px 6px;
}

.bar-stage {
  margin-top: 14px;
}

.bar-chart {
  display: grid;
  gap: 2px;
  padding: 10px;
}

.bar-row {
  align-items: center;
  display: grid;
  gap: 14px;
  grid-template-columns: minmax(220px, 0.9fr) minmax(280px, 1.4fr) minmax(48px, auto);
  min-height: 48px;
  padding: 8px 10px;
}

.bar-row div {
  min-width: 0;
}

.bar-row div strong,
.bar-row div span {
  display: block;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.bar-row div strong {
  color: var(--green);
  font-size: 14px;
}

.bar-row div span {
  color: var(--soft);
  font-size: 12px;
  font-weight: 800;
  margin-top: 3px;
}

.bar-row i {
  background: #edf3ea;
  border-radius: 999px;
  display: block;
  height: 18px;
  overflow: hidden;
}

.bar-row b {
  background: linear-gradient(90deg, var(--mint), var(--cyan));
  border-radius: inherit;
  display: block;
  height: 100%;
}

.bar-row > strong {
  background: #f4f8f1;
  border: 1px solid rgba(0, 48, 46, 0.08);
  border-radius: 8px;
  color: var(--green);
  font-size: 13px;
  min-width: 42px;
  padding: 5px 8px;
  text-align: right;
}

.rank-row span {
  font-size: 13px;
}

.rank-row i {
  height: 10px;
}

.rank-row strong {
  border-radius: 8px;
  font-size: 12px;
  min-width: 34px;
  padding: 4px 7px;
}

.table-stage {
  border-radius: 8px;
  margin-top: 14px;
  overflow: hidden;
}

.table-scroll {
  overflow: auto;
}

table {
  min-width: 820px;
}

th,
td {
  font-size: 13px;
  padding: 12px 14px;
}

th {
  background: #f4f8f1;
  letter-spacing: 0;
  text-transform: none;
}

.number-cell {
  align-items: end;
  background: transparent;
  border: 0;
  display: grid;
  gap: 7px;
  justify-items: end;
  min-width: 74px;
  padding: 0;
}

.number-cell strong {
  color: var(--green);
  font-size: 13px;
  font-weight: 900;
}

.number-cell i {
  width: min(84px, 100%);
}

.source-drawer,
.follow-up {
  margin-top: 16px;
}

.follow-up {
  padding-top: 16px;
}

.follow-up label {
  font-size: 12px;
}

.follow-up input {
  min-height: 38px;
}

.follow-up-status {
  color: var(--soft);
  font-size: 13px;
  font-weight: 800;
}

.suggestions {
  gap: 8px;
}

.suggestions button {
  font-size: 12px;
}

@media (max-width: 1180px) {
  .shell {
    grid-template-columns: 1fr;
    max-width: 1040px;
  }

  .favorites-rail {
    order: 2;
    position: static;
  }

  .workspace {
    order: 1;
  }

  .insight-layout {
    grid-template-columns: 1fr;
    overflow-x: visible;
  }

  .perf-row {
    grid-auto-columns: minmax(112px, 1fr);
  }
}

@media (max-width: 760px) {
  .topbar {
    padding: 10px 14px;
  }

  .shell,
  .question-card,
  .metric-grid {
    grid-template-columns: 1fr;
  }

  .question-card,
  .loading,
  .result-card,
  .favorites-rail {
    border-radius: 8px;
    padding: 14px;
  }

  .answer-strip,
  .panel-head,
  .ranking-head,
  .table-meta {
    align-items: flex-start;
    flex-direction: column;
  }

  .answer-strip strong,
  .panel-head > span,
  .ranking-head small,
  .table-meta > span {
    text-align: left;
  }

  .perf-row {
    grid-auto-flow: row;
    grid-template-columns: 1fr;
  }

  .performance-table {
    min-width: 0;
  }

  .bar-row {
    grid-template-columns: 1fr;
  }
}
</style>
