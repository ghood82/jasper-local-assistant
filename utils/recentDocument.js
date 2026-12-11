// Session-only, so a request about “that document” always refers to this window.
export let lastDocument = '';

export function rememberDocument(path) {
  if (typeof path === 'string' && path) lastDocument = path;
}
