
import React, { useEffect, useRef, useState } from 'react';
import { CalendarEvent, CallAssistStatus, MeetingActionItem, MeetingRecorderStatus, ReminderItem, TodoItem, VisionFrameMeta } from '../types';
import { IS_PACKAGED_APP, changeGoogleSignInFile, executeLocalAgentAction } from '../utils/computerAgent';
import { useOwnedConfirmation } from './Notifications';

interface CalendarWidgetProps {
  events: CalendarEvent[];
  isCalendarConnected: boolean;
  isGoogleCalendarConnected?: boolean;
  isGoogleCalendarAvailable?: boolean;
  isMacCalendarConnected?: boolean;
  macCalendarCount?: number;
  macCalendarNotice?: string;
  isMinimized?: boolean;
  onToggleMinimized?: () => void;
  onConnectCalendar: () => void;
  onConnectMacCalendar?: () => void;
  onRefreshCalendar: () => void;
}

// Apple-style card chrome shared by every dashboard widget (tokens in index.css).
const WIDGET_CARD = 'jx jx-card relative flex flex-col overflow-hidden';
const WIDGET_HEADER = 'flex items-start justify-between gap-4 px-5 pb-3 pt-5';
const LINK_STYLE: React.CSSProperties = { color: 'var(--jx-accent)' };
// Inputs sitting on a gray inset need a solid field so they stay visible.
const FIELD_ON_INSET: React.CSSProperties = { background: 'var(--jx-surface-solid)' };

const MinimizeButton: React.FC<{ minimized: boolean; onToggle: () => void; title: string }> = ({ minimized, onToggle, title }) => (
  <button
    type="button"
    onClick={onToggle}
    aria-pressed={minimized}
    title={title}
    aria-label={title}
    className="jx-icon-button"
  >
    <svg viewBox="0 0 24 24" className={`h-4 w-4 transition-transform ${minimized ? '' : 'rotate-180'}`} fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m6 9 6 6 6-6" />
    </svg>
  </button>
);

const formatPanelItemSummary = (count: number, singular: string, plural: string) => (
  count === 1 ? `one ${singular}` : `${count} ${plural}`
);

