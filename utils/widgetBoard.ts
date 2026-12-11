// The widget board: small cards Jasper puts on the Home screen by voice
// ("show my revenue as a chart", "move revenue to the top"). The layout is
// saved in this browser so it survives a restart.
//
// The board is saved in the JASPER folder (Widgets/board.json) through the
// local agent, so it survives a browser reset or reinstall. This browser's
// storage keeps a copy for a fast start and for when the helper is not
// running; the folder copy wins when both exist.
//
// Rule: charts only show numbers that came from a real tool result. The voice
// tool must name that source, and the card prints it, so a made-up number is
// easy to spot.
//
// Self-refreshing cards remember which connector tool their numbers came from
// and how to read them out of its result (a small "map"). The board re-runs
// that tool on a timer through the local agent's widget_data action, which
// only allows read-only tools that are switched On. No AI is involved in a
// refresh: the numbers are read straight out of the tool's JSON.

export type WidgetType = 'stat' | 'bar' | 'line' | 'funnel' | 'list' | 'brief';

export interface WidgetPoint { label: string; value: number }
export interface WidgetListItem { label: string; detail?: string }
export interface WidgetSection { heading: string; body: string }

export interface BoardWidget {
  id: string;
  type: WidgetType;
  title: string;
  source: string;
  updatedAt: string;
  // stat
  value?: number;
  unit?: string;
  change?: string;
  // bar, line, funnel
  points?: WidgetPoint[];
  // list
  items?: WidgetListItem[];
  // brief
  sections?: WidgetSection[];
  // self-refresh
  refresh?: WidgetRefresh;
  refreshedAt?: string;
  refreshError?: string;
}

// How to read a card's numbers out of a connector tool's JSON result.
export interface RefreshMap {
  path?: string;       // dot path to the list or number, e.g. "data" or "summary.total"
  labelKey?: string;   // field for each point's label (bar, line, funnel, list)
  valueKey?: string;   // field for each point's value; also summed for a stat
  detailKey?: string;  // list: field for the second line
  groupBy?: 'day' | 'week' | 'month' | ''; // treat labelKey as a date and add up per bucket
  aggregate?: 'sum' | 'count' | '';        // stat from a list, or how to combine a bucket
  scale?: number;      // multiply values, e.g. 0.01 for amounts in cents
  limit?: number;      // keep the last N points
}

export interface WidgetRefresh {
  toolId: string;
  argumentsJson: string;
  map: RefreshMap;
  everyMinutes: number;
}

export type FetchToolOutput = (toolId: string, argumentsJson: string) => Promise<string>;

export const WIDGET_TYPES: WidgetType[] = ['stat', 'bar', 'line', 'funnel', 'list', 'brief'];
const NUMERIC_TYPES: WidgetType[] = ['stat', 'bar', 'line', 'funnel'];
const STORAGE_KEY = 'jasper.widgetBoard.v1';
const MAX_WIDGETS = 12;
const MAX_POINTS = 24;

const text = (value: unknown, max = 120) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

const toNumber = (value: unknown): number | null => {
  const n = typeof value === 'number' ? value : Number(String(value ?? '').replace(/[,$£€%\s]/g, ''));
  return Number.isFinite(n) ? n : null;
};

const slug = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'widget';

function readPoints(raw: unknown, max = MAX_POINTS): WidgetPoint[] {
  const list = Array.isArray(raw) ? raw : raw && typeof raw === 'object' ? Object.entries(raw).map(([label, value]) => ({ label, value })) : [];
  return list.slice(0, max).map((item: any) => ({ label: text(item?.label ?? item?.name ?? item?.x, 40), value: toNumber(item?.value ?? item?.y ?? item?.count) }))
    .filter((item): item is WidgetPoint => Boolean(item.label) && item.value !== null);
}

