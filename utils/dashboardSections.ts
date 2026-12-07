import { DashboardSection } from '../types';

const VALID_PLACEMENTS = new Set(['left', 'center', 'right']);
const VALID_WIDGET_TYPES = new Set(['status', 'metrics', 'list', 'note']);
const VALID_DATA_SOURCES = new Set(['custom', 'system', 'tasks', 'calendar', 'autonomy']);

const cleanString = (value: unknown, fallback: string, maxLength: number) => {
  const text = String(value || '').trim();
  return (text || fallback).slice(0, maxLength);
};

export const sanitizeDashboardSection = (value: any): DashboardSection | null => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;

  const id = cleanString(value.id, '', 64).replace(/[^a-z0-9-]/gi, '-').toLowerCase();
  const title = cleanString(value.title, 'Autonomous Section', 64);
  if (!id || !title) return null;

  const options = value.options && typeof value.options === 'object' && !Array.isArray(value.options)
    ? value.options
    : {};

  return {
    id,
    title,
    placement: VALID_PLACEMENTS.has(value.placement) ? value.placement : 'right',
    widgetType: VALID_WIDGET_TYPES.has(value.widgetType) ? value.widgetType : 'note',
    dataSource: VALID_DATA_SOURCES.has(value.dataSource) ? value.dataSource : 'custom',
    refreshSeconds: Math.max(0, Math.min(3600, Number(value.refreshSeconds || 0) || 0)),
    options: {
      summary: cleanString(options.summary, 'Created by Jasper autonomy.', 240),
      items: Array.isArray(options.items)
        ? options.items.map((item: unknown) => String(item).trim()).filter(Boolean).slice(0, 6)
        : [],
      tone: ['cyan', 'emerald', 'amber', 'rose'].includes(options.tone) ? options.tone : 'cyan',
    },
    createdAt: cleanString(value.createdAt, new Date().toISOString(), 40),
    updatedAt: cleanString(value.updatedAt, new Date().toISOString(), 40),
  };
};

export const fetchDashboardSections = async (): Promise<DashboardSection[]> => {
  const response = await fetch(`/dashboard-sections.json?ts=${Date.now()}`, { cache: 'no-store' });
  if (!response.ok) throw new Error(`Dashboard sections unavailable (${response.status})`);

  const payload = await response.json();
  if (!payload || !Array.isArray(payload.sections)) return [];

  return payload.sections
    .map(sanitizeDashboardSection)
    .filter(Boolean) as DashboardSection[];
};
