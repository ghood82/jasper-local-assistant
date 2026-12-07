import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { executeLocalAgentAction } from '../utils/computerAgent';
import {
  CLEAN_INSTALL_CHECKLIST_SECTIONS,
  allCleanInstallChecklistItems,
  buildCleanInstallChecklistText,
  cleanInstallEvidenceReadiness,
  type CleanInstallEvidenceInput,
  type CleanInstallResult,
} from '../utils/cleanInstallEvidence';
import { parseCleanInstallChecklistText } from '../utils/cleanInstallChecklistValidator.js';

type CleanInstallEvidencePanelProps = {
  onLog?: (message: string, source: 'SYSTEM' | 'JARVIS' | 'USER') => void;
};

type ChecklistValidationReport = {
  valid: boolean;
  result: string;
  checkedCount: number;
  checkboxCount: number;
  issues: string[];
  summary: string;
};

const DEFAULT_DMG_FILENAME = 'Jasper Alpha-darwin-arm64.dmg';
const DEFAULT_ZIP_FILENAME = 'Jasper Alpha-darwin-arm64.zip';

const defaultDate = () => new Date().toISOString().slice(0, 10);

const safeFilePart = (value: string) => String(value || '')
  .trim()
  .replace(/[^a-z0-9._-]+/gi, '-')
  .replace(/^-+|-+$/g, '')
  .slice(0, 80) || 'tester';

const fieldClass = 'jx-input mt-1.5 !min-h-[36px] !text-[14px]';