// Turns the voice model's data into a safe widget, or explains what is wrong.
export function buildWidget(args: any, now = new Date()): { ok: true; widget: BoardWidget } | { ok: false; message: string } {
  const type = text(args?.type, 20).toLowerCase() as WidgetType;
  if (!WIDGET_TYPES.includes(type)) return { ok: false, message: `Widget type must be one of: ${WIDGET_TYPES.join(', ')}.` };
  const title = text(args?.title, 60);
  if (!title) return { ok: false, message: 'Give the widget a short title.' };
  const source = text(args?.source, 120);
  if (NUMERIC_TYPES.includes(type) && !source && !args?.refreshToolId) {
    return { ok: false, message: 'Say where the numbers came from (the tool result you read them from). Never make up numbers for a chart.' };
  }
  let data: any = args?.data;
  if (typeof args?.dataJson === 'string' && args.dataJson.trim()) {
    try { data = JSON.parse(args.dataJson); } catch { return { ok: false, message: 'dataJson is not valid JSON.' }; }
  }
  data = data ?? {};
  const widget: BoardWidget = { id: text(args?.widgetId, 40) || slug(title), type, title, source, updatedAt: now.toISOString() };
  if (args?.refreshToolId) {
    const refresh = buildRefresh(type, args);
    if ('message' in refresh) return { ok: false, message: refresh.message };
    widget.refresh = refresh.refresh;
    if (!widget.source) widget.source = refresh.refresh.toolId;
    // No numbers given: the first refresh fills the card.
    if (args?.data == null && !(typeof args?.dataJson === 'string' && args.dataJson.trim())) return { ok: true, widget };
  }

  if (type === 'stat') {
    const value = toNumber(data?.value ?? data);
    if (value === null) return { ok: false, message: 'A stat widget needs a number in data.value.' };
    widget.value = value;
    widget.unit = text(data?.unit, 12);
    widget.change = text(data?.change, 24);
  } else if (type === 'list') {
    const items = (Array.isArray(data) ? data : Array.isArray(data?.items) ? data.items : [])
      .slice(0, 12)
      .map((item: any) => typeof item === 'string' ? { label: text(item, 100) } : { label: text(item?.label ?? item?.title, 100), detail: text(item?.detail, 120) })
      .filter((item: WidgetListItem) => item.label);
    if (!items.length) return { ok: false, message: 'A list widget needs items, like [{"label":"...","detail":"..."}].' };
    widget.items = items;
  } else if (type === 'brief') {
    const sections = (Array.isArray(data) ? data : Array.isArray(data?.sections) ? data.sections : [])
      .slice(0, 6)
      .map((item: any) => ({ heading: text(item?.heading ?? item?.title, 60), body: text(item?.body ?? item?.text, 400) }))
      .filter((item: WidgetSection) => item.heading || item.body);
    if (!sections.length) return { ok: false, message: 'A brief widget needs sections, like [{"heading":"...","body":"..."}].' };
    widget.sections = sections;
  } else {
    const points = readPoints(Array.isArray(data) ? data : data?.points ?? data?.steps, type === 'funnel' ? 8 : MAX_POINTS);
    if (points.length < (type === 'funnel' ? 2 : 1)) return { ok: false, message: `A ${type} widget needs points, like [{"label":"Mon","value":12}].` };
    widget.points = points;
  }
  return { ok: true, widget };
}


// --- Self-refresh ------------------------------------------------------------

const MIN_REFRESH_MINUTES = 5;
const DEFAULT_REFRESH_MINUTES = 15;
const MAX_REFRESH_MINUTES = 24 * 60;

