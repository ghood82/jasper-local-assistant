export type JasperDiagnosticLevel = 'info' | 'warn' | 'error';

const JASPER_DIAGNOSTICS_STORAGE_KEY = 'jasper-diagnostics-log';
const JASPER_DIAGNOSTICS_LIMIT = 250;

const serializeDiagnosticDetails = (details: Record<string, unknown>) => {
  try {
    return JSON.parse(JSON.stringify(details));
  } catch {
    return { serializationFailed: true };
  }
};

export const recordJasperDiagnostic = (
  event: string,
  details: Record<string, unknown> = {},
  level: JasperDiagnosticLevel = 'info',
) => {
  try {
    if (typeof window === 'undefined') return;

    const entry = {
      ts: new Date().toISOString(),
      event,
      details: serializeDiagnosticDetails(details),
    };
    const existing = JSON.parse(window.localStorage.getItem(JASPER_DIAGNOSTICS_STORAGE_KEY) || '[]');
    const next = [...(Array.isArray(existing) ? existing : []), entry].slice(-JASPER_DIAGNOSTICS_LIMIT);
    window.localStorage.setItem(JASPER_DIAGNOSTICS_STORAGE_KEY, JSON.stringify(next));
    (window as any).__JASPER_DIAGNOSTICS__ = next;
    (window as any).__readJasperDiagnostics = readJasperDiagnostics;

    const logger = level === 'error'
      ? console.error
      : level === 'warn'
        ? console.warn
        : console.info;
    logger('JASPER Diagnostic', entry);
  } catch {
    // Diagnostics must never change Jasper runtime behavior.
  }
};

export const readJasperDiagnostics = () => {
  try {
    if (typeof window === 'undefined') return [];
    const parsed = JSON.parse(window.localStorage.getItem(JASPER_DIAGNOSTICS_STORAGE_KEY) || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
};
