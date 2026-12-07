import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { AppErrorBoundary } from './components/AppErrorBoundary';
import { NotificationHost } from './components/Notifications';
import { restoreUiSettings } from './utils/uiSettingsSync';
import './index.css';

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error("Could not find root element to mount to");
}

const root = ReactDOM.createRoot(rootElement);

// Saved settings come back first, so the app's first render starts from them
// instead of from its defaults. For this to hold, nothing may read browser
// storage while its file loads (npm run test:ui-settings checks that).
void restoreUiSettings().then(() => {
  root.render(
    <React.StrictMode>
      <AppErrorBoundary>
        <App />
      </AppErrorBoundary>
      <NotificationHost />
    </React.StrictMode>
  );
});