function parseMap(raw: unknown): RefreshMap | null {
  let value: any = raw;
  if (typeof raw === 'string') {
    if (!raw.trim()) return {};
    try { value = JSON.parse(raw); } catch { return null; }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value == null ? {} : null;
  const groupBy = ['day', 'week', 'month'].includes(value.groupBy) ? value.groupBy : '';
  const aggregate = ['sum', 'count'].includes(value.aggregate) ? value.aggregate : '';
  const scale = toNumber(value.scale);
  const limit = toNumber(value.limit);
  return {
    path: text(value.path, 120),
    labelKey: text(value.labelKey, 60),
    valueKey: text(value.valueKey, 60),
    detailKey: text(value.detailKey, 60),
    groupBy,
    aggregate,
    scale: scale && scale !== 0 && value.scale !== '' && value.scale != null ? scale : 1,
    limit: limit && limit > 0 ? Math.min(MAX_POINTS, Math.round(limit)) : MAX_POINTS,
  };
}

function buildRefresh(type: WidgetType, args: any): { refresh: WidgetRefresh } | { message: string } {
  if (type === 'brief') return { message: 'Brief cards cannot refresh themselves. Leave out refreshToolId.' };
  const toolId = text(args.refreshToolId, 160);
  if (!/^[^/\s]+\/[^/\s]+$/.test(toolId)) return { message: 'refreshToolId must be a connector tool id like "stripe/list_charges".' };
  let argumentsJson = typeof args.refreshArgumentsJson === 'string' && args.refreshArgumentsJson.trim() ? args.refreshArgumentsJson : '{}';
  try {
    const parsed = JSON.parse(argumentsJson);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error();
    argumentsJson = JSON.stringify(parsed);
  } catch {
    return { message: 'refreshArgumentsJson must be a JSON object.' };
  }
  if (argumentsJson.length > 4000) return { message: 'refreshArgumentsJson is too large.' };
  const map = parseMap(args.refreshMapJson ?? args.refreshMap);
  if (!map) return { message: 'refreshMapJson must be a JSON object.' };
  if (type !== 'stat' && !map.labelKey) return { message: 'refreshMapJson needs labelKey (the field used for each label).' };
  if (type !== 'stat' && type !== 'list' && !map.valueKey && map.aggregate !== 'count') return { message: 'refreshMapJson needs valueKey, or aggregate "count".' };
  const minutes = toNumber(args.refreshEveryMinutes);
  const everyMinutes = Math.max(MIN_REFRESH_MINUTES, Math.min(MAX_REFRESH_MINUTES, Math.round(minutes && minutes > 0 ? minutes : DEFAULT_REFRESH_MINUTES)));
  return { refresh: { toolId, argumentsJson, map, everyMinutes } };
}

// Tool results are text. Most connectors return JSON; some wrap it in prose.
export function parseToolJson(output: string): unknown {
  const raw = String(output || '').trim();
  try { return JSON.parse(raw); } catch { /* look for embedded JSON */ }
  const starts = [raw.indexOf('{'), raw.indexOf('[')].filter(index => index >= 0);
  for (const start of starts.sort((a, b) => a - b)) {
    const close = raw[start] === '{' ? '}' : ']';
    const end = raw.lastIndexOf(close);
    if (end > start) {
      try { return JSON.parse(raw.slice(start, end + 1)); } catch { /* try the next */ }
    }
  }
  return undefined;
}

function at(value: any, dotPath = ''): any {
  if (!dotPath) return value;
  return dotPath.split('.').filter(Boolean).reduce((current, key) => (current == null ? undefined : current[key]), value);
}

function toDate(value: unknown): Date | null {
  if (value == null || value === '') return null;
  const n = typeof value === 'number' ? value : /^\d+(\.\d+)?$/.test(String(value)) ? Number(value) : NaN;
  const date = Number.isFinite(n) ? new Date(n < 1e12 ? n * 1000 : n) : new Date(String(value));
  return Number.isNaN(date.getTime()) ? null : date;
}

function bucketFor(date: Date, groupBy: 'day' | 'week' | 'month') {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), groupBy === 'month' ? 1 : date.getUTCDate()));
  if (groupBy === 'week') d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  const label = groupBy === 'month'
    ? d.toLocaleDateString(undefined, { month: 'short', year: '2-digit', timeZone: 'UTC' })
    : d.toLocaleDateString(undefined, { month: 'numeric', day: 'numeric', timeZone: 'UTC' });
  return { key: d.getTime(), label: groupBy === 'week' ? `Wk ${label}` : label };
}

const numberOrNull = (value: unknown) => (value == null || value === '' ? null : toNumber(value));

