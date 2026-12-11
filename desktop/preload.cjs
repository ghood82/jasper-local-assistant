const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('jasperDesktop', {
  ...(process.argv.includes('--jasper-native-mac-voice') ? {
    enableMacVoice: () => navigator.userActivation.isActive
      ? ipcRenderer.invoke('jasper-mac-voice-enable') : Promise.resolve(false),
    startMacVoice: id => ipcRenderer.invoke('jasper-mac-voice-start', id),
    stopMacVoice: id => ipcRenderer.invoke('jasper-mac-voice-stop', id),
    onMacVoice: callback => {
      const handler = (_event, data) => callback(data);
      ipcRenderer.on('jasper-mac-voice-event', handler);
      return () => ipcRenderer.removeListener('jasper-mac-voice-event', handler);
    },
  } : {}),
  macPermissions: () => ipcRenderer.invoke('jasper-mac-permissions'),
  setLocalMacApprovals: enabled => navigator.userActivation.isActive
    ? ipcRenderer.invoke('jasper-local-mac-approvals', enabled)
    : Promise.reject(new Error('Click the local approvals button.')),
  openMacPermission: pane => navigator.userActivation.isActive ? ipcRenderer.invoke('jasper-open-mac-permission', pane) : Promise.reject(new Error('Click a permission to open it.')),
  requestMacPermission: kind => navigator.userActivation.isActive ? ipcRenderer.invoke('jasper-request-mac-permission', kind) : Promise.reject(new Error('Click Allow to ask macOS.')),
  relaunch: () => navigator.userActivation.isActive ? ipcRenderer.invoke('jasper-relaunch') : Promise.reject(new Error('Click Quit & Reopen Jasper.')),
  chooseDocument: () => navigator.userActivation.isActive ? ipcRenderer.invoke('jasper-choose-document') : Promise.reject(new Error('Click Open document to choose a file.')),
  recoverHelper: () => navigator.userActivation.isActive ? ipcRenderer.invoke('jasper-recover-helper') : Promise.reject(new Error('Click Check and recover helper.')),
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