export const CalendarWidget: React.FC<CalendarWidgetProps> = ({
  events,
  isCalendarConnected,
  isGoogleCalendarConnected = false,
  isGoogleCalendarAvailable = false,
  isMacCalendarConnected = false,
  macCalendarCount = 0,
  macCalendarNotice = '',
  isMinimized = false,
  onToggleMinimized,
  onConnectCalendar,
  onConnectMacCalendar,
  onRefreshCalendar,
}) => {
  const scheduleSummary = formatPanelItemSummary(events.length, 'thing in the schedule', 'things in the schedule');
  const hasEvents = events.length > 0;

  return (
    <div className={`${WIDGET_CARD} ${isMinimized ? 'min-h-[92px]' : hasEvents ? 'h-full min-h-0' : 'min-h-[180px]'}`}>
      <div className={WIDGET_HEADER}>
        <div className="min-w-0">
          <h3 className="jx-headline">Calendar</h3>
          <p className="jx-caption mt-0.5 truncate">{scheduleSummary}</p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
          {!isCalendarConnected ? (
            <>
              <button
                type="button"
                onClick={onConnectMacCalendar}
                title="Connect Mac Calendar"
                className="jx-button jx-button-secondary"
              >Mac</button>
              {isGoogleCalendarAvailable && <button
                type="button"
                onClick={onConnectCalendar}
                title="Connect Google Calendar"
                className="jx-button"
              >Google</button>}
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={onRefreshCalendar}
                title="Sync calendars now"
                className="jx-button jx-button-secondary"
              >
                Sync
              </button>
              {isMacCalendarConnected && (
                <span className="jx-chip jx-chip-green jx-chip-md" title={`${macCalendarCount} Mac calendars connected`}>
                  Mac {macCalendarCount || ''}
                </span>
              )}
              {isGoogleCalendarConnected && (
                <span className="jx-chip jx-chip-blue jx-chip-md" title="Connected to Google Calendar">
                  Google
                </span>
              )}
            </>
          )}
          {onToggleMinimized && (
            <MinimizeButton minimized={isMinimized} onToggle={onToggleMinimized} title={isMinimized ? 'Expand schedule' : 'Minimize schedule'} />
          )}
        </div>
      </div>
      {macCalendarNotice && <p role="status" className="jx-caption px-5 pb-2">{macCalendarNotice}</p>}
      {isMinimized ? (
        <div className="flex items-center justify-between gap-3 px-5 pb-4">
          <div className="min-w-0">
            <div className="text-[14px] font-semibold">{scheduleSummary}</div>
            <div className="jx-caption mt-0.5 truncate">
              {events[0]?.title || (isCalendarConnected ? 'No upcoming schedule items' : 'Calendar not connected')}
            </div>
          </div>
          <div className="jx-stat shrink-0" style={{ color: 'var(--jx-accent)' }}>
            {events.length}
          </div>
        </div>
      ) : hasEvents ? (
      <div className="custom-scrollbar flex-1 space-y-2 overflow-y-auto px-4 pb-4">
        {events.map(evt => {
            const [eventDate, ...calendarSourceParts] = evt.date.split(' · ');
            const calendarSource = calendarSourceParts.join(' · ');

            return (
              <div key={evt.id} className="jx-inset flex items-stretch gap-3 px-3.5 py-3">
                <div className="flex w-[4.5rem] shrink-0 flex-col items-end justify-center gap-0.5 text-right">
                  <div className="text-[12px] font-semibold leading-tight" style={{ color: 'var(--jx-accent)' }}>
                    {eventDate || evt.date}
                  </div>
                  <div className="jx-caption">{evt.time}</div>
                </div>
                <span className="w-[3px] shrink-0 rounded-full" style={{ background: 'var(--jx-accent)' }} aria-hidden="true" />
                <div className="min-w-0 flex-1 cursor-default">
                  <div className="custom-scrollbar max-h-20 overflow-y-auto break-words pr-1 text-[14px] font-semibold leading-5">{evt.title}</div>
                  {calendarSource && <div className="jx-caption mt-1">{calendarSource}</div>}
                </div>
              </div>
            );
          })}
      </div>
      ) : (
        <div className="px-5 pb-5">
          <div className="jx-empty flex items-center justify-between gap-3">
            <div>
              <div className="text-[14px] font-semibold" style={{ color: 'var(--jx-label)' }}>{macCalendarNotice ? 'Schedule unavailable or incomplete' : 'No schedule items loaded'}</div>
              <div className="jx-caption mt-1">{isCalendarConnected ? 'Calendar source connected' : isGoogleCalendarAvailable ? 'Connect Mac or Google' : 'Connect Mac Calendar'}</div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

type AgentOpsState = {
  loading: boolean;
  error: string;
  agents: any[];
  generatedProjects: any[];
  adapters: Record<string, any>;
  workflows: any[];
  workflowJobs: any[];
  specialists: any[];
  updatedAt: string;
};

const adapterLabel = (adapter: any) => {
  if (!adapter) return 'offline';
  if (adapter.ready || adapter.enabled) return 'ready';
  if (adapter.installed || adapter.configured) return 'standby';
  return 'offline';
};

const statusToneColor = (status: string) => {
  if (['running', 'ready', 'passed', 'completed'].includes(status)) return 'var(--jx-green)';
  if (['starting', 'standby', 'installed'].includes(status)) return 'var(--jx-orange)';
  if (['failed', 'interrupted'].includes(status)) return 'var(--jx-red)';
  return 'var(--jx-label-tertiary)';
};

const StatusDot: React.FC<{ status: string; pulse?: boolean }> = ({ status, pulse = false }) => (
  <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${pulse ? 'animate-pulse' : ''}`} style={{ background: statusToneColor(status) }} aria-hidden="true" />
);

const formatAgentOpsElapsed = (seconds: number) => {
  if (!Number.isFinite(seconds) || seconds <= 0) return '';
  if (seconds < 60) return `${Math.round(seconds)}s`;
  return `${Math.floor(seconds / 60)}m ${Math.round(seconds % 60)}s`;
};

const workflowPhaseLabel = (phase: string) => {
  const labels: Record<string, string> = {
    create_project: 'Codex building',
    serve_project: 'Starting local server',
    smoke_test: 'Page smoke test',
    browser_validate: 'Browser quality check',
    review_project: 'OpenAI review',
    repair_project: 'Codex repairing',
    retest_after_repair: 'Retesting repair',
    browser_validate_after_repair: 'Repair quality check',
    review_after_repair: 'Repair review',
    passed: 'Complete',
    failed: 'Failed',
    interrupted: 'Interrupted',
    starting: 'Starting',
  };
  return labels[phase] || phase || 'Phase unknown';
};

const workflowAttentionLabel = (job: any) => {
  if (job.status !== 'running') return String(job.status || 'unknown');
  const elapsed = Number(job.elapsedSeconds || 0);
  if (elapsed >= 180) return 'long run';
  if (job.longRunning || elapsed >= 45) return 'waiting';
  return 'running';
};

const countValue = (value: any) => {
  if (Array.isArray(value)) return value.length;
  const num = Number(value);
  return Number.isFinite(num) ? num : 0;
};

const summarizeQuality = (validation: any) => {
  if (!validation) return 'No quality run';
  const failures = countValue(validation.qualityFailures);
  if (validation.ok === false || failures > 0) {
    return failures ? `${failures} issue${failures === 1 ? '' : 's'}` : 'Failed';
  }
  return validation.qualityProfile ? `${validation.qualityProfile} passed` : 'Passed';
};

const summarizeReview = (review: any) => {
  if (!review) return 'No review';
  const verdict = review.verdict || review.overallVerdict || '';
  const findings = countValue(review.findings);
  return `${verdict || (review.ok ? 'passed' : 'reviewed')}${findings ? ` / ${findings} finding${findings === 1 ? '' : 's'}` : ''}`;
};

const recentWorkflowSteps = (job: any) => Array.isArray(job?.steps) ? job.steps.slice(-6) : [];

export const AgentOpsWidget: React.FC = () => {
  const [state, setState] = useState<AgentOpsState>({
    loading: true,
    error: '',
    agents: [],
    generatedProjects: [],
    adapters: {},
    workflows: [],
    workflowJobs: [],
    specialists: [],
    updatedAt: '',
  });
  const [busyProjectId, setBusyProjectId] = useState('');
  const [selectedProjectId, setSelectedProjectId] = useState('');
  const [projectReport, setProjectReport] = useState<any | null>(null);
  const [reportLoading, setReportLoading] = useState(false);
  const [reportError, setReportError] = useState('');
  const [validatingProjectId, setValidatingProjectId] = useState('');

  const refresh = async () => {
    setState(current => ({ ...current, loading: true, error: '' }));
    try {
      const [supervisor, orchestration, workflows, workflowJobs, projects, specialists] = await Promise.all([
        executeLocalAgentAction('supervisor_status', {}, 8000),
        executeLocalAgentAction('orchestration_status', {}, 8000),
        executeLocalAgentAction('list_workflows', {}, 8000),
        executeLocalAgentAction('list_workflow_jobs', { limit: 5 }, 8000),
        executeLocalAgentAction('list_code_projects', {}, 8000),
        executeLocalAgentAction('list_specialists', {}, 8000),
      ]);
      setState({
        loading: false,
        error: '',
        agents: Array.isArray(supervisor.agents) ? supervisor.agents : [],
        generatedProjects: Array.isArray(projects.projects) ? projects.projects : [],
        adapters: orchestration.adapters || {},
        workflows: Array.isArray(workflows.workflows) ? workflows.workflows : [],
        workflowJobs: Array.isArray(workflowJobs.jobs) ? workflowJobs.jobs : [],
        specialists: Array.isArray(specialists.specialists) ? specialists.specialists : [],
        updatedAt: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      });
    } catch (error: any) {
      setState(current => ({
        ...current,
        loading: false,
        error: error?.message || 'Agent ops unavailable.',
        updatedAt: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      }));
    }
  };

  useEffect(() => {
    refresh();
    const timer = window.setInterval(refresh, 15000);
    return () => window.clearInterval(timer);
  }, []);

  const generatedCount = state.agents.filter(agent => String(agent.id || '').startsWith('generated-app:')).length;
  const coreAgents = state.agents.filter(agent => !String(agent.id || '').startsWith('generated-app:'));
  const adapters = Object.entries(state.adapters);
  const visibleWorkflowJobs = state.workflowJobs
    .slice()
    .sort((a, b) => {
      if (a.status === 'running' && b.status !== 'running') return -1;
      if (a.status !== 'running' && b.status === 'running') return 1;
      return String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''));
    })
    .slice(0, 3);

  const serveProject = async (projectId: string) => {
    setBusyProjectId(projectId);
    setState(current => ({ ...current, error: '' }));
    try {
      await executeLocalAgentAction('serve_code_project', { projectId }, 12000);
      await refresh();
    } catch (error: any) {
      setState(current => ({ ...current, error: error?.message || `Could not run ${projectId}.` }));
    } finally {
      setBusyProjectId('');
    }
  };

  const loadProjectReport = async (projectId: string) => {
    if (!projectId) return;
    setReportLoading(true);
    setReportError('');
    try {
      const report = await executeLocalAgentAction('get_code_project_report', { projectId, limit: 10 }, 8000);
      setProjectReport(report);
    } catch (error: any) {
      setReportError(error?.message || `Could not load report for ${projectId}.`);
    } finally {
      setReportLoading(false);
    }
  };

  const selectProject = (projectId: string) => {
    const nextProjectId = selectedProjectId === projectId ? '' : projectId;
    setSelectedProjectId(nextProjectId);
    setProjectReport(null);
    setReportError('');
    if (nextProjectId) {
      loadProjectReport(nextProjectId);
    }
  };

  const validateProject = async (projectId: string) => {
    setValidatingProjectId(projectId);
    setReportError('');
    try {
      const validation = await executeLocalAgentAction('browser_validate_code_project', {
        projectId,
        captureScreenshot: true,
      }, 25000);
      setProjectReport(current => current?.project?.id === projectId
        ? {
            ...current,
            latestBrowserValidation: validation,
            screenshotPath: validation.screenshotPath || current.screenshotPath,
            screenshotUrl: validation.screenshotUrl || current.screenshotUrl,
          }
        : current);
      await refresh();
    } catch (error: any) {
      setReportError(error?.message || `Could not validate ${projectId}.`);
    } finally {
      setValidatingProjectId('');
    }
  };

  const selectedProject = selectedProjectId
    ? state.generatedProjects.find(project => project.id === selectedProjectId)
    : null;
  const reportProject = projectReport?.project || selectedProject;
  const latestValidation = projectReport?.latestBrowserValidation;
  const latestReview = projectReport?.latestReview;
  const latestWorkflow = projectReport?.latestWorkflow;
  const failedChecks = Array.isArray(latestValidation?.qualityFailures)
    ? latestValidation.qualityFailures
    : [];
  const qualityChecks = Array.isArray(latestValidation?.qualityChecks)
    ? latestValidation.qualityChecks
    : [];
  const visibleSteps = recentWorkflowSteps(latestWorkflow);

  return (
    <div className={`${WIDGET_CARD} shrink-0`}>
      <div className={WIDGET_HEADER}>
        <div className="min-w-0">
          <h3 className="jx-headline">Agent ops</h3>
          <div className="jx-caption mt-0.5">
            {state.loading ? 'Syncing…' : state.updatedAt ? `Synced ${state.updatedAt}` : 'Standing by'}
          </div>
        </div>
        <button
          type="button"
          onClick={refresh}
          className="jx-button jx-button-secondary"
        >
          Sync
        </button>
      </div>

      {state.error && (
        <div className="jx-notice jx-notice-red mx-5 mb-2">
          {state.error}
        </div>
      )}

      <div className="grid grid-cols-3 gap-3 px-5 pb-4 pt-1">
        {([
          ['Agents', coreAgents.length],
          ['Apps', state.generatedProjects.length || generatedCount],
          ['Flows', state.workflows.length],
        ] as const).map(([label, value]) => (
          <div key={label} className="jx-inset px-4 py-3">
            <div className="jx-caption font-medium">{label}</div>
            <div className="jx-stat mt-1">{value}</div>
          </div>
        ))}
      </div>

      {coreAgents.length > 0 && (
        <div className="mx-5 jx-inset overflow-hidden">
          {coreAgents.slice(0, 3).map(agent => (
            <div key={agent.id} className="jx-row text-[13px]">
              <span className="min-w-0 flex-1 truncate font-medium">{agent.id}</span>
              <span className="jx-caption flex shrink-0 items-center gap-1.5">
                <StatusDot status={agent.status} />
                {agent.status}
              </span>
            </div>
          ))}
        </div>
      )}

      <div className="mt-5 px-5">
        <div className="mb-2 flex items-center justify-between">
          <span className="jx-section-label">Generated apps</span>
          <span className="jx-caption tabular-nums">{state.generatedProjects.length}</span>
        </div>
        <div className="custom-scrollbar max-h-56 space-y-2 overflow-y-auto pr-1">
          {state.generatedProjects.length === 0 ? (
            <div className="jx-empty text-center">
              No generated apps
            </div>
          ) : state.generatedProjects.slice(0, 5).map(project => (
            <div key={project.id} className="jx-inset p-3.5" style={selectedProjectId === project.id ? { background: 'var(--jx-accent-soft)' } : undefined}>
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="truncate text-[14px] font-semibold">{project.title || project.id}</div>
                  <div className="jx-caption mt-0.5 truncate">{project.type || 'static-app'} · {project.files?.length || 0} files</div>
                </div>
                <span className="jx-caption flex shrink-0 items-center gap-1.5">
                  <StatusDot status={project.running ? 'running' : 'stopped'} />
                  {project.running ? 'Live' : 'Off'}
                </span>
              </div>
              <div className="mt-2 flex items-center gap-4 text-[13px] font-medium">
                {project.url ? (
                  <a className="truncate" style={LINK_STYLE} href={project.url} target="_blank" rel="noreferrer">
                    Open
                  </a>
                ) : (
                  <button
                    type="button"
                    onClick={() => serveProject(project.id)}
                    disabled={busyProjectId === project.id}
                    style={LINK_STYLE}
                    className="disabled:opacity-40"
                  >
                    {busyProjectId === project.id ? 'Starting' : 'Run'}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => selectProject(project.id)}
                  style={LINK_STYLE}
                >
                  {selectedProjectId === project.id ? 'Hide' : 'Report'}
                </button>
                <span className="jx-caption truncate font-normal">{project.id}</span>
              </div>
            </div>
          ))}
        </div>
        {reportProject && (
          <div className="jx-inset mt-3 p-4">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="truncate text-[14px] font-semibold">{reportProject.title || reportProject.id}</div>
                <div className="jx-caption mt-0.5 truncate">{reportProject.id}</div>
              </div>
              <div className="flex shrink-0 items-center gap-4 text-[13px] font-medium">
                {reportProject.url && (
                  <a style={LINK_STYLE} href={reportProject.url} target="_blank" rel="noreferrer">Open</a>
                )}
                {!reportProject.url && (
                  <button
                    type="button"
                    onClick={() => serveProject(reportProject.id)}
                    disabled={busyProjectId === reportProject.id}
                    style={LINK_STYLE}
                    className="disabled:opacity-40"
                  >
                    Run
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => validateProject(reportProject.id)}
                  disabled={validatingProjectId === reportProject.id}
                  style={LINK_STYLE}
                  className="disabled:opacity-40"
                >
                  {validatingProjectId === reportProject.id ? 'Checking' : 'Validate'}
                </button>
              </div>
            </div>

            {reportLoading && (
              <div className="jx-caption mt-2">Loading report…</div>
            )}
            {reportError && (
              <div className="jx-notice jx-notice-red mt-2">{reportError}</div>
            )}

            <div className="mt-3 grid grid-cols-3 gap-2">
              <div className="rounded-[10px] px-3 py-2" style={{ background: 'var(--jx-surface-solid)' }}>
                <div className="jx-caption">Quality</div>
                <div className="truncate text-[13px] font-semibold" style={{ color: latestValidation?.ok === false ? 'var(--jx-red)' : latestValidation ? 'var(--jx-green)' : 'var(--jx-label-secondary)' }}>
                  {summarizeQuality(latestValidation)}
                </div>
              </div>
              <div className="rounded-[10px] px-3 py-2" style={{ background: 'var(--jx-surface-solid)' }}>
                <div className="jx-caption">Review</div>
                <div className="truncate text-[13px] font-semibold">{summarizeReview(latestReview)}</div>
              </div>
              <div className="rounded-[10px] px-3 py-2" style={{ background: 'var(--jx-surface-solid)' }}>
                <div className="jx-caption">Repairs</div>
                <div className="truncate text-[13px] font-semibold">{projectReport?.repairAttempts || 0}</div>
              </div>
            </div>

            {(failedChecks.length > 0 || qualityChecks.length > 0) && (
              <div className="mt-2 space-y-1">
                {(failedChecks.length ? failedChecks : qualityChecks.slice(0, 3)).slice(0, 4).map((check: any) => (
                  <div key={check.id || check.label} className="flex items-start justify-between gap-2 text-[13px]">
                    <span className="jx-secondary min-w-0 truncate">{check.label || check.id}</span>
                    <span className="font-semibold" style={{ color: check.status === 'failed' ? 'var(--jx-red)' : 'var(--jx-green)' }}>{check.status || 'seen'}</span>
                  </div>
                ))}
              </div>
            )}

            {visibleSteps.length > 0 && (
              <div className="mt-3 pt-3" style={{ borderTop: '0.5px solid var(--jx-separator)' }}>
                <div className="jx-section-label mb-2">Latest steps</div>
                <div className="flex flex-wrap gap-1.5">
                  {visibleSteps.map((step: any, index: number) => (
                    <span
                      key={`${step.id}-${step.at || index}`}
                      className={`jx-chip jx-chip-md ${
                        step.status === 'failed'
                          ? 'jx-chip-red'
                          : step.status === 'passed'
                            ? 'jx-chip-green'
                            : ''
                      }`}
                    >
                      {workflowPhaseLabel(step.id)}
                    </span>
                  ))}
                </div>
              </div>
            )}

            {(projectReport?.logUrl || projectReport?.screenshotUrl || projectReport?.latestRecommendation) && (
              <div className="mt-3 space-y-1 pt-3 text-[13px] leading-6" style={{ borderTop: '0.5px solid var(--jx-separator)' }}>
                {projectReport?.latestRecommendation?.summary && (
                  <div className="jx-notice jx-notice-orange line-clamp-3">{projectReport.latestRecommendation.summary}</div>
                )}
                {projectReport?.logUrl && (
                  <a className="block truncate font-medium" style={LINK_STYLE} href={projectReport.logUrl} target="_blank" rel="noreferrer">
                    Workflow log
                  </a>
                )}
                {projectReport?.screenshotUrl && (
                  <a className="block truncate font-medium" style={LINK_STYLE} href={projectReport.screenshotUrl} target="_blank" rel="noreferrer">
                    Browser screenshot
                  </a>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      <div className="mt-5 px-5">
        <div className="mb-2 flex items-center justify-between">
          <span className="jx-section-label">Workflow status</span>
          <span className="jx-caption tabular-nums">{state.workflowJobs.length}</span>
        </div>
        {visibleWorkflowJobs.length > 0 ? (
          <div className="space-y-2">
            {visibleWorkflowJobs.map(job => {
              const attention = workflowAttentionLabel(job);
              const isActive = job.status === 'running';
              const isWaiting = attention === 'waiting' || attention === 'long run';
              return (
                <div
                  key={job.jobId}
                  className={`jx-inset p-3.5 ${isWaiting ? 'jx-notice-orange' : ''}`}
                  style={isActive && !isWaiting ? { background: 'var(--jx-accent-soft)' } : undefined}
                >
                  <div className="flex items-center justify-between gap-2 text-[14px]">
                    <span className="truncate font-semibold">{job.workflow}</span>
                    <span className="jx-caption flex shrink-0 items-center gap-1.5 font-medium">
                      <StatusDot status={isWaiting ? 'standby' : job.status} pulse={isWaiting} />
                      {attention}
                    </span>
                  </div>
                  <div className="jx-caption mt-1">
                    {workflowPhaseLabel(job.phase)}
                    {job.elapsedSeconds ? ` · ${formatAgentOpsElapsed(Number(job.elapsedSeconds))}` : ''}
                  </div>
                  <div className="jx-body mt-2 line-clamp-3">
                    {job.spokenUpdate || job.message || 'No workflow update yet.'}
                  </div>
                  {job.url && (
                    <a className="mt-2 block truncate text-[13px] font-medium" style={LINK_STYLE} href={job.url} target="_blank" rel="noreferrer">
                      {job.url}
                    </a>
                  )}
                </div>
              );
            })}
          </div>
        ) : (
          <div className="jx-empty text-center">
            No workflow jobs
          </div>
        )}
      </div>

      {adapters.length > 0 && (
        <div className="mx-5 mt-5 grid grid-cols-2 gap-2">
          {adapters.map(([name, adapter]) => {
            const label = adapterLabel(adapter);
            return (
              <div key={name} className="jx-inset flex items-center justify-between gap-2 px-3 py-2 text-[13px]">
                <span className="jx-secondary truncate">{name}</span>
                <span className="flex items-center gap-1.5 font-medium">
                  <StatusDot status={label} />
                  {label}
                </span>
              </div>
            );
          })}
        </div>
      )}

      <div className="jx-caption mt-5 space-y-0.5 px-5 pb-5 pt-4" style={{ borderTop: '0.5px solid var(--jx-separator)' }}>
        <div>{state.workflows.map(workflow => workflow.name).join(' · ') || 'No workflows'}</div>
        <div>{state.specialists.length} specialists available</div>
      </div>
    </div>
  );
};

interface TasksWidgetProps {
  todos: TodoItem[];
  reminders: ReminderItem[];
  isLoading: boolean;
  isMinimized?: boolean;
  onToggleMinimized?: () => void;
  onRefresh: () => void;
  onAddTodo: (title: string, priority: number, dueDate: string, notes: string) => Promise<void>;
  onAddReminder: (title: string, dueDate: string, notes: string) => Promise<void>;
  onCompleteTodo: (id: string) => Promise<void>;
  onCompleteReminder: (id: string) => Promise<void>;
}

const formatDueDate = (value?: string) => {
  if (!value) return 'No due date';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
};

const toIsoDateTime = (value: string) => {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toISOString();
};

const priorityTone = (priority?: number) => {
  if (!priority) return '';
  if (priority >= 4) return 'jx-chip-red';
  if (priority === 3) return 'jx-chip-orange';
  return 'jx-chip-blue';
};

const formatTaskSource = (source?: string) => {
  if (!source) return '';
  if (source.startsWith('meeting:')) return 'Meeting';
  return source.replace(/[-_]+/g, ' ');
};

export const TasksWidget: React.FC<TasksWidgetProps> = ({
  todos,
  reminders,
  isLoading,
  isMinimized = false,
  onToggleMinimized,
  onRefresh,
  onAddTodo,
  onAddReminder,
  onCompleteTodo,
  onCompleteReminder,
}) => {
  const [mode, setMode] = useState<'todos' | 'reminders'>('todos');
  const [title, setTitle] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [notes, setNotes] = useState('');
  const [priority, setPriority] = useState(3);
  const [isSaving, setIsSaving] = useState(false);
  const [completingId, setCompletingId] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState('');
  const [isComposerOpen, setIsComposerOpen] = useState(false);

  const activeItems = mode === 'todos' ? todos : reminders;
  const totalItems = todos.length + reminders.length;
  const taskSummary = [
    formatPanelItemSummary(todos.length, 'todo', 'todos'),
    formatPanelItemSummary(reminders.length, 'reminder', 'reminders'),
  ].join(' / ');

  const completeItem = async (item: TodoItem | ReminderItem) => {
    if (completingId) return;

    setErrorMessage('');
    setCompletingId(item.id);
    try {
      if (mode === 'todos') {
        await onCompleteTodo(item.id);
      } else {
        await onCompleteReminder(item.id);
      }
    } catch (error: any) {
      setErrorMessage(error?.message || `Could not complete ${mode === 'todos' ? 'todo' : 'reminder'}.`);
    } finally {
      setCompletingId(null);
    }
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    const cleanTitle = title.trim();
    if (!cleanTitle) return;

    setIsSaving(true);
    try {
      if (mode === 'todos') {
        await onAddTodo(cleanTitle, priority, toIsoDateTime(dueDate), notes.trim());
      } else {
        await onAddReminder(cleanTitle, toIsoDateTime(dueDate), notes.trim());
      }
      setTitle('');
      setDueDate('');
      setNotes('');
      setPriority(3);
      setIsComposerOpen(false);
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className={`${WIDGET_CARD} ${isMinimized ? 'min-h-[96px]' : 'h-full min-h-0'}`}>
      <div className={WIDGET_HEADER}>
        <div className="min-w-0">
          <h3 className="jx-headline">Tasks</h3>
          <p className="jx-caption mt-0.5 truncate">{taskSummary}</p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            onClick={onRefresh}
            className="jx-button jx-button-secondary"
          >
            {isLoading ? 'Syncing' : 'Sync'}
          </button>
          {onToggleMinimized && (
            <MinimizeButton minimized={isMinimized} onToggle={onToggleMinimized} title={isMinimized ? 'Expand tasks' : 'Minimize tasks'} />
          )}
        </div>
      </div>

      {isMinimized ? (
        <div className="grid grid-cols-[1fr_auto] items-center gap-3 px-5 pb-4">
          <div className="min-w-0">
            <div className="text-[14px] font-semibold">{taskSummary}</div>
            <div className="jx-caption mt-0.5 truncate">
              {totalItems === 1 ? 'One open item' : `${totalItems} open items`}
            </div>
          </div>
          <div className="flex gap-2">
            <span className="jx-chip jx-chip-blue jx-chip-md tabular-nums" title={`${todos.length} todos`}>
              {todos.length}
            </span>
            <span className="jx-chip jx-chip-orange jx-chip-md tabular-nums" title={`${reminders.length} reminders`}>
              {reminders.length}
            </span>
          </div>
        </div>
      ) : (
      <>
      <div className="flex flex-wrap items-center justify-between gap-2 px-5">
        <div className="jx-segmented" role="group" aria-label="Task list">
          {(['todos', 'reminders'] as const).map(item => (
            <button
              key={item}
              type="button"
              onClick={() => setMode(item)}
              aria-pressed={mode === item}
              className="jx-segment"
            >
              {item === 'todos' ? `To-do's ${todos.length}` : `Reminders ${reminders.length}`}
            </button>
          ))}
        </div>
        <button
          type="button"
          onClick={() => setIsComposerOpen(value => !value)}
          aria-pressed={isComposerOpen}
          className={`jx-button ${isComposerOpen ? 'jx-button-secondary' : ''}`}
          title={isComposerOpen ? 'Hide add form' : 'Add a task or reminder'}
        >
          {isComposerOpen ? 'Close' : 'Add'}
        </button>
      </div>

      {errorMessage && (
        <div className="jx-notice jx-notice-red mx-5 mt-3">
          {errorMessage}
        </div>
      )}

      {isComposerOpen && (
      <form onSubmit={submit} className="jx-inset mx-5 mt-4 space-y-3 p-4">
        <input
          value={title}
          onChange={event => setTitle(event.target.value)}
          placeholder={mode === 'todos' ? 'Add todo...' : 'Add reminder...'}
          aria-label={mode === 'todos' ? 'Todo title' : 'Reminder title'}
          className="jx-input"
          style={FIELD_ON_INSET}
        />
        <div className="flex flex-col gap-2 sm:flex-row">
          {mode === 'todos' && (
            <select
              value={priority}
              onChange={event => setPriority(Number(event.target.value))}
              className="jx-select"
              style={{ ...FIELD_ON_INSET, width: 'auto' }}
              title="Priority"
              aria-label="Priority"
            >
              {[5, 4, 3, 2, 1].map(value => <option key={value} value={value}>P{value}</option>)}
            </select>
          )}
          <input
            type="datetime-local"
            value={dueDate}
            onChange={event => setDueDate(event.target.value)}
            aria-label="Due date"
            className="jx-input min-w-0 flex-1"
            style={FIELD_ON_INSET}
          />
          <button
            type="submit"
            disabled={isSaving || !title.trim()}
            className="jx-button"
          >
            Add
          </button>
        </div>
        <input
          value={notes}
          onChange={event => setNotes(event.target.value)}
          placeholder="Notes"
          aria-label="Notes"
          className="jx-input"
          style={FIELD_ON_INSET}
        />
      </form>
      )}

      <div className="custom-scrollbar flex-1 space-y-2 overflow-y-auto px-5 pb-5 pt-4">
        {activeItems.length === 0 ? (
          <div className="jx-empty text-center">
            {mode === 'todos' ? 'No open todos' : 'No open reminders'}
          </div>
        ) : (
          activeItems.map(item => (
            <div key={item.id} className="jx-inset px-3.5 py-3">
              <div className="flex items-start gap-3">
                <button
                  type="button"
                  onClick={() => completeItem(item)}
                  disabled={completingId !== null}
                  aria-label={`Mark ${item.title} complete`}
                  className="mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-full transition hover:bg-[var(--jx-accent-soft)] disabled:cursor-wait disabled:opacity-70"
                  style={{ boxShadow: `inset 0 0 0 1.5px ${completingId === item.id ? 'var(--jx-accent)' : 'var(--jx-label-tertiary)'}` }}
                  title={completingId === item.id ? 'Completing...' : 'Mark complete'}
                >
                  {completingId === item.id && <span className="h-2.5 w-2.5 rounded-full" style={{ background: 'var(--jx-accent)' }}></span>}
                </button>
                <div className="min-w-0 flex-1">
                  <div className="custom-scrollbar max-h-24 overflow-y-auto break-words pr-1 text-[14px] font-semibold leading-5">{item.title}</div>
                  <div className="mt-2 flex flex-wrap items-center gap-1.5">
                    {mode === 'todos' && 'priority' in item && (
                      <span className={`jx-chip jx-chip-md ${priorityTone(item.priority)}`}>
                        P{item.priority}
                      </span>
                    )}
                    <span className="jx-chip jx-chip-md">
                      {formatDueDate(item.dueDate)}
                    </span>
                    {formatTaskSource(item.source) && (
                      <span title={item.source} className="jx-chip jx-chip-md max-w-full">
                        {formatTaskSource(item.source)}
                      </span>
                    )}
                  </div>
                  {item.notes && <div className="jx-body jx-secondary custom-scrollbar mt-2 max-h-16 overflow-y-auto break-words pr-1">{item.notes}</div>}
                </div>
              </div>
            </div>
          ))
        )}
      </div>
      </>
      )}
    </div>
  );
};