// Reads fresh numbers for a card out of a tool's result.
export function widgetDataFromOutput(type: WidgetType, map: RefreshMap, output: string): { ok: true; fields: Partial<BoardWidget> } | { ok: false; message: string } {
  const data = parseToolJson(output);
  if (data === undefined) return { ok: false, message: 'The tool did not return data Jasper can read.' };
  const target = at(data, map.path);
  const scale = map.scale || 1;
  const round = (n: number) => Math.round(n * scale * 100) / 100;

  if (type === 'stat') {
    if (Array.isArray(target)) {
      if (map.aggregate === 'count' || !map.valueKey) return { ok: true, fields: { value: target.length } };
      const values = target.map(item => numberOrNull(at(item, map.valueKey))).filter((n): n is number => n !== null);
      return { ok: true, fields: { value: round(values.reduce((sum, n) => sum + n, 0)) } };
    }
    const value = numberOrNull(map.valueKey && target && typeof target === 'object' ? at(target, map.valueKey) : target);
    return value === null ? { ok: false, message: `No number found at "${map.path || '(top)'}".` } : { ok: true, fields: { value: round(value) } };
  }

  if (!Array.isArray(target)) return { ok: false, message: `No list found at "${map.path || '(top)'}".` };

  if (type === 'list') {
    const items = target.slice(0, 12)
      .map(item => ({ label: text(at(item, map.labelKey), 100), detail: map.detailKey ? text(at(item, map.detailKey), 120) : undefined }))
      .filter(item => item.label);
    return items.length ? { ok: true, fields: { items } } : { ok: false, message: `No "${map.labelKey}" fields found in the list.` };
  }

  const buckets = new Map<string, { label: string; value: number; order: number }>();
  target.forEach((item, index) => {
    const amount = map.aggregate === 'count' ? 1 : numberOrNull(at(item, map.valueKey));
    if (amount === null) return;
    let label = text(at(item, map.labelKey), 40);
    let order = index;
    if (map.groupBy) {
      const date = toDate(at(item, map.labelKey));
      if (!date) return;
      const bucket = bucketFor(date, map.groupBy);
      label = bucket.label;
      order = bucket.key;
    }
    if (!label) return;
    const existing = buckets.get(label);
    if (existing) existing.value += amount;
    else buckets.set(label, { label, value: amount, order });
  });
  let points = [...buckets.values()];
  if (map.groupBy) points.sort((a, b) => a.order - b.order);
  points = points.slice(-(map.limit || MAX_POINTS));
  if (points.length < (type === 'funnel' ? 2 : 1)) return { ok: false, message: 'The tool result had no usable points.' };
  return { ok: true, fields: { points: points.map(point => ({ label: point.label, value: round(point.value) })) } };
}

// A card that lists Work Brain to-dos ("From: workBrain.todos", or one that
// refreshes from a Work Brain to-do tool). Home's own To-dos card shows the
// same list live, so Home leaves this card out. It stays saved on the board.
// Charts and numbers built from the same source still show: the To-dos card
// does not replace them.
export function isWorkBrainTodoWidget(widget: BoardWidget) {
  if (widget.type !== 'list' && widget.type !== 'brief') return false;
  const squash = (value: unknown) => String(value ?? '').toLowerCase().replace(/[^a-z]/g, '');
  return [widget.source, widget.refresh?.toolId].some(value => /workbrain.*todo/.test(squash(value)));
}

export function isRefreshDue(widget: BoardWidget, now = Date.now()) {
  if (!widget.refresh) return false;
  const last = Date.parse(widget.refreshedAt || '') || 0;
  return now - last >= widget.refresh.everyMinutes * 60000;
}

// Re-runs a card's tool and updates it. Keeps the old numbers on failure.
export async function refreshWidget(id: string, fetchOutput: FetchToolOutput, now = new Date()): Promise<{ ok: boolean; message: string }> {
  const widget = widgetBoard.snapshot().find(item => item.id === id);
  if (!widget?.refresh) return { ok: false, message: 'That card does not refresh itself.' };
  let result: ReturnType<typeof widgetDataFromOutput>;
  try {
    result = widgetDataFromOutput(widget.type, widget.refresh.map, await fetchOutput(widget.refresh.toolId, widget.refresh.argumentsJson));
  } catch (error) {
    result = { ok: false, message: error instanceof Error ? error.message : String(error) };
  }
  const stamp = now.toISOString();
  if ('message' in result) {
    widgetBoard.patch(id, { refreshedAt: stamp, refreshError: text(result.message, 200) });
    return { ok: false, message: result.message };
  }
  widgetBoard.patch(id, { ...result.fields, refreshedAt: stamp, refreshError: '', updatedAt: stamp });
  return { ok: true, message: `${widget.title} refreshed.` };
}

// --- Store -----------------------------------------------------------------

// Read on first use, not while this file loads: saved settings may still be on
// their way back from Jasper's helper at that point (see utils/uiSettingsSync).
let loaded: BoardWidget[] | null = null;
const board = () => (loaded ??= load());
const listeners = new Set<() => void>();

function load(): BoardWidget[] {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(STORAGE_KEY) : null;
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter(item => item && WIDGET_TYPES.includes(item.type) && item.id).slice(0, MAX_WIDGETS) : [];
  } catch {
    return [];
  }
}

function commit(next: BoardWidget[], replay?: () => void) {
  loaded = next;
  if (replayingEdits) return;
  if (replay) pendingEdits.push(replay);
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(next)); } catch { /* private window: keep in memory */ }
  for (const listener of listeners) listener();
  if (replay) scheduleSave();
}

