
import React, { useEffect, useRef, useState } from 'react';
import { SystemLog } from '../types';

type SourceFilter = 'ALL' | SystemLog['source'];

const SOURCE_FILTERS: { value: SourceFilter; label: string }[] = [
  { value: 'ALL', label: 'All' },
  { value: 'SYSTEM', label: 'System' },
  { value: 'JARVIS', label: 'Jasper' },
  { value: 'USER', label: 'User' },
  { value: 'TOOL', label: 'Tool' },
];

export const Terminal: React.FC<{ logs: SystemLog[] }> = ({ logs }) => {
  const bottomRef = useRef<HTMLDivElement>(null);
  const [sourceFilter, setSourceFilter] = useState<SourceFilter>('ALL');

  const visibleLogs = sourceFilter === 'ALL' ? logs : logs.filter(log => log.source === sourceFilter);

  useEffect(() => {
    if (bottomRef.current) {
      bottomRef.current.scrollIntoView({ behavior: 'smooth' });
    }
  }, [visibleLogs.length]);

  const sourceClass = (source: SystemLog['source']) => {
    if (source === 'SYSTEM') return 'border-amber-200 bg-amber-50 text-amber-700';
    if (source === 'JARVIS') return 'border-blue-200 bg-blue-50 text-blue-700';
    return 'border-slate-200 bg-slate-50 text-slate-600';
  };

  return (
    <div className="jasper-overview-panel relative flex h-full min-h-[520px] flex-col overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm">
      <div className="absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-blue-400/60 to-transparent"></div>

      <div className="border-b border-slate-200 px-5 py-4">
        <div className="text-sm font-semibold text-slate-950">Activity</div>
        <div className="mt-0.5 text-xs text-slate-500">System log stream</div>
        <div className="mt-3 flex flex-wrap items-center gap-1.5" role="group" aria-label="Filter logs by source">
          {SOURCE_FILTERS.map(filter => {
            const active = sourceFilter === filter.value;
            return (
              <button
                key={filter.value}
                type="button"
                onClick={() => setSourceFilter(filter.value)}
                aria-pressed={active}
                className={`rounded-full border px-2.5 py-0.5 text-xs font-semibold transition-colors ${
                  active
                    ? 'border-blue-300 bg-blue-50 text-blue-700'
                    : 'border-slate-200 bg-white text-slate-500 hover:border-slate-300 hover:text-slate-700'
                }`}
              >
                {filter.label}
              </button>
            );
          })}
        </div>
      </div>
      <div className="custom-scrollbar flex-1 space-y-2 overflow-y-auto bg-slate-50/60 p-4">
        {visibleLogs.map(log => (
          <div key={log.id} className="rounded-md border border-slate-200 bg-white px-3 py-3 shadow-sm">
            <div className="flex flex-wrap items-center gap-2">
              <span className={`rounded-md border px-2 py-0.5 text-xs font-semibold ${sourceClass(log.source)}`}>
                {log.source}
              </span>
              <span className="text-xs font-medium text-slate-400">{log.timestamp}</span>
            </div>
            <div className="mt-2 break-words text-sm leading-6 text-slate-700">
              {log.message}
            </div>
          </div>
        ))}
        {!visibleLogs.length && (
          <div className="rounded-md border border-dashed border-slate-200 bg-white px-3 py-3 text-sm text-slate-500">
            {logs.length ? 'No log entries match this filter.' : 'No log entries yet.'}
          </div>
        )}
        <div ref={bottomRef} />
      </div>
    </div>
  );
};
