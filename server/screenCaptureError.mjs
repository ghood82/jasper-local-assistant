// What to say when macOS won't let Jasper capture the screen. App users get the
// setting to change; developers also keep the command's own output.

const PERMISSION_FAILURE = /not authorized|permission|denied|screen recording|cannot capture|could not create image/i;

export const SCREEN_PERMISSION_HELP = 'Jasper needs Screen Recording permission. Open System Settings → Privacy & Security → Screen & System Audio Recording, turn on Jasper Alpha, then quit and reopen Jasper. If it is already on, remove it with the minus button and add it again.';

export function screenCaptureErrorMessage(errors, env = process.env) {
  const raw = errors.flatMap(error => [error?.stderr, error?.stdout, error?.message])
    .filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
  const permission = PERMISSION_FAILURE.test(raw);
  if (env.JASPER_PACKAGED_APP === '1') {
    return permission ? `Screen capture failed. ${SCREEN_PERMISSION_HELP}` : 'Screen capture failed. Quit and reopen Jasper, then try again.';
  }
  const hint = permission ? ' Grant Screen Recording permission to the app running the JASPER Local Agent, then restart npm run agent.' : '';
  return `Screen capture failed.${hint}${raw ? ` ${raw}` : ''}`;
}
