import React, { Component } from 'react';
import { useRestoredUiSetting } from '../../hooks/useRestoredUiSetting';
import { JasperDashboardShell, type JasperDashboardShellProps } from '../JasperDashboardShell';
import { JasperPresenceShell } from './JasperPresenceShell';
import { clearUiShellQueryOverride, resolveUiShellVersion, UI_SHELL_STORAGE_KEY, type UiShellVersion } from './presenceModel';

type JasperExperienceRootProps = JasperDashboardShellProps & {
  classicOverlay?: React.ReactNode;
};

type PresenceErrorBoundaryProps = {
  children: React.ReactNode;
  onRecover: () => void;
};

class PresenceErrorBoundary extends Component<PresenceErrorBoundaryProps, { failed: boolean }> {
  declare readonly props: PresenceErrorBoundaryProps;
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: unknown) {
    console.error('Jasper Presence shell failed; returning to classic.', error);
    this.props.onRecover();
  }

  render() {
    return this.state.failed ? null : this.props.children;
  }
}

const readStoredShell = () => {
  try { return window.localStorage.getItem(UI_SHELL_STORAGE_KEY); } catch { return null; }
};

export const JasperExperienceRoot: React.FC<JasperExperienceRootProps> = ({ classicOverlay, ...props }) => {
  const [shellVersion, setShellVersion] = useRestoredUiSetting<UiShellVersion>(UI_SHELL_STORAGE_KEY, () => resolveUiShellVersion({
    search: window.location.search,
    stored: readStoredShell(),
    runtimeDefault: process.env.JASPER_UI_SHELL_DEFAULT || 'classic',
  }));

  const selectShell = React.useCallback((next: UiShellVersion) => {
    clearUiShellQueryOverride();
    try { window.localStorage.setItem(UI_SHELL_STORAGE_KEY, next); } catch {}
    setShellVersion(next);
  }, []);

  React.useEffect(() => {
    const onShellRequest = (event: Event) => {
      const next = (event as CustomEvent<{ version?: UiShellVersion }>).detail?.version;
      if (next === 'classic' || next === 'presence') selectShell(next);
    };
    window.addEventListener('jasper-ui-shell-request', onShellRequest);
    return () => window.removeEventListener('jasper-ui-shell-request', onShellRequest);
  }, [selectShell]);

  if (shellVersion === 'presence') {
    return <PresenceErrorBoundary onRecover={() => selectShell('classic')}><JasperPresenceShell {...props} onUseClassic={() => selectShell('classic')} /></PresenceErrorBoundary>;
  }

  return <><JasperDashboardShell {...props} />{classicOverlay}</>;
};
