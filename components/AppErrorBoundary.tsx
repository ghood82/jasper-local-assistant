import React from 'react';

interface AppErrorBoundaryProps {
  children: React.ReactNode;
}

interface AppErrorBoundaryState {
  error: Error | null;
}

/**
 * Top-level error boundary so a throw inside any feature (voice, camera,
 * gestures, three.js viewports, etc.) shows a recoverable panel instead of a
 * blank white screen. Without this, an unhandled render error in any child
 * unmounts the entire JASPER UI.
 */
// This project ships without @types/react, so `React.Component` resolves as
// `any` and its generics provide no typed `props`/`state`. Declare them so the
// boundary typechecks under the same regime the rest of the app uses; at
// runtime these are supplied by the real React.Component base class.
export class AppErrorBoundary extends React.Component<AppErrorBoundaryProps, AppErrorBoundaryState> {
  declare props: AppErrorBoundaryProps;
  state: AppErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): AppErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    // Surface in the console for diagnostics; the panel is the user-facing path.
    console.error('JASPER UI crashed:', error, info.componentStack);
  }

  private handleReload = () => {
    if (typeof window !== 'undefined') {
      window.location.reload();
    }
  };

  render() {
    if (this.state.error) {
      return (
        <div
          role="alert"
          style={{
            position: 'fixed',
            inset: 0,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: '1rem',
            padding: '2rem',
            textAlign: 'center',
            background: '#05070d',
            color: '#e6f1ff',
            fontFamily: 'system-ui, -apple-system, sans-serif',
            zIndex: 99999,
          }}
        >
          <h1 style={{ fontSize: '1.4rem', margin: 0 }}>JASPER hit an unexpected error</h1>
          <p style={{ maxWidth: '32rem', opacity: 0.75, margin: 0 }}>
            Reload Jasper to restart the interface. Unsaved changes may need to be entered again.
          </p>
          <pre
            style={{
              maxWidth: '36rem',
              maxHeight: '8rem',
              overflow: 'auto',
              padding: '0.75rem 1rem',
              borderRadius: '0.5rem',
              background: 'rgba(255,255,255,0.06)',
              color: '#9db4ff',
              fontSize: '0.75rem',
              textAlign: 'left',
            }}
          >
            {this.state.error.message || String(this.state.error)}
          </pre>
          <button
            type="button"
            onClick={this.handleReload}
            style={{
              padding: '0.6rem 1.4rem',
              borderRadius: '0.5rem',
              border: '1px solid rgba(120,170,255,0.5)',
              background: 'rgba(70,120,220,0.25)',
              color: '#e6f1ff',
              cursor: 'pointer',
              fontSize: '0.95rem',
            }}
          >
            Reload JASPER
          </button>
        </div>
      );
    }

    return this.props.children;
  }
}

export default AppErrorBoundary;
