import path from 'node:path';

export const DASHBOARD_SECTION_PLACEMENTS = ['left', 'center', 'right'];
export const DASHBOARD_SECTION_WIDGET_TYPES = ['status', 'metrics', 'list', 'note'];
export const DASHBOARD_SECTION_DATA_SOURCES = ['custom', 'system', 'tasks', 'calendar', 'autonomy'];

const BLOCKED_PATH_PARTS = new Set([
  '.git',
  '.jasper-autonomy',
  'dist',
  'node_modules',
]);

const BLOCKED_FILE_NAMES = new Set([
  '.env',
  '.env.local',
  '.env.production',
  '.env.development',
  'package-lock.json',
]);

const ALLOWED_COMMANDS = new Set([
  'npm run build',
  'npm run dev',
  'codex exec',
  'claude -p',
]);

export function slugify(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48) || 'section';
}

export function createAutonomyId(prefix = 'auto') {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export function isSafeProjectPath(projectRoot, targetPath) {
  const root = path.resolve(projectRoot);
  const resolved = path.resolve(targetPath);
  return resolved === root || resolved.startsWith(`${root}${path.sep}`);
}

export function isProtectedProjectPath(relativePath) {
  const normalized = String(relativePath || '').replace(/\\/g, '/').replace(/^\/+/, '');
  if (!normalized || normalized.includes('..')) return true;

  const parts = normalized.split('/').filter(Boolean);
  if (parts.some(part => BLOCKED_PATH_PARTS.has(part))) return true;

  const name = parts[parts.length - 1] || '';
  if (BLOCKED_FILE_NAMES.has(name)) return true;
  if (name.startsWith('.env')) return true;

  return false;
}

export function isAllowedAutonomyCommand(command, args = []) {
  const normalized = [command, ...args].join(' ').replace(/\s+/g, ' ').trim();
  return [...ALLOWED_COMMANDS].some(allowed => normalized === allowed || normalized.startsWith(`${allowed} `));
}

export function sanitizeDashboardSection(input = {}, fallbackRequest = '') {
  const request = String(fallbackRequest || input.request || input.prompt || '').trim();
  const rawTitle = String(input.title || request || 'Autonomous Section').trim();
  const title = rawTitle.slice(0, 64) || 'Autonomous Section';
  const id = slugify(input.id || title);

  const placement = DASHBOARD_SECTION_PLACEMENTS.includes(input.placement) ? input.placement : 'right';
  const widgetType = DASHBOARD_SECTION_WIDGET_TYPES.includes(input.widgetType) ? input.widgetType : 'note';
  const dataSource = DASHBOARD_SECTION_DATA_SOURCES.includes(input.dataSource) ? input.dataSource : 'custom';
  const refreshSeconds = Math.max(0, Math.min(3600, Number(input.refreshSeconds || 0) || 0));

  const options = input.options && typeof input.options === 'object' && !Array.isArray(input.options)
    ? input.options
    : {};
  const summary = String(options.summary || request || 'Created by Jasper autonomy.').slice(0, 240);
  const items = Array.isArray(options.items)
    ? options.items.map(item => String(item).trim()).filter(Boolean).slice(0, 6)
    : [];
  const tone = ['cyan', 'emerald', 'amber', 'rose'].includes(options.tone) ? options.tone : 'cyan';

  return {
    id,
    title,
    placement,
    widgetType,
    dataSource,
    refreshSeconds,
    options: {
      summary,
      items,
      tone,
    },
    createdAt: input.createdAt || new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
}

export function validateDashboardSectionsPayload(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('Dashboard section payload must be an object.');
  }

  if (!Array.isArray(payload.sections)) {
    throw new Error('Dashboard section payload must include a sections array.');
  }

  const ids = new Set();
  const sections = payload.sections.map(section => {
    const sanitized = sanitizeDashboardSection(section);
    if (ids.has(sanitized.id)) {
      throw new Error(`Duplicate dashboard section id: ${sanitized.id}`);
    }
    ids.add(sanitized.id);
    return sanitized;
  });

  return {
    version: Number(payload.version || 1),
    sections,
  };
}