// --- Saving to the JASPER folder ------------------------------------------------

export interface BoardPersistence {
  load(): Promise<{ exists: boolean; unreadable?: boolean; widgets: BoardWidget[] }>;
  save(widgets: BoardWidget[]): Promise<void>;
}

const SAVE_DELAY_MS = 600;
const RETRY_DELAY_MS = 15000;
let persistence: BoardPersistence | null = null;
let saveTimer: ReturnType<typeof setTimeout> | null = null;
let dirty = false;
let saving: Promise<void> | null = null;
// An unavailable or unreadable folder must never receive the browser's cache.
let folderReady = false;
let replayingEdits = false;
let pendingEdits: Array<() => void> = [];

function scheduleSave(delay = SAVE_DELAY_MS) {
  dirty = true;
  if (!persistence || !folderReady) return;
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => { saveTimer = null; void flushSave(); }, delay);
}

async function flushSave() {
  if (!persistence || !folderReady || !dirty) return;
  if (saving) { scheduleSave(); return; }
  const adapter = persistence;
  const edits = pendingEdits;
  const count = edits.length;
  const snapshot = board();
  dirty = false;
  const write = (async () => {
    try {
      await adapter.save(snapshot);
      edits.splice(0, count); // Changes made during this write still need saving.
    } catch {
      if (edits === pendingEdits) scheduleSave(RETRY_DELAY_MS);
    }
  })();
  saving = write;
  await write;
  if (saving === write) saving = null;
}

// Loads the saved board, then keeps saving changes. Safe to call again (for
// example when the helper restarts); the latest call wins.
export async function connectBoardPersistence(next: BoardPersistence): Promise<'loaded' | 'migrated' | 'empty' | 'unreadable' | 'offline' | 'kept-local'> {
  persistence = next;
  folderReady = false;
  // Reading before an outstanding save finishes can resurrect its old snapshot.
  if (saving) await saving;
  if (persistence !== next) return 'offline';
  let remote: Awaited<ReturnType<BoardPersistence['load']>>;
  try {
    remote = await next.load();
  } catch {
    return 'offline';
  }
  if (persistence !== next) return 'offline';
  if (remote.unreadable) return 'unreadable';
  folderReady = true;
  if (!remote.exists) {
    if (!board().length && !dirty) return 'empty';
    // First run with the folder: move this browser's board into it.
    scheduleSave(0);
    return 'migrated';
  }
  loaded = remote.widgets.filter(item => item && WIDGET_TYPES.includes(item.type) && item.id).slice(0, MAX_WIDGETS);
  // Replay everything the folder has not yet acknowledged, including failed saves.
  replayingEdits = true;
  try { for (const edit of pendingEdits) edit(); }
  finally { replayingEdits = false; }
  commit(board());
  if (dirty) {
    scheduleSave();
    return 'kept-local';
  }
  return 'loaded';
}

// Test hook: forget the folder connection and any pending save.
export function disconnectBoardPersistence() {
  persistence = null;
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = null;
  dirty = false;
  saving = null;
  folderReady = false;
  pendingEdits = [];
}

export const flushBoardSave = flushSave;