export const CleanInstallEvidencePanel: React.FC<CleanInstallEvidencePanelProps> = ({ onLog }) => {
  const [form, setForm] = useState<CleanInstallEvidenceInput>({
    artifactKind: 'dmg',
    artifactFileName: DEFAULT_DMG_FILENAME,
    dmgFilename: DEFAULT_DMG_FILENAME,
    zipFallbackFileName: DEFAULT_ZIP_FILENAME,
    zipFallbackFilename: '',
    date: defaultDate(),
    startingCondition: 'no Jasper repo, no Node requirement, no Terminal steps.',
    result: 'FAIL',
    blockingIssue: '',
    checkedItems: [],
  });
  const [busy, setBusy] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [runtimeSummary, setRuntimeSummary] = useState('');
  const [diagnosticsPath, setDiagnosticsPath] = useState('');
  const [returnedValidation, setReturnedValidation] = useState<ChecklistValidationReport | null>(null);

  const checkedItems = useMemo(() => new Set(form.checkedItems || []), [form.checkedItems]);
  const readiness = useMemo(() => cleanInstallEvidenceReadiness(form), [form]);
  const allItems = useMemo(() => allCleanInstallChecklistItems(), []);
  const checkedCount = readiness.checkedCount;
  const totalCount = readiness.checkboxCount;

  const updateField = (key: keyof CleanInstallEvidenceInput, value: string) => {
    setForm(current => ({ ...current, [key]: value }));
  };

  const setResult = (result: CleanInstallResult) => {
    setForm(current => ({
      ...current,
      result,
      blockingIssue: result === 'PASS' && !current.blockingIssue ? 'None' : current.blockingIssue,
    }));
  };

  const toggleItem = (item: string) => {
    setForm(current => {
      const next = new Set(current.checkedItems || []);
      if (next.has(item)) next.delete(item);
      else next.add(item);
      return { ...current, checkedItems: Array.from(next) };
    });
  };

  const markAll = () => {
    setForm(current => ({ ...current, checkedItems: allItems }));
  };

  const clearChecks = () => {
    setForm(current => ({ ...current, checkedItems: [] }));
  };

  const refreshRuntime = useCallback(async () => {
    setBusy(current => current || 'runtime');
    setError('');
    try {
      const [systemResult, runtimeResult] = await Promise.all([
        executeLocalAgentAction('system_info', {}, 10000),
        executeLocalAgentAction('runtime_status', {}, 20000),
      ]);
      const system = systemResult.system || {};
      const runtime = runtimeResult.runtime || {};
      const localAgent = runtime.localAgent || {};
      const providers = runtime.providers || {};
      const macModel = [
        system.platform === 'darwin' ? 'Mac' : system.platform,
        system.arch,
        system.memoryGb ? `${system.memoryGb}GB RAM` : '',
      ].filter(Boolean).join(' / ');
      const macosVersion = system.release ? `Darwin ${system.release}` : '';
      setForm(current => ({
        ...current,
        macModel: current.macModel || macModel,
        macosVersion: current.macosVersion || macosVersion,
      }));
      const configuredProviders = [
        providers.openaiConfigured ? 'OpenAI' : '',
        providers.geminiConfigured ? 'Gemini' : '',
        providers.elevenLabsConfigured ? 'ElevenLabs' : '',
      ].filter(Boolean);
      setRuntimeSummary([
        localAgent.baseUrl ? `Local agent ${localAgent.baseUrl}` : '',
        localAgent.uptimeSeconds ? `uptime ${localAgent.uptimeSeconds}s` : '',
        configuredProviders.length ? `${configuredProviders.join(', ')} configured` : 'no provider keys configured',
      ].filter(Boolean).join(' / '));
      setMessage('Runtime evidence refreshed.');
    } catch (runtimeError: any) {
      setError(runtimeError?.message || 'Could not refresh runtime evidence.');
    } finally {
      setBusy(current => (current === 'runtime' ? '' : current));
    }
  }, []);

  useEffect(() => {
    refreshRuntime();
  }, [refreshRuntime]);

  const createDiagnostics = async () => {
    setBusy('diagnostics');
    setMessage('');
    setError('');
    try {
      const result = await executeLocalAgentAction('collect_support_bundle', { setupDiagnostics: false }, 25000);
      const nextPath = result.publicPath || result.path || '';
      setDiagnosticsPath(nextPath);
      setForm(current => ({ ...current, screenshotOrDiagnosticPath: current.screenshotOrDiagnosticPath || nextPath }));
      setMessage(result.message || 'Support diagnostics created.');
      onLog?.('Clean Install Evidence: support diagnostics created.', 'SYSTEM');
      if (result.artifactUrl) window.open(result.artifactUrl, '_blank', 'noopener,noreferrer');
    } catch (diagnosticError: any) {
      setError(diagnosticError?.message || 'Could not create diagnostics.');
    } finally {
      setBusy('');
    }
  };

  const validateReturnedFile = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setBusy('validate');
    setMessage('');
    setError('');
    try {
      const text = await file.text();
      const report = parseCleanInstallChecklistText(text, { sourcePath: file.name }) as ChecklistValidationReport;
      setReturnedValidation(report);
      setMessage(report.valid ? 'Returned evidence passes the validator.' : '');
      onLog?.(`Clean Install Evidence: returned file validation ${report.valid ? 'passed' : 'failed'}.`, 'SYSTEM');
    } catch (validationError: any) {
      setError(validationError?.message || 'Could not validate returned evidence.');
    } finally {
      setBusy('');
    }
  };

  const downloadEvidence = () => {
    const text = buildCleanInstallChecklistText({
      ...form,
      artifactFileName: form.artifactFileName || form.dmgFilename || DEFAULT_DMG_FILENAME,
      screenshotOrDiagnosticPath: form.screenshotOrDiagnosticPath || diagnosticsPath,
    });
    const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `jasper-clean-install-${safeFilePart(form.testerName || form.emailOrTeam || 'tester')}-${form.date || defaultDate()}.txt`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    setMessage(readiness.validatorReady ? 'Clean-install evidence downloaded.' : 'Draft evidence downloaded; unresolved items remain.');
    onLog?.('Clean Install Evidence: checklist downloaded.', 'SYSTEM');
  };

  return (
    <section className="jx jx-card overflow-hidden">
      <div className="px-5 pb-4 pt-5">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
          <div>
            <div className="jx-title">Clean Install Evidence</div>
            <div className="jx-caption mt-1">
              Create the tester checklist needed to widen the direct-download alpha.
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={refreshRuntime}
              disabled={busy === 'runtime'}
              className="jx-button jx-button-secondary max-sm:!min-h-11"
            >
              {busy === 'runtime' ? 'Checking' : 'Check Runtime'}
            </button>
            <button
              type="button"
              onClick={createDiagnostics}
              disabled={busy === 'diagnostics'}
              className="jx-button jx-button-secondary max-sm:!min-h-11"
            >
              {busy === 'diagnostics' ? 'Creating' : 'Create local diagnostics'}
            </button>
            <label
              className={`jx-button jx-button-secondary focus-within:ring-2 focus-within:ring-[color:var(--jx-accent)] max-sm:!min-h-11 ${
                busy === 'validate' ? 'cursor-not-allowed opacity-50' : 'cursor-pointer'
              }`}
            >
              {busy === 'validate' ? 'Validating' : 'Validate Returned File'}
              <input
                type="file"
                accept=".txt,text/plain"
                disabled={busy === 'validate'}
                onChange={validateReturnedFile}
                className="sr-only"
              />
            </label>
          </div>
        </div>
        <div className="mt-4 grid overflow-hidden rounded-[14px] bg-[var(--jx-fill)] md:grid-cols-3 max-md:divide-y-[0.5px] md:divide-x-[0.5px] divide-[color:var(--jx-separator)]">
          <div className="px-4 py-3">
            <div className="text-[12px] font-medium text-[color:var(--jx-label-secondary)]">Checklist</div>
            <div className="mt-0.5 text-[20px] font-bold tabular-nums text-[color:var(--jx-label)]">{checkedCount}/{totalCount}</div>
          </div>
          <div className="px-4 py-3">
            <div className="text-[12px] font-medium text-[color:var(--jx-label-secondary)]">Result</div>
            <div className={`mt-0.5 text-[20px] font-bold ${form.result === 'PASS' ? 'text-[color:var(--jx-green)]' : 'text-[color:var(--jx-orange)]'}`}>{form.result}</div>
          </div>
          <div className="px-4 py-3">
            <div className="text-[12px] font-medium text-[color:var(--jx-label-secondary)]">Validator</div>
            <div className={`mt-1 text-[15px] font-semibold ${readiness.validatorReady ? 'text-[color:var(--jx-green)]' : 'text-[color:var(--jx-label)]'}`}>
              {readiness.validatorReady ? 'Ready' : `${readiness.missingFields.length + readiness.uncheckedItems.length} open`}
            </div>
          </div>
        </div>
        {runtimeSummary && (
          <div className="mt-3 rounded-[10px] bg-[var(--jx-accent-soft)] px-3 py-2 text-[12px] leading-5 text-[color:var(--jx-label)]">
            {runtimeSummary}
          </div>
        )}
      </div>

      {(message || error || diagnosticsPath || returnedValidation) && (
        <div className="space-y-2 px-5 pb-1" aria-live="polite">
          {message && <div className="rounded-[10px] bg-[color-mix(in_srgb,var(--jx-green)_14%,transparent)] px-3 py-2 text-[13px] text-[color:var(--jx-label)]">{message}</div>}
          {diagnosticsPath && (
            <div className="rounded-[10px] bg-[var(--jx-accent-soft)] px-3 py-2 text-[12px] leading-5 text-[color:var(--jx-label)]">
              <span className="font-semibold">Local diagnostics:</span> <span className="font-mono break-all">{diagnosticsPath}</span>
              <p>Nothing is uploaded. Review the file for private details before manually sharing it. Connection setup probes (Messages, Teams and Gmail) are skipped.</p>
            </div>
          )}
          {returnedValidation && (
            <div className={`rounded-[10px] px-3 py-2 text-[12px] leading-5 text-[color:var(--jx-label)] ${
              returnedValidation.valid
                ? 'bg-[color-mix(in_srgb,var(--jx-green)_14%,transparent)]'
                : 'bg-[color-mix(in_srgb,var(--jx-orange)_14%,transparent)]'
            }`}>
              <div className="font-semibold">
                Returned file: {returnedValidation.valid ? 'PASS' : 'NEEDS FIXES'} · {returnedValidation.checkedCount}/{returnedValidation.checkboxCount} · {returnedValidation.result}
              </div>
              <div>{returnedValidation.summary}</div>
              {!returnedValidation.valid && returnedValidation.issues.length > 0 && (
                <div className="mt-1">{returnedValidation.issues.slice(0, 3).join(' / ')}{returnedValidation.issues.length > 3 ? ` / ${returnedValidation.issues.length - 3} more` : ''}</div>
              )}
            </div>
          )}
          {error && <div className="rounded-[10px] bg-[color-mix(in_srgb,var(--jx-red)_14%,transparent)] px-3 py-2 text-[13px] text-[color:var(--jx-label)]">{error}</div>}
        </div>
      )}

      <div className="grid gap-4 p-5 xl:grid-cols-2">
        <div className="space-y-4">
          <div className="grid gap-3 md:grid-cols-2">
            <label className="block">
              <span className="text-[13px] font-medium text-[color:var(--jx-label)]">Name</span>
              <input value={form.testerName || ''} onChange={event => updateField('testerName', event.target.value)} className={fieldClass} />
            </label>
            <label className="block">
              <span className="text-[13px] font-medium text-[color:var(--jx-label)]">Email Or Team</span>
              <input value={form.emailOrTeam || ''} onChange={event => updateField('emailOrTeam', event.target.value)} className={fieldClass} />
            </label>
            <label className="block">
              <span className="text-[13px] font-medium text-[color:var(--jx-label)]">Date</span>
              <input type="date" value={form.date || ''} onChange={event => updateField('date', event.target.value)} className={fieldClass} />
            </label>
            <label className="block">
              <span className="text-[13px] font-medium text-[color:var(--jx-label)]">Mac Model</span>
              <input value={form.macModel || ''} onChange={event => updateField('macModel', event.target.value)} className={fieldClass} />
            </label>
            <label className="block">
              <span className="text-[13px] font-medium text-[color:var(--jx-label)]">macOS Version</span>
              <input value={form.macosVersion || ''} onChange={event => updateField('macosVersion', event.target.value)} className={fieldClass} />
            </label>
            <label className="block">
              <span className="text-[13px] font-medium text-[color:var(--jx-label)]">DMG Filename</span>
              <input value={form.dmgFilename || ''} onChange={event => {
                updateField('dmgFilename', event.target.value);
                updateField('artifactFileName', event.target.value || DEFAULT_DMG_FILENAME);
              }} className={fieldClass} />
            </label>
            <label className="block">
              <span className="text-[13px] font-medium text-[color:var(--jx-label)]">Zip Fallback</span>
              <input value={form.zipFallbackFilename || ''} onChange={event => updateField('zipFallbackFilename', event.target.value)} className={fieldClass} placeholder={DEFAULT_ZIP_FILENAME} />
            </label>
            <label className="block">
              <span className="text-[13px] font-medium text-[color:var(--jx-label)]">SHA-256</span>
              <input value={form.artifactSha256 || ''} onChange={event => updateField('artifactSha256', event.target.value)} className={fieldClass} />
            </label>
          </div>

          <label className="block">
            <span className="text-[13px] font-medium text-[color:var(--jx-label)]">Starting Condition</span>
            <input value={form.startingCondition || ''} onChange={event => updateField('startingCondition', event.target.value)} className={fieldClass} />
          </label>

          <div className="grid gap-3 md:grid-cols-2">
            <label className="block">
              <span className="text-[13px] font-medium text-[color:var(--jx-label)]">Overall Result</span>
              <select value={form.result || 'FAIL'} onChange={event => setResult(event.target.value as CleanInstallResult)} className={fieldClass}>
                <option value="FAIL">FAIL</option>
                <option value="PASS">PASS</option>
              </select>
            </label>
            <label className="block">
              <span className="text-[13px] font-medium text-[color:var(--jx-label)]">Blocking Issue</span>
              <input value={form.blockingIssue || ''} onChange={event => updateField('blockingIssue', event.target.value)} className={fieldClass} />
            </label>
          </div>

          <label className="block">
            <span className="text-[13px] font-medium text-[color:var(--jx-label)]">Confusing Step</span>
            <input value={form.confusingStep || ''} onChange={event => updateField('confusingStep', event.target.value)} className={fieldClass} />
          </label>
          <label className="block">
            <span className="text-[13px] font-medium text-[color:var(--jx-label)]">Screenshot Or Diagnostic Path</span>
            <input value={form.screenshotOrDiagnosticPath || ''} onChange={event => updateField('screenshotOrDiagnosticPath', event.target.value)} className={fieldClass} />
          </label>
          <label className="block">
            <span className="text-[13px] font-medium text-[color:var(--jx-label)]">Notes</span>
            <textarea value={form.notes || ''} onChange={event => updateField('notes', event.target.value)} className="jx-input mt-1.5 !min-h-24 resize-y !text-[14px]" />
          </label>
        </div>

        <div className="space-y-4">
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={markAll}
              className="jx-button jx-button-secondary max-sm:!min-h-11"
            >
              Mark All
            </button>
            <button
              type="button"
              onClick={clearChecks}
              className="jx-button jx-button-secondary max-sm:!min-h-11"
            >
              Clear
            </button>
          </div>

          <div className="max-h-[620px] overflow-auto rounded-[14px] bg-[var(--jx-fill)]">
            {CLEAN_INSTALL_CHECKLIST_SECTIONS.map(section => (
              <div key={section.title} className="border-b-[0.5px] border-[color:var(--jx-separator)] last:border-b-0">
                <div className="sticky top-0 z-[1] bg-[var(--jx-surface-solid)] px-4 py-2.5 text-[12px] font-semibold text-[color:var(--jx-label-secondary)]">{section.title}</div>
                <div className="divide-y-[0.5px] divide-[color:var(--jx-separator)]">
                  {section.items.map(item => (
                    <label key={item} className="flex min-h-11 cursor-pointer gap-3 px-4 py-2.5 text-[13px] leading-5 text-[color:var(--jx-label)] transition-colors hover:bg-[var(--jx-fill)]">
                      <input
                        type="checkbox"
                        checked={checkedItems.has(item)}
                        onChange={() => toggleItem(item)}
                        className="mt-0.5 h-4 w-4 shrink-0 rounded accent-[var(--jx-accent)]"
                      />
                      <span>{item}</span>
                    </label>
                  ))}
                </div>
              </div>
            ))}
          </div>

          {!readiness.validatorReady && (
            <div className="rounded-[10px] bg-[color-mix(in_srgb,var(--jx-orange)_14%,transparent)] px-3 py-2 text-[12px] leading-5 text-[color:var(--jx-label)]">
              {[...readiness.missingFields, ...readiness.uncheckedItems.slice(0, 4)].join(' / ')}
              {readiness.uncheckedItems.length > 4 ? ` / ${readiness.uncheckedItems.length - 4} more` : ''}
            </div>
          )}
        </div>
      </div>

      <div className="grid items-center gap-3 border-t-[0.5px] border-[color:var(--jx-separator)] px-5 py-4 md:grid-cols-[1fr_auto]">
        <div className="jx-caption">
          {readiness.validatorReady
            ? 'This file should pass the release clean-install checklist validator.'
            : 'The file can be downloaded as a draft, but the release validator will not accept it until every required item is complete and the result is PASS.'}
        </div>
        <button
          type="button"
          onClick={downloadEvidence}
          className={`jx-button max-sm:!min-h-11 ${readiness.validatorReady ? '' : 'jx-button-secondary'}`}
        >
          Download Evidence
        </button>
      </div>
    </section>
  );
};
