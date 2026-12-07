const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('jasperDesktop', {
  quit: () => ipcRenderer.invoke('jasper-quit'),
  dashboardAuthority: () => ipcRenderer.invoke('jasper-dashboard-authority'),
  clientKey: () => ipcRenderer.invoke('jasper-client-key'),
  writeClipboard: (text) => ipcRenderer.invoke('jasper-write-clipboard', text),
  barehandsConfig: () => ipcRenderer.invoke('jasper-barehands-config'),
  openObsRender: () => ipcRenderer.invoke('jasper-open-obs-render'),
  onToggleDashboard: (callback) => {
    const handler = () => {
      try { callback(); } catch { /* renderer toggle must never throw into IPC */ }
    };
    ipcRenderer.on('jasper-toggle-dashboard', handler);
    return () => ipcRenderer.removeListener('jasper-toggle-dashboard', handler);
  },
});