export const widgetBoard = {
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  },
  snapshot: () => board(),
  find(idOrTitle: string): BoardWidget | null {
    const needle = text(idOrTitle, 80).toLowerCase();
    if (!needle) return null;
    return board().find(item => item.id === needle)
      || board().find(item => item.title.toLowerCase() === needle)
      || board().find(item => item.title.toLowerCase().includes(needle) || needle.includes(item.title.toLowerCase()))
      || null;
  },
  // Same id or title replaces the old card in place; new cards go on top.
  upsert(widget: BoardWidget) {
    const existing = board().findIndex(item => item.id === widget.id || item.title.toLowerCase() === widget.title.toLowerCase());
    if (existing >= 0) {
      const next = [...board()];
      const old = board()[existing];
      const keepRefresh = !widget.refresh && old.refresh && old.type === widget.type;
      next[existing] = { ...widget, id: old.id, ...(keepRefresh ? { refresh: old.refresh, refreshedAt: old.refreshedAt } : {}) };
      commit(next, () => widgetBoard.upsert(widget));
      return 'updated';
    }
    commit([widget, ...board()].slice(0, MAX_WIDGETS), () => widgetBoard.upsert(widget));
    return 'added';
  },
  // position: "top", "bottom", "up", "down", or a 1-based slot number.
  move(id: string, position: string | number) {
    const from = board().findIndex(item => item.id === id);
    if (from < 0) return false;
    const raw = String(position ?? '').trim().toLowerCase();
    let to = from;
    if (raw === 'top' || raw === 'first') to = 0;
    else if (raw === 'bottom' || raw === 'last') to = board().length - 1;
    else if (raw === 'up') to = from - 1;
    else if (raw === 'down') to = from + 1;
    else if (Number.isFinite(Number(raw)) && raw) to = Number(raw) - 1;
    to = Math.max(0, Math.min(board().length - 1, to));
    const next = [...board()];
    const [item] = next.splice(from, 1);
    next.splice(to, 0, item);
    commit(next, () => widgetBoard.move(id, position));
    return true;
  },
  patch(id: string, fields: Partial<BoardWidget>) {
    const index = board().findIndex(item => item.id === id);
    if (index < 0) return false;
    const next = [...board()];
    next[index] = { ...next[index], ...fields, id };
    commit(next, () => widgetBoard.patch(id, fields));
    return true;
  },
  remove(id: string) {
    const next = board().filter(item => item.id !== id);
    if (next.length === board().length) return false;
    commit(next, () => widgetBoard.remove(id));
    return true;
  },
  clear() { commit([], () => widgetBoard.clear()); },
};

// Voice tool: showWidget. fetchOutput runs a connector tool for refreshes.
export async function executeWidgetTool(args: any, fetchOutput?: FetchToolOutput): Promise<string> {
  const operation = text(args?.operation || 'show', 20).toLowerCase();
  if (operation === 'list') {
    const items = widgetBoard.snapshot();
    return items.length
      ? `Widgets on Home, top to bottom: ${items.map((item, index) => `${index + 1}. ${item.title} (${item.type}, id ${item.id}${item.refresh ? `, refreshes every ${item.refresh.everyMinutes} min` : ''})`).join('; ')}.`
      : 'There are no widgets on Home.';
  }
  if (operation === 'clear') {
    widgetBoard.clear();
    return 'Widgets cleared.';
  }
  if (operation === 'move' || operation === 'remove' || operation === 'refresh') {
    const target = widgetBoard.find(args?.widgetId || args?.title);
    if (!target) return 'No widget matches that. List the widgets first.';
    if (operation === 'remove') {
      widgetBoard.remove(target.id);
      return `Removed ${target.title}.`;
    }
    if (operation === 'refresh') {
      if (!target.refresh) return `${target.title} does not refresh itself. Fetch new numbers with a tool and show it again with the same title.`;
      if (!fetchOutput) return 'Refreshing is not available right now.';
      return (await refreshWidget(target.id, fetchOutput)).message;
    }
    widgetBoard.move(target.id, args?.position ?? 'top');
    const place = widgetBoard.snapshot().findIndex(item => item.id === target.id) + 1;
    return `${target.title} is now number ${place} on Home.`;
  }
  if (operation !== 'show') return 'Use operation show, move, remove, refresh, list or clear.';
  const built = buildWidget(args);
  if ('message' in built) return built.message;
  const hasData = built.widget.value !== undefined || Boolean(built.widget.points?.length || built.widget.items?.length || built.widget.sections?.length);
  const outcome = widgetBoard.upsert(built.widget);
  const id = widgetBoard.find(built.widget.title)?.id || built.widget.id;
  if (args?.position) widgetBoard.move(id, args.position);
  const verb = outcome === 'added' ? 'Showing' : 'Updated';
  if (!built.widget.refresh) return `${verb} ${built.widget.title} on Home.`;

  // Test the refresh now, so a wrong tool or map is caught while the user is here.
  const first = fetchOutput
    ? await refreshWidget(id, fetchOutput)
    : { ok: false, message: 'Refreshing is not available right now.' };
  if (first.ok) return `${verb} ${built.widget.title} on Home. It refreshes itself every ${built.widget.refresh.everyMinutes} minutes.`;
  if (!hasData && outcome === 'added') {
    widgetBoard.remove(id);
    return `Could not fill ${built.widget.title}: ${first.message} Nothing was added. Check the tool id, its arguments and refreshMapJson against the tool's real output.`;
  }
  return `${verb} ${built.widget.title} on Home, but auto-refresh could not read the tool's data: ${first.message} The card keeps the numbers you gave; fix refreshMapJson and show it again.`;
}