interface MeetingRecorderWidgetProps {
  status: MeetingRecorderStatus;
  title: string;
  transcript: string;
  elapsedSeconds: number;
  lastSummary: string;
  lastActionItems: MeetingActionItem[];
  onTitleChange: (title: string) => void;
  onStart: () => void;
  onPause: () => void;
  onResume: () => void;
  onStop: () => void;
}

const formatElapsed = (seconds: number) => {
  const mins = Math.floor(seconds / 60).toString().padStart(2, '0');
  const secs = Math.floor(seconds % 60).toString().padStart(2, '0');
  return `${mins}:${secs}`;
};

export const MeetingRecorderWidget: React.FC<MeetingRecorderWidgetProps> = ({
  status,
  title,
  transcript,
  elapsedSeconds,
  lastSummary,
  lastActionItems,
  onTitleChange,
  onStart,
  onPause,
  onResume,
  onStop,
}) => {
  const isActive = status === 'recording' || status === 'paused' || status === 'processing';
  const transcriptPreview = transcript.trim().split('\n').slice(-5).join('\n');

  return (
    <div className={`${WIDGET_CARD} min-h-[280px] shrink-0`}>
      <div className={WIDGET_HEADER}>
        <div className="flex min-w-0 items-center gap-2.5">
          <span
            className={`jx-dot ${status === 'recording' || status === 'processing' ? 'animate-pulse' : ''}`}
            style={{ background: status === 'recording' ? 'var(--jx-red)' : status === 'paused' ? 'var(--jx-orange)' : status === 'processing' ? 'var(--jx-accent)' : undefined }}
            aria-hidden="true"
          />
          <div className="min-w-0">
            <h3 className="jx-headline truncate">Recorder</h3>
            <p className="jx-caption mt-0.5 truncate capitalize">{status}</p>
          </div>
        </div>
        <div className="jx-chip jx-chip-md tabular-nums" style={{ fontSize: 13 }}>{formatElapsed(elapsedSeconds)}</div>
      </div>

      <div className="grid min-h-0 flex-1 grid-cols-1 gap-4 px-5 pb-5 2xl:grid-cols-[minmax(200px,240px)_minmax(140px,1fr)]">
        <div className="flex min-w-0 flex-col gap-2">
          <input
            value={title}
            onChange={event => onTitleChange(event.target.value)}
            placeholder="Meeting title"
            aria-label="Meeting title"
            disabled={status === 'processing'}
            className="jx-input disabled:opacity-60"
          />
          <div className="grid grid-cols-2 gap-2">
            {!isActive ? (
              <button type="button" onClick={onStart} className="jx-button col-span-2">
                Start
              </button>
            ) : (
              <>
                {status === 'paused' ? (
                  <button type="button" onClick={onResume} className="jx-button jx-button-secondary">
                    Resume
                  </button>
                ) : (
                  <button type="button" onClick={onPause} disabled={status !== 'recording'} className="jx-button jx-button-secondary">
                    Pause
                  </button>
                )}
                <button type="button" onClick={onStop} disabled={status === 'processing'} className="jx-button jx-button-danger">
                  Save
                </button>
              </>
            )}
          </div>
          <div className="jx-caption">Source: browser · Gemini Live</div>
        </div>

        <div className="jx-inset min-h-0 overflow-hidden p-3.5">
          <div className="jx-section-label mb-2">
            {transcriptPreview ? 'Live transcript' : lastSummary ? 'Last summary' : 'Transcript'}
          </div>
          <div className="jx-body custom-scrollbar h-full overflow-y-auto whitespace-pre-wrap break-words pr-2">
            {transcriptPreview || lastSummary || 'Start recording to capture transcript, audio, summary, and action items.'}
            {!transcriptPreview && lastActionItems.length > 0 && (
              <div className="mt-2" style={{ color: 'var(--jx-accent)' }}>
                {lastActionItems.map((item, index) => `Action ${index + 1}: ${item.title}`).join('\n')}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

interface CallAssistWidgetProps {
  status: CallAssistStatus;
  transcript: string;
  draftReply: string;
  elapsedSeconds: number;
  errorMessage: string;
  className?: string;
  onStart: () => void;
  onStop: () => void;
  onSuggestReply: () => void;
  onSpeakReply: () => void;
  onClear: () => void;
}

export const CallAssistWidget: React.FC<CallAssistWidgetProps> = ({
  status,
  transcript,
  draftReply,
  elapsedSeconds,
  errorMessage,
  className = '',
  onStart,
  onStop,
  onSuggestReply,
  onSpeakReply,
  onClear,
}) => {
  const isActive = status === 'listening' || status === 'thinking' || status === 'speaking';
  const transcriptPreview = transcript.trim().split('\n').slice(-6).join('\n');
  const statusTone = status === 'listening'
    ? 'var(--jx-green)'
    : status === 'thinking'
      ? 'var(--jx-accent)'
      : status === 'speaking'
        ? 'var(--jx-orange)'
        : status === 'error'
          ? 'var(--jx-red)'
          : 'var(--jx-label-tertiary)';

  return (
    <div className={`${WIDGET_CARD} min-h-[320px] ${className}`}>
      <div className={WIDGET_HEADER}>
        <div className="flex min-w-0 items-center gap-2.5">
          <span className={`jx-dot ${status === 'thinking' || status === 'speaking' ? 'animate-pulse' : ''}`} style={{ background: statusTone }} aria-hidden="true" />
          <div className="min-w-0">
            <h3 className="jx-headline truncate">Calls</h3>
            <p className="jx-caption mt-0.5 truncate capitalize">{status}</p>
          </div>
        </div>
        <div className="jx-chip jx-chip-md tabular-nums" style={{ fontSize: 13 }}>{formatElapsed(elapsedSeconds)}</div>
      </div>

      <div className="flex flex-wrap gap-2 px-5">
        {!isActive ? (
          <button type="button" onClick={onStart} className="jx-button" title="Start call assist">
            Call
          </button>
        ) : (
          <button type="button" onClick={onStop} className="jx-button jx-button-danger" title="Stop call assist">
            Stop
          </button>
        )}
        <button
          type="button"
          onClick={onSuggestReply}
          disabled={!transcript.trim() || status === 'thinking'}
          className="jx-button jx-button-secondary"
          title="Suggest a reply"
        >
          Suggest
        </button>
        <button
          type="button"
          onClick={onSpeakReply}
          disabled={!draftReply.trim() || status === 'speaking'}
          className="jx-button jx-button-secondary"
          title="Speak the draft reply"
        >
          Speak
        </button>
        <button type="button" onClick={onClear} className="jx-button jx-button-secondary" title="Clear transcript and draft">
          Clear
        </button>
      </div>

      {errorMessage && (
        <div className="jx-notice jx-notice-red mx-5 mt-3">
          {errorMessage}
        </div>
      )}

      <div className="grid min-h-0 flex-1 grid-cols-1 gap-3 overflow-hidden p-5 2xl:grid-cols-2">
        <div className="min-h-0 overflow-hidden">
          <div className="jx-section-label mb-2">Caller transcript</div>
          <div className="jx-inset jx-body custom-scrollbar h-28 overflow-y-auto whitespace-pre-wrap p-3.5 md:h-32">
            {transcriptPreview || 'Answer the call on the Mac, set speaker audio loud enough for the mic, then start call assist.'}
          </div>
        </div>
        <div className="min-h-0 overflow-hidden">
          <div className="jx-section-label mb-2">Draft reply</div>
          <div className="jx-notice jx-notice-orange custom-scrollbar h-28 overflow-y-auto whitespace-pre-wrap p-3.5 md:h-32">
            {draftReply || 'Suggested replies will appear here before Jasper speaks.'}
          </div>
        </div>
      </div>
    </div>
  );
};

type EmailWidgetState = {
  loading: boolean;
  error: string;
  notice: string;
  connected: boolean;
  pendingAuthorization: boolean;
  statusUnavailable: boolean;
  // The owner's own Google sign-in file: whether Gmail is waiting for one,
  // whether one is saved, and the address Google must send people back to.
  ownGoogleClient: { needed: boolean; saved: boolean; redirectUri: string };
  // Where the mail comes from: Gmail connected to Jasper, or the Mac's own
  // Mail app (any account added in System Settings › Internet Accounts).
  source: 'gmail' | 'mac-mail';
  // Why the Mac's Mail app can't be read yet ('' when that's not known).
  macMailReason: string;
  macMailMessage: string;
  updatedAt: string;
  counts: {
    total: number;
    urgent: number;
    needsReply: number;
    draftsReady: number;
    fyi: number;
  };
  items: any[];
  stagedAction: any | null;
};

const emailEmptyState: EmailWidgetState = {
  loading: true,
  error: '',
  notice: '',
  connected: false,
  pendingAuthorization: false,
  statusUnavailable: false,
  ownGoogleClient: { needed: false, saved: false, redirectUri: '' },
  source: 'gmail',
  macMailReason: '',
  macMailMessage: '',
  updatedAt: '',
  counts: { total: 0, urgent: 0, needsReply: 0, draftsReady: 0, fyi: 0 },
  items: [],
  stagedAction: null,
};

const emailAge = (value?: string) => {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const minutes = Math.max(1, Math.round((Date.now() - date.getTime()) / 60000));
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours}h`;
  return `${Math.round(hours / 24)}d`;
};

// Time *until* a future timestamp (emailAge measures time since a past one).
const emailCountdown = (value?: string) => {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const ms = date.getTime() - Date.now();
  if (ms <= 0) return 'now';
  if (ms < 3600000) return `in ${Math.max(1, Math.round(ms / 60000))}m`;
  return `in ${Math.round(ms / 3600000)}h`;
};

const emailPriorityStyle = (priority?: number): React.CSSProperties | undefined => {
  if (Number(priority || 0) >= 4) return { background: 'color-mix(in srgb, var(--jx-red) 10%, transparent)' };
  if (Number(priority || 0) === 3) return { background: 'color-mix(in srgb, var(--jx-orange) 12%, transparent)' };
  return undefined;
};

const GMAIL_APP_SETUP_MESSAGE = "Gmail is waiting on Jasper's Google app setup. Once that is configured, you will only need to approve access in Google.";
const GMAIL_APPROVAL_STARTED_MESSAGE = 'Google sign-in opened. Approve access there, then return to Jasper.';

const GOOGLE_SIGN_IN_FILE_MAX_BYTES = 60_000;

const isGmailAppSetupError = (message: string) => /Google OAuth app setup|GOOGLE_CLIENT_ID|Google OAuth Client ID|Gmail setup|missing OAuth Client ID|redirect_uri_mismatch|redirect URI/i.test(message);

export const EmailPriorityWidget: React.FC<{ className?: string }> = ({ className = '' }) => {
  const { confirm: confirmDialog, perform: performConfirmedAction } = useOwnedConfirmation();
  const [state, setState] = useState<EmailWidgetState>(emailEmptyState);
  const [cancellationNotice, setCancellationNotice] = useState('');
  const [busy, setBusy] = useState('');
  const [expandedThreadId, setExpandedThreadId] = useState('');
  const [threadPreview, setThreadPreview] = useState<any | null>(null);
  const refreshEpoch = useRef(0);
  const pendingAuthUrlRef = useRef('');
  const googleFileInputRef = useRef<HTMLInputElement>(null);

  const refresh = async (force = false) => {
    const epoch = ++refreshEpoch.current;
    let statusKnown = false;
    setState(current => ({ ...current, loading: true, error: '', notice: force ? 'Refreshing email triage...' : current.notice }));
    try {
      const status = await executeLocalAgentAction('email_status', {}, 7000);
      if (epoch !== refreshEpoch.current) return;
      statusKnown = true;
      const pendingAuthorization = status.pendingAuthorization === true;
      if (!pendingAuthorization) pendingAuthUrlRef.current = '';
      const connected = Boolean(status.ready || (Array.isArray(status.accounts) && status.accounts.some((account: any) => account?.connected)));
      // The packaged app comes with Jasper's own Google sign-in; a copy run from
      // source asks its owner for theirs.
      const ownGoogleClient = {
        needed: !IS_PACKAGED_APP && status.setupState === 'needs-app-setup',
        saved: !IS_PACKAGED_APP && status.setup?.oauthClientSource === 'saved',
        redirectUri: String(status.setup?.redirectUri || ''),
      };
      const source: EmailWidgetState['source'] = status.provider === 'mac-mail' ? 'mac-mail' : 'gmail';
      const macMailReason = status.macMail && status.macMail.available === false ? String(status.macMail.reason || '') : '';
      const macMailMessage = macMailReason ? String(status.macMail?.message || '') : '';
      if (!connected) {
        setState(current => ({
          ...current,
          loading: false,
          error: '',
          // The setup box below says what is needed; the helper's line is for the packaged app.
          notice: force ? (ownGoogleClient.needed ? '' : (status.message || GMAIL_APP_SETUP_MESSAGE)) : current.notice,
          connected: false,
          pendingAuthorization,
          statusUnavailable: false,
          ownGoogleClient,
          source,
          macMailReason,
          macMailMessage,
          stagedAction: null,
          updatedAt: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
          counts: emailEmptyState.counts,
          items: [],
        }));
        return;
      }
      setState(current => ({ ...current, connected, pendingAuthorization, statusUnavailable: false, ownGoogleClient, source, macMailReason, macMailMessage }));
      const digest = await executeLocalAgentAction('read_email_digest', { limit: 5, refresh: force }, 20000);
      if (epoch !== refreshEpoch.current) return;
      setState(current => ({
        ...current,
        loading: false,
        error: '',
        notice: digest.message || current.notice,
        connected,
        updatedAt: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        counts: digest.counts || emailEmptyState.counts,
        items: Array.isArray(digest.items) ? digest.items : [],
      }));
    } catch (error: any) {
      if (epoch !== refreshEpoch.current) return;
      setState(current => ({
        ...current,
        ...(statusKnown ? {} : { connected: false, pendingAuthorization: false, statusUnavailable: true, items: [], stagedAction: null }),
        loading: false,
        error: error?.message || 'Email priority unavailable.',
        updatedAt: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      }));
    }
  };

  useEffect(() => {
    refresh(false);
    const timer = window.setInterval(() => refresh(false), 60000);
    const onMessage = (event: MessageEvent) => {
      if (event.data?.source !== 'jasper-gmail-oauth') return;
      refresh(true);
    };
    window.addEventListener('message', onMessage);
    return () => {
      refreshEpoch.current += 1;
      window.clearInterval(timer);
      window.removeEventListener('message', onMessage);
    };
  }, []);

  const run = async (label: string, fn: () => Promise<void>) => {
    refreshEpoch.current += 1;
    setCancellationNotice('');
    setBusy(label);
    setState(current => ({ ...current, error: '', notice: '' }));
    try {
      await fn();
      await refresh(false);
    } catch (error: any) {
      setState(current => ({ ...current, loading: false, error: error?.message || `${label} failed.` }));
    } finally {
      setBusy('');
    }
  };

  const disconnectGmail = async () => {
    if (!(await confirmDialog({ title: 'Disconnect Gmail from Jasper on this Mac?', message: 'This removes local Gmail tokens and cancels all pending sign-ins. It does not revoke Google permissions or undo messages Google already accepted.', confirmLabel: 'Disconnect', tone: 'danger' }))) return;
    run('disconnect-gmail', async () => {
      const result = await performConfirmedAction(() => executeLocalAgentAction('disconnect_email_account', { all: true, confirmed: true }, 9000), 'Gmail disconnected from Jasper.');
      setState(current => ({ ...current, notice: result.message || 'Gmail disconnected from Jasper on this Mac.' }));
    });
  };

  const cancelGmailSignIn = async () => {
    if (!(await confirmDialog({ title: 'Cancel pending Gmail sign-ins?', message: 'Existing connected accounts remain connected. Unreadable pending sign-in state will be cleared; its count may be unknown. To revoke Google permissions, use your Google account settings.', confirmLabel: 'Cancel sign-in' }))) return;
    void run('cancel-gmail', async () => {
      const result = await executeLocalAgentAction('disconnect_email_account', { cancelPendingOnly: true, confirmed: true }, 9000);
      pendingAuthUrlRef.current = '';
      setCancellationNotice(result.message || 'Pending sign-ins cancelled.');
      setState(current => ({ ...current, pendingAuthorization: false }));
    });
  };

  const saveGoogleSignInFile = (file?: File) => {
    if (!file) return;
    void run('google-sign-in-file', async () => {
      if (file.size > GOOGLE_SIGN_IN_FILE_MAX_BYTES) throw new Error('That file is too large to be a Google sign-in file.');
      // Straight to the helper: the file's contents are never kept on this page.
      const message = await changeGoogleSignInFile({ clientConfigJson: await file.text() });
      setState(current => ({ ...current, notice: message }));
    });
  };

  const removeGoogleSignInFile = async () => {
    if (!(await confirmDialog({ title: 'Remove the Google sign-in file from this Mac?', message: 'Gmail cannot be connected again until you choose the file again. Accounts that are already connected stay connected.', confirmLabel: 'Remove file', tone: 'danger' }))) return;
    void run('google-sign-in-file', async () => {
      const message = await changeGoogleSignInFile({ remove: true });
      setState(current => ({ ...current, notice: message }));
    });
  };

  const copyGoogleRedirectAddress = async () => {
    let notice = 'Address copied.';
    try { await navigator.clipboard.writeText(state.ownGoogleClient.redirectUri); } catch { notice = 'Copying is blocked here. Select the address and copy it.'; }
    setState(current => ({ ...current, error: '', notice }));
  };

  const connectGmail = async () => {
    refreshEpoch.current += 1;
    setCancellationNotice('');
    setBusy('connect-gmail');
    setState(current => ({ ...current, error: '', notice: '' }));
    let failure = '';
    try {
      // Retry the same pending URL after popup blocking instead of consuming
      // another OAuth start or pretending its server-side state was cancelled.
      const result = pendingAuthUrlRef.current ? { authUrl: pendingAuthUrlRef.current } : await executeLocalAgentAction('start_email_oauth', {}, 9000);
      if (result.authUrl) {
        pendingAuthUrlRef.current = result.authUrl;
        const popup = window.open(result.authUrl, 'jasper-gmail-oauth', 'width=720,height=820');
        if (!popup) throw new Error('Google sign-in could not open. Allow pop-ups for Jasper, then choose Reopen Google sign-in.');
        setState(current => ({ ...current, pendingAuthorization: true }));
      }
      setState(current => ({ ...current, notice: result.authUrl ? GMAIL_APPROVAL_STARTED_MESSAGE : (result.message || 'Gmail connection started.') }));
    } catch (error: any) {
      const message = String(error?.message || '');
      failure = isGmailAppSetupError(message) ? GMAIL_APP_SETUP_MESSAGE : (message || 'Gmail connection could not start.');
    } finally {
      await refresh(false);
      setState(current => ({ ...current, loading: false, error: failure || current.error }));
      setBusy('');
    }
  };

  const viewThread = (item: any) => run(`view-${item.id}`, async () => {
    const result = await executeLocalAgentAction('get_email_thread', { accountId: item.accountId, threadId: item.threadId }, 12000);
    setExpandedThreadId(item.threadId);
    setThreadPreview(result.thread || null);
  });

  const draftReply = (item: any) => run(`draft-${item.id}`, async () => {
    const result = await executeLocalAgentAction('draft_email_reply', { accountId: item.accountId, threadId: item.threadId }, 16000);
    setState(current => ({ ...current, notice: result.reason || result.message || 'Draft reply prepared.' }));
  });

  const stageSend = (item: any) => run(`stage-${item.id}`, async () => {
    const draft = await executeLocalAgentAction('draft_email_reply', { accountId: item.accountId, threadId: item.threadId }, 16000);
    const result = await executeLocalAgentAction('stage_email_action', {
      type: 'send_reply',
      accountId: item.accountId,
      threadId: item.threadId,
      to: item.sender,
      subject: item.subject,
      body: draft.draftReply,
    }, 7000);
    setState(current => ({ ...current, stagedAction: result.stagedAction || null, notice: result.message || 'Email action staged.' }));
  });

  const stageArchive = (item: any) => run(`archive-${item.id}`, async () => {
    const result = await executeLocalAgentAction('stage_email_action', {
      type: 'archive',
      accountId: item.accountId,
      threadId: item.threadId,
    }, 7000);
    setState(current => ({ ...current, stagedAction: result.stagedAction || null, notice: result.message || 'Archive staged.' }));
  });

  const confirmStaged = async () => {
    const staged = state.stagedAction;
    if (!staged?.id) return;
    const confirmed = staged.type === 'send_reply'
      ? await confirmDialog({ title: 'Send this email?', message: `From ${staged.emailAddress || staged.accountId} · To ${staged.to} · Subject: ${staged.subject}`, preview: String(staged.body || ''), confirmLabel: 'Send email' })
      : await confirmDialog({ title: `Confirm email action: ${staged.type}?`, message: `Gmail account: ${staged.emailAddress || staged.accountId}`, confirmLabel: 'Confirm' });
    if (!confirmed) return;
    run('confirm-email', async () => {
      const result = await performConfirmedAction(() => executeLocalAgentAction('confirm_email_action', {
        stagedActionId: staged.id,
        confirmed: true,
      }, 20000), 'Email action completed.');
      setState(current => ({ ...current, stagedAction: null, notice: result.message || 'Email action confirmed.' }));
    });
  };

  const showGoogleSignInFile = !state.connected && !state.statusUnavailable && (state.ownGoogleClient.needed || state.ownGoogleClient.saved);
  const fromMacMail = state.connected && state.source === 'mac-mail';
  // Only on a Mac whose helper can use Mail: not on other systems or when it's turned off.
  const showMacMailSetup = !state.connected && !state.statusUnavailable && Boolean(state.macMailReason) && !['not-mac', 'off'].includes(state.macMailReason);

  return (
    <div className={`${WIDGET_CARD} min-h-0 ${className}`}>
      <div className={WIDGET_HEADER}>
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="jx-dot" style={{ background: state.connected ? 'var(--jx-green)' : 'var(--jx-orange)' }} aria-hidden="true" />
          <div className="min-w-0">
            <h3 className="jx-headline truncate">Inbox</h3>
            <p className="jx-caption mt-0.5 truncate">{fromMacMail ? 'From the Mac’s Mail app' : state.connected ? 'Gmail priority queue' : 'Email setup'}</p>
          </div>
        </div>
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
          {(state.pendingAuthorization || state.statusUnavailable) && (
            <button type="button" onClick={cancelGmailSignIn} disabled={Boolean(busy)} className="jx-button jx-button-secondary">
              {busy === 'cancel-gmail' ? 'Cancelling' : 'Cancel sign-in'}
            </button>
          )}
          {state.connected && !fromMacMail && (
            <button
              type="button"
              onClick={disconnectGmail}
              disabled={state.loading || Boolean(busy)}
              className="jx-button jx-button-danger"
            >
              {busy === 'disconnect-gmail' ? 'Disconnecting' : 'Disconnect'}
            </button>
          )}
          <button
            type="button"
            onClick={() => refresh(true)}
            disabled={state.loading || Boolean(busy)}
            className="jx-button jx-button-secondary"
          >
            Refresh
          </button>
        </div>
      </div>
      {state.pendingAuthorization && <p role="status" className="jx-body jx-secondary mx-5 mb-2">Gmail sign-in is pending. You can cancel it here, including after reopening Jasper.</p>}
      {state.statusUnavailable && <p role="status" className="jx-body jx-secondary mx-5 mb-2">Gmail connection status is unavailable. You can still cancel pending sign-ins without changing saved accounts.</p>}
      {showGoogleSignInFile && (
        <div role="group" aria-label="Google sign-in file" className="jx-inset mx-5 mb-2 p-4">
          <input
            ref={googleFileInputRef}
            type="file"
            accept=".json,application/json"
            aria-label="Google sign-in file"
            className="hidden"
            onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; saveGoogleSignInFile(file); }}
          />
          {state.ownGoogleClient.saved ? (
            <>
              <p className="jx-caption">Your Google sign-in file is saved on this Mac.</p>
              <div className="mt-2 flex flex-wrap gap-2">
                <button type="button" onClick={() => googleFileInputRef.current?.click()} disabled={Boolean(busy)} className="jx-button jx-button-secondary">Replace file</button>
                <button type="button" onClick={removeGoogleSignInFile} disabled={Boolean(busy)} className="jx-button jx-button-danger">Remove file</button>
              </div>
            </>
          ) : (
            <>
              <p className="text-[13px] font-semibold">Gmail needs your Google sign-in file</p>
              <ol className="jx-caption mt-2 list-decimal space-y-1.5 pl-4">
                <li>In Google Cloud, create an OAuth client ID of type “Web application”.</li>
                <li>
                  Under “Authorized redirect URIs”, add this address:
                  <span className="mt-1 flex flex-wrap items-center gap-2">
                    <code className="select-all break-all">{state.ownGoogleClient.redirectUri}</code>
                    <button type="button" onClick={copyGoogleRedirectAddress} className="jx-button jx-button-secondary">Copy address</button>
                  </span>
                </li>
                <li>Download the client’s JSON file and choose it here.</li>
              </ol>
              <button type="button" onClick={() => googleFileInputRef.current?.click()} disabled={Boolean(busy)} className="jx-button jx-button-secondary mt-3 w-full">
                {busy === 'google-sign-in-file' ? 'Saving' : 'Choose the file from Google'}
              </button>
              <p className="jx-caption mt-2">The file stays on this Mac, in Jasper’s private Gmail folder.</p>
            </>
          )}
        </div>
      )}
      {showMacMailSetup && (
        <div role="group" aria-label="Use the Mac's Mail app" className="jx-inset mx-5 mb-2 p-4">
          <p className="text-[13px] font-semibold">Easiest: add your email to the Mac’s Mail app</p>
          <p className="jx-caption mt-1">
            In System Settings › Internet Accounts, add Google (or any email account) and turn on Mail. Jasper reads your inbox from there. No Google Cloud setup.
          </p>
          {['no-access', 'unreadable'].includes(state.macMailReason) && state.macMailMessage && (
            <p className="jx-caption mt-2" style={{ color: 'var(--jx-orange)' }}>{state.macMailMessage}</p>
          )}
        </div>
      )}
      {!state.connected && (
        <div className="jx-inset mx-5 mb-1 p-4">
          <button
            type="button"
            onClick={connectGmail}
            disabled={Boolean(busy) || state.statusUnavailable || (state.pendingAuthorization && !pendingAuthUrlRef.current) || (showGoogleSignInFile && state.ownGoogleClient.needed)}
            className="jx-button w-full"
          >
            {busy === 'connect-gmail' ? 'Opening Google' : state.pendingAuthorization && pendingAuthUrlRef.current ? 'Reopen Google sign-in' : 'Connect Gmail'}
          </button>
          <p className="jx-caption mt-2">
            {showGoogleSignInFile
              ? (state.ownGoogleClient.needed ? 'Connect Gmail turns on once the file is saved.' : 'Jasper opens Google so you can approve access.')
              : 'No Google Cloud setup is needed here. Jasper opens Google for approval when its Gmail connector is ready.'}
          </p>
        </div>
      )}

      <div className="grid grid-cols-2 gap-3 px-5 py-4 sm:grid-cols-4">
        {([
          ['Urgent', state.counts.urgent, 'var(--jx-red)'],
          ['Reply', state.counts.needsReply, 'var(--jx-orange)'],
          ['Draft', state.counts.draftsReady, 'var(--jx-green)'],
          ['FYI', state.counts.fyi, 'var(--jx-accent)'],
        ] as const).map(([label, value, tone]) => (
          <div key={label} className="jx-inset px-4 py-3">
            <div className="flex items-center gap-1.5 text-[12px] font-semibold jx-secondary">
              <span className="jx-dot" style={{ background: tone }} aria-hidden="true" />
              {label}
            </div>
            <div className="jx-stat mt-1">{state.statusUnavailable ? '—' : value}</div>
          </div>
        ))}
      </div>

      {state.error && (
        <div className="jx-notice jx-notice-red mx-5 mb-3">
          {state.error}
        </div>
      )}
      {state.notice && !state.error && (
        <div className="jx-notice mx-5 mb-3">
          {state.notice}
        </div>
      )}
      {cancellationNotice && (
        <div role="status" aria-label="Gmail sign-in cancellation" className="jx-notice mx-5 mb-3">
          {cancellationNotice}
        </div>
      )}

      <div className="custom-scrollbar min-h-0 flex-1 space-y-2 overflow-y-auto px-5 pb-5">
        {state.loading && !state.items.length && (
          <div className="jx-empty">
            Loading email priority...
          </div>
        )}
        {!state.loading && !state.items.length && (
          <div className="jx-empty text-center">
            {state.statusUnavailable ? 'Email status unavailable' : 'Nothing needs attention'}
          </div>
        )}
        {state.items.map(item => (
          <div key={item.id} className="jx-inset p-3.5" style={emailPriorityStyle(item.priority)}>
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="jx-caption truncate font-medium">{item.sender || 'Unknown sender'}</div>
                <div className="mt-0.5 truncate text-[14px] font-semibold">{item.subject}</div>
              </div>
              <div className="jx-caption shrink-0 text-right tabular-nums">
                <div className="font-semibold">P{item.priority}</div>
                <div>{emailAge(item.receivedAt)}</div>
              </div>
            </div>
            <div className="jx-body jx-secondary mt-2 line-clamp-2">{item.reason}</div>
            <div className="mt-3 flex flex-wrap gap-1.5">
              <button type="button" onClick={() => viewThread(item)} disabled={Boolean(busy)} className="jx-button jx-button-secondary">View</button>
              <button type="button" onClick={() => draftReply(item)} disabled={Boolean(busy) || item.injectionFlagged} className="jx-button jx-button-secondary">Draft</button>
              {item.source === 'mac-mail' ? (
                // Mail sends and archives its own mail; Jasper only reads it.
                typeof item.openUrl === 'string' && item.openUrl.startsWith('message://') && (
                  <a href={item.openUrl} className="jx-button jx-button-secondary">Open in Mail</a>
                )
              ) : (
                <>
                  <button type="button" onClick={() => stageSend(item)} disabled={Boolean(busy) || item.injectionFlagged || !item.needsReply} className="jx-button jx-button-secondary">Stage send</button>
                  <button type="button" onClick={() => stageArchive(item)} disabled={Boolean(busy)} className="jx-button jx-button-secondary">Archive</button>
                </>
              )}
            </div>
          </div>
        ))}
      </div>

      {threadPreview && expandedThreadId && (
        <div className="jx-inset jx-body custom-scrollbar mx-5 mb-5 max-h-28 overflow-y-auto p-3.5">
          <div className="mb-1 font-semibold">{threadPreview.subject}</div>
          {(threadPreview.messages || []).slice(-2).map((message: any) => (
            <div key={message.id} className="jx-secondary mb-1">
              <span className="font-semibold" style={{ color: 'var(--jx-label)' }}>{message.from}: </span>{message.bodyExcerpt || message.snippet}
            </div>
          ))}
        </div>
      )}

      {state.stagedAction && (
        <div className="jx-notice jx-notice-orange mx-5 mb-5">
          <div className="truncate text-[13px] font-semibold">
            Staged {state.stagedAction.type} expires {emailCountdown(state.stagedAction.expiresAt)}
          </div>
          <button type="button" onClick={confirmStaged} disabled={Boolean(busy)} className="jx-button mt-2 w-full">
            Confirm
          </button>
        </div>
      )}

      <div className="jx-caption px-5 py-3" style={{ borderTop: '0.5px solid var(--jx-separator)' }}>
        Updated {state.updatedAt || 'standby'}
      </div>
    </div>
  );
};

export const VisionWidget: React.FC<{ isActive: boolean, videoRef: React.RefObject<HTMLVideoElement | null>, lastFrame?: VisionFrameMeta | null }> = ({ isActive, videoRef, lastFrame }) => {
    const frameAge = lastFrame ? Math.max(0, Math.round((Date.now() - new Date(lastFrame.capturedAt).getTime()) / 1000)) : null;

    return (
        <div className={`${WIDGET_CARD} aspect-video w-full`}>
             <div className="jx-material absolute left-0 right-0 top-0 z-20 flex items-center justify-between gap-3 px-5 py-3" style={{ borderBottom: '0.5px solid var(--jx-separator)' }}>
                <h3 className="jx-headline flex items-center gap-2">
                    <span className={`jx-dot ${isActive ? 'animate-pulse' : ''}`} style={isActive ? { background: 'var(--jx-red)' } : undefined} aria-hidden="true"></span>
                    <span>Camera</span>
                </h3>
                <div className="jx-caption truncate">
                    {lastFrame ? `${lastFrame.width}×${lastFrame.height} ${lastFrame.mode} · ${frameAge}s ago` : 'No snapshot'}
                </div>
             </div>
             <div className="jx-material jx-caption absolute bottom-0 left-0 right-0 z-20 flex justify-between gap-2 px-5 py-2" style={{ borderTop: '0.5px solid var(--jx-separator)' }}>
                <span className="font-semibold" style={{ color: 'var(--jx-label)' }}>{isActive ? 'Snapshot ready' : 'Offline'}</span>
                <span className="truncate">{isActive ? 'Live camera input' : 'Camera idle'}</span>
             </div>

             {/* Main Video Area */}
             <div className="relative flex h-full w-full items-center justify-center pb-10 pt-12" style={{ background: 'var(--jx-fill)' }}>
                <video
                    ref={videoRef}
                    autoPlay
                    muted
                    playsInline
                    className={`h-full w-full object-contain transition-opacity duration-500 ${isActive ? 'opacity-100' : 'opacity-10 grayscale'}`}
                />

                {!isActive && (
                    <div className="absolute inset-x-5 bottom-16 top-20 flex flex-col items-center justify-center gap-2 rounded-[12px]">
                        <svg viewBox="0 0 24 24" className="h-8 w-8" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ color: 'var(--jx-label-tertiary)' }}><path d="M3 7.5h11.5v9H3z" /><path d="m14.5 10.5 5.5-3v9l-5.5-3" /><path d="M3 3l18 18" /></svg>
                        <span className="text-[14px] font-medium jx-secondary">Camera is off</span>
                    </div>
                )}
             </div>
        </div>
    );
};
