import { useModalFocus } from '../hooks/useModalFocus';
import React, { useCallback, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';

/**
 * App-wide notification + confirmation layer.
 *
 * Provides a single, accessible, design-system-consistent surface for:
 *  - transient toasts (success / error / info / warning) with `notify*` helpers, and
 *  - promise-based confirmation dialogs (`confirmDialog`) that replace native window.confirm.
 *
 * Everything is driven by a tiny module-level store so any code path — deep inside
 * the 6k-line App.tsx, utility modules, or leaf components — can fire feedback without
 * threading React context through the tree. Mount <NotificationHost /> once at the root.
 */

export type ToastKind = 'success' | 'error' | 'info' | 'warning';

export interface ToastOptions {
  kind?: ToastKind;
  title?: string;
  message: string;
  /** Auto-dismiss after this many ms. Pass 0 to require manual dismissal. */
  duration?: number;
}

interface ToastRecord extends Required<Omit<ToastOptions, 'title'>> {
  id: number;
  title?: string;
}

export interface ConfirmOptions {
  title: string;
  message?: string;
  /** Plain text reviewed verbatim before an external action. */
  preview?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  /** `danger` styles the confirm button as destructive. */
  tone?: 'default' | 'danger';
  signal?: AbortSignal;
}

interface ConfirmRecord extends ConfirmOptions {
  id: number;
  resolve: (value: boolean) => void;
}

type NotificationState = {
  toasts: ToastRecord[];
  confirm: ConfirmRecord | null;
};

let state: NotificationState = { toasts: [], confirm: null };
const listeners = new Set<() => void>();
let nextId = 1;

const emit = () => {
  listeners.forEach(listener => listener());
};

const setState = (next: Partial<NotificationState>) => {
  state = { ...state, ...next };
  emit();
};

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

const getSnapshot = () => state;

const DEFAULT_DURATION: Record<ToastKind, number> = {
  success: 4000,
  info: 4500,
  warning: 6000,
  error: 8000,
};

export const dismissToast = (id: number) => {
  setState({ toasts: state.toasts.filter(toast => toast.id !== id) });
};

/** Show a toast. Returns the toast id so callers can dismiss it early if needed. */
export const notify = (options: ToastOptions): number => {
  const kind = options.kind ?? 'info';
  const id = nextId++;
  const duration = options.duration ?? DEFAULT_DURATION[kind];
  const toast: ToastRecord = {
    id,
    kind,
    title: options.title,
    message: options.message,
    duration,
  };
  // Keep manual outcomes until dismissed; only transient feedback may expire or
  // be evicted. The host collapses overflow without losing those outcomes.
  const combined = [...state.toasts, toast];
  const recentTransient = new Set(combined.filter(item => item.duration > 0).slice(-4).map(item => item.id));
  const toasts = combined.filter(item => item.duration === 0 || recentTransient.has(item.id));
  setState({ toasts });
  if (duration > 0) {
    window.setTimeout(() => dismissToast(id), duration);
  }
  return id;
};

export const notifySuccess = (message: string, title?: string) => notify({ kind: 'success', message, title });
export const notifyError = (message: string, title?: string) => notify({ kind: 'error', message, title });
export const notifyInfo = (message: string, title?: string) => notify({ kind: 'info', message, title });
export const notifyWarning = (message: string, title?: string) => notify({ kind: 'warning', message, title });

/**
 * Promise-based replacement for window.confirm. Resolves true when confirmed,
 * false when cancelled or dismissed. Only one confirm is shown at a time; a new
 * request supersedes any pending one (auto-cancelling it).
 */
export const confirmDialog = (options: ConfirmOptions): Promise<boolean> => {
  if (options.signal?.aborted) return Promise.resolve(false);
  state.confirm?.resolve(false);
  return new Promise<boolean>(resolve => {
    const id = nextId++;
    let settled = false;
    const finish = (value: boolean) => {
      if (settled) return;
      settled = true;
      options.signal?.removeEventListener('abort', abort);
      if (state.confirm?.id === id) setState({ confirm: null });
      resolve(value && !options.signal?.aborted);
    };
    const abort = () => finish(false);
    options.signal?.addEventListener('abort', abort, { once: true });
    setState({ confirm: { ...options, id, resolve: finish } });
  });
};

const resolveConfirm = (id: number, value: boolean) => {
  if (state.confirm?.id === id) state.confirm.resolve(value);
};

/** View-owned consent ends synchronously when that view unmounts. Once a request
 * starts, its outcome remains visible even if navigation happens while awaiting it. */
export function useOwnedConfirmation(enabled = true) {
  const owner = useRef<AbortController | null>(null);
  useLayoutEffect(() => {
    if (!enabled) return;
    const controller = new AbortController(); owner.current = controller;
    return () => { controller.abort(); if (owner.current === controller) owner.current = null; };
  }, [enabled]);
  const confirm = useCallback(async (options: Omit<ConfirmOptions, 'signal'>, requestSignal?: AbortSignal) => {
    const controller = owner.current;
    if (!controller || controller.signal.aborted) return false;
    const signal = requestSignal ? AbortSignal.any([controller.signal, requestSignal]) : controller.signal;
    const approved = await confirmDialog({ ...options, signal });
    return approved && !signal.aborted;
  }, []);
  const perform = useCallback(async <T extends { ok?: boolean; message?: string }>(operation: () => Promise<T>, success: string): Promise<T> => {
    if (!owner.current || owner.current.signal.aborted) throw new Error('Action cancelled because its view closed.');
    try {
      const result = await operation();
      if (result.ok === false) throw new Error(result.message || 'The action did not complete.');
      notify({ kind: 'success', message: success, duration: 0 });
      return result;
    } catch (error) {
      notify({ kind: 'error', message: 'Jasper could not confirm the result. The action may still be running or partly applied. Check the original view before trying again.', duration: 0 });
      throw error;
    }
  }, []);
  return { confirm, perform };
}

const TOAST_THEME: Record<ToastKind, { tint: string; icon: React.ReactNode }> = {
  success: {
    tint: 'var(--jx-green)',
    icon: <path d="m6.5 12.5 3.5 3.5 7.5-8" />,
  },
  error: {
    tint: 'var(--jx-red)',
    icon: <><path d="M12 7.5v5.5" /><path d="M12 16.5h.01" /></>,
  },
  warning: {
    tint: 'var(--jx-orange)',
    icon: <><path d="M12 7.5v5.5" /><path d="M12 16.5h.01" /></>,
  },
  info: {
    tint: 'var(--jx-accent)',
    icon: <><path d="M12 11v5.5" /><path d="M12 7.5h.01" /></>,
  },
};

const ToastItem: React.FC<{ toast: ToastRecord }> = ({ toast }) => {
  const theme = TOAST_THEME[toast.kind];
  return (
    <div
      role={toast.kind === 'error' ? 'alert' : 'status'}
      className="jx jx-material group pointer-events-auto relative flex w-full items-start gap-3 rounded-[14px] border-[0.5px] border-[color:var(--jx-separator)] px-3.5 py-3 shadow-[var(--jx-shadow-float)] motion-safe:animate-[jx-pop-in_260ms_var(--jx-spring)_both]"
    >
      <span className="mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-[9px] text-white shadow-sm" style={{ background: theme.tint }} aria-hidden="true">
        <svg viewBox="0 0 24 24" className="h-[18px] w-[18px]" fill="none" stroke="currentColor" strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round">
          {theme.icon}
        </svg>
      </span>
      <div className="min-w-0 flex-1 pr-5">
        {toast.title && <div className="text-[13px] font-semibold leading-5 text-[color:var(--jx-label)]">{toast.title}</div>}
        <div className={`text-[13px] leading-5 ${toast.title ? 'text-[color:var(--jx-label-secondary)]' : 'text-[color:var(--jx-label)]'}`}>{toast.message}</div>
      </div>
      <button
        type="button"
        onClick={() => dismissToast(toast.id)}
        aria-label="Dismiss notification"
        className="absolute right-1.5 top-1.5 grid h-7 w-7 place-items-center rounded-full text-[color:var(--jx-label-tertiary)] transition hover:bg-[var(--jx-fill)] hover:text-[color:var(--jx-label)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--jx-accent)] max-sm:h-11 max-sm:w-11 max-sm:right-0 max-sm:top-0"
      >
        <svg viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" aria-hidden="true"><path d="M7 7l10 10M17 7 7 17" /></svg>
      </button>
    </div>
  );
};

const ConfirmDialogView: React.FC<{ record: ConfirmRecord }> = ({ record }) => {
  const dialogRef = useRef<HTMLDivElement>(null);
  useModalFocus(dialogRef, true, () => resolveConfirm(record.id, false));

  const danger = record.tone === 'danger';

  return (
    <div
      className="jx-backdrop fixed inset-0 z-[200] flex items-center justify-center bg-black/30 px-4 py-6"
      onMouseDown={event => {
        if (event.target === event.currentTarget) resolveConfirm(record.id, false);
      }}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="jasper-confirm-title"
        aria-describedby={record.message ? 'jasper-confirm-message' : undefined}
        className="jx jx-material jx-pop-in flex max-h-[calc(100dvh-3rem)] w-full max-w-[340px] flex-col overflow-hidden rounded-[18px] border-[0.5px] border-[color:var(--jx-separator)] px-5 pb-5 pt-6 text-center shadow-[var(--jx-shadow-float)] focus:outline-none"
      >
        <div className="min-h-0 overflow-y-auto overscroll-contain">
          <span
            className="mx-auto grid h-12 w-12 place-items-center rounded-[13px] text-white shadow-sm"
            style={{ background: danger ? 'var(--jx-red)' : 'var(--jx-accent)' }}
            aria-hidden="true"
          >
            <svg viewBox="0 0 24 24" className="h-6 w-6" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round">
              {danger ? <><path d="M12 7.5v5.5" /><path d="M12 16.5h.01" /></> : <><path d="M12 11v5.5" /><path d="M12 7.5h.01" /></>}
            </svg>
          </span>
          <h2 id="jasper-confirm-title" className="mt-3 break-words text-[15px] font-bold leading-5 text-[color:var(--jx-label)] [overflow-wrap:anywhere]">{record.title}</h2>
          {record.message && (
            <p id="jasper-confirm-message" className="mt-1.5 whitespace-pre-wrap break-words text-[13px] leading-[1.45] text-[color:var(--jx-label-secondary)] [overflow-wrap:anywhere]">{record.message}</p>
          )}
          {record.preview !== undefined && <div role="region" aria-label="Message preview" tabIndex={0} className="mt-4 whitespace-pre-wrap break-words rounded-[10px] bg-[var(--jx-fill)] p-3 text-left text-[13px] leading-[1.45] text-[color:var(--jx-label)] [overflow-wrap:anywhere] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--jx-accent)]">{record.preview}</div>}
        </div>
        <div className="mt-5 flex shrink-0 flex-col-reverse gap-2 sm:flex-row">
          <button
            data-modal-autofocus
            type="button"
            onClick={() => resolveConfirm(record.id, false)}
            className="jx-button jx-button-secondary !min-h-[36px] flex-1 max-sm:!min-h-[44px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--jx-accent)] focus-visible:ring-offset-0"
          >
            {record.cancelLabel ?? 'Cancel'}
          </button>
          <button
            type="button"
            onClick={() => resolveConfirm(record.id, true)}
            className="jx-button !min-h-[36px] flex-1 max-sm:!min-h-[44px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-0"
            style={danger ? { background: 'var(--jx-red)', ['--tw-ring-color' as string]: 'color-mix(in srgb, var(--jx-red) 45%, transparent)' } : { ['--tw-ring-color' as string]: 'var(--jx-accent-soft)' }}
          >
            {record.confirmLabel ?? 'Confirm'}
          </button>
        </div>
      </div>
    </div>
  );
};

/** Mount once near the application root. Renders toasts and confirmation dialogs. */
export const NotificationHost: React.FC = () => {
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const [expanded, setExpanded] = useState(false);
  const visibleToasts = expanded ? snapshot.toasts : snapshot.toasts.slice(-4);

  return (
    <>
      <div
        data-modal-ignore
        aria-label="Notifications"
        className="jx pointer-events-none fixed inset-x-0 bottom-0 z-[210] flex flex-col items-center gap-2 px-4 pb-[max(1rem,env(safe-area-inset-bottom))] sm:inset-x-auto sm:right-4 sm:items-end"
      >
        <div className="pointer-events-auto flex max-h-[40dvh] w-full max-w-[356px] flex-col gap-2 p-1 overflow-y-auto overscroll-contain">
          {snapshot.toasts.length > 4 && <button type="button" onClick={() => setExpanded(value => !value)} className="jx-material self-end rounded-full border-[0.5px] border-[color:var(--jx-separator)] px-3.5 py-1.5 text-[12px] font-semibold text-[color:var(--jx-accent)] shadow-[var(--jx-shadow)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--jx-accent)] max-sm:min-h-[44px]">{expanded ? 'Show recent notifications' : `Show ${snapshot.toasts.length - 4} earlier notifications`}</button>}
          {visibleToasts.map(toast => (
            <ToastItem key={toast.id} toast={toast} />
          ))}
        </div>
      </div>
      {snapshot.confirm && <ConfirmDialogView key={snapshot.confirm.id} record={snapshot.confirm} />}
    </>
  );
};

// Convenience hook for components that prefer a hook surface.
export const useNotify = () => {
  return useCallback((options: ToastOptions) => notify(options), []);
};
