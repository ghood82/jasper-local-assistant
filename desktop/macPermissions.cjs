const path = require('node:path');

const panes = Object.freeze({
  accessibility: 'Privacy_Accessibility',
  automation: 'Privacy_Automation',
  calendars: 'Privacy_Calendars',
  screen: 'Privacy_ScreenCapture',
  camera: 'Privacy_Camera',
  microphone: 'Privacy_Microphone',
  files: 'Privacy_FilesAndFolders',
  disk: 'Privacy_AllFiles',
});

// The only privacy services Jasper may reset, and only for its own bundle.
const mediaServices = Object.freeze({ microphone: 'Microphone', camera: 'Camera', screen: 'ScreenCapture' });
const mediaLabels = Object.freeze({ microphone: 'Microphone', camera: 'Camera', screen: 'Screen & System Audio Recording' });
const BUNDLE_ID = /^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/;
const TCCUTIL = '/usr/bin/tccutil';
const PLUTIL = '/usr/bin/plutil';

function paneUrl(pane) {
  return 'x-apple.systempreferences:com.apple.preference.security?' + panes[pane];
}

function macPermissionStatus(preferences) {
  return {
    accessibility: preferences.isTrustedAccessibilityClient(false) ? 'granted' : 'needs-access',
    screen: preferences.getMediaAccessStatus('screen'),
    camera: preferences.getMediaAccessStatus('camera'),
    microphone: preferences.getMediaAccessStatus('microphone'),
    automation: 'review', calendars: 'review', files: 'review', disk: 'review',
  };
}

async function openMacPermission(pane, preferences, shell) {
  if (!Object.hasOwn(panes, pane)) throw new Error('Unknown privacy setting.');
  if (['camera', 'microphone'].includes(pane) && preferences.getMediaAccessStatus(pane) === 'not-determined') {
    await preferences.askForMediaAccess(pane);
    return;
  }
  await shell.openExternal(paneUrl(pane));
}

// Reads CFBundleIdentifier from the running app's own Info.plist. A dev build
// runs inside Electron.app, whose identity is shared with every unpackaged
// Electron app, so it has no identity Jasper may reset.
async function readOwnBundleId({ run, execPath, packaged }) {
  if (!packaged || typeof execPath !== 'string') return '';
  const contents = path.dirname(path.dirname(execPath));
  if (path.basename(path.dirname(execPath)) !== 'MacOS' || path.basename(contents) !== 'Contents' || !path.dirname(contents).endsWith('.app')) return '';
  const { stdout } = await run(PLUTIL, ['-extract', 'CFBundleIdentifier', 'raw', '-o', '-', path.join(contents, 'Info.plist')]);
  const id = String(stdout || '').trim();
  return BUNDLE_ID.test(id) ? id : '';
}

async function resetOwnPermission(kind, { run, bundleId }) {
  const service = mediaServices[kind];
  const id = await bundleId();
  if (!service || typeof id !== 'string' || !BUNDLE_ID.test(id)) throw new Error('Jasper could not read its own app identity.');
  await run(TCCUTIL, ['reset', service, id]);
}

async function screenImage(desktopCapturer) {
  const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 320, height: 320 }, fetchWindowIcons: false });
  return sources.some(source => {
    if (!source?.thumbnail || source.thumbnail.isEmpty()) return false;
    const { width, height } = source.thumbnail.getSize();
    return width > 1 && height > 1;
  });
}

// Triggers the native macOS request. Screen Recording has no request API in
// Electron; a capture attempt is what makes macOS ask.
async function nativeRequest(kind, { systemPreferences, desktopCapturer }) {
  if (kind === 'screen') await screenImage(desktopCapturer);
  else await systemPreferences.askForMediaAccess(kind);
}

// One click on "Allow" for Microphone, Camera or Screen Recording. It reports
// ok only once macOS reads granted, and for the screen once a test capture
// returns an image.
async function requestMacPermission(kind, deps) {
  if (!Object.hasOwn(mediaServices, kind)) throw new Error('Unknown permission.');
  const { systemPreferences, shell, log = () => {} } = deps;
  const label = mediaLabels[kind];
  const read = () => systemPreferences.getMediaAccessStatus(kind);
  const result = (status, next, message, extra = {}) => ({ kind, status, ok: next === 'done', next, message, reset: false, ...extra });
  let status = read();
  if (status === 'restricted') {
    await shell.openExternal(paneUrl(kind));
    return result(status, 'settings', `${label} is locked on this Mac by a profile or Screen Time, so whoever manages this Mac has to allow it.`, { openedSettings: true });
  }
  let reset = false;
  if (status === 'denied') {
    try {
      await resetOwnPermission(kind, deps);
      reset = true;
      log(`Reset the earlier ${mediaServices[kind]} decision for Jasper so macOS can ask again.`);
    } catch (error) {
      log(`Could not reset ${mediaServices[kind]} for Jasper: ${error?.message || error}`);
      await shell.openExternal(paneUrl(kind));
      return result(status, 'settings', `Jasper could not reset ${label} by itself, so System Settings is open: turn on Jasper Alpha there, then come back.`, { openedSettings: true });
    }
    status = read();
  }
  if (status !== 'granted') {
    try { await nativeRequest(kind, deps); } catch (error) { log(`The macOS ${mediaServices[kind]} request failed: ${error?.message || error}`); }
    status = read();
  }
  if (status === 'granted') {
    if (kind !== 'screen') return result(status, 'done', `${label} is allowed.`, { reset });
    const works = await screenImage(deps.desktopCapturer).catch(() => false);
    return works
      ? result(status, 'done', 'Screen Recording is allowed and a test capture worked.', { reset })
      : result(status, 'relaunch', 'Screen Recording is on. Quit and reopen Jasper to finish.', { reset });
  }
  if (kind === 'screen') {
    return result(status, 'settings', 'In System Settings, turn on Jasper Alpha under Screen & System Audio Recording, then choose Quit & Reopen.', { reset });
  }
  return result(status, 'settings', `${label} is still off. Click Allow and choose Allow when macOS asks, or turn on Jasper Alpha in System Settings.`, { reset });
}

module.exports = { macPermissionStatus, openMacPermission, requestMacPermission, readOwnBundleId, mediaServices, paneUrl };
