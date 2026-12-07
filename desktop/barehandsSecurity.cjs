function evaluationEnabled(env, packaged) {
  return !packaged && env.JASPER_ENABLE_BAREHANDS_EVALUATION === '1';
}
function sameOrigin(url, expected) {
  try { return new URL(url).origin === new URL(expected).origin; } catch { return false; }
}
function trustedFrame(event, window, uiUrl) {
  return Boolean(window && !window.isDestroyed() && event.sender === window.webContents
    && event.senderFrame === window.webContents.mainFrame && sameOrigin(event.senderFrame?.url, uiUrl));
}
function mediaAllowed(contents, window, uiUrl, permission, origin, details = {}) {
  if (!window || window.isDestroyed() || contents !== window.webContents) return false;
  const requester = origin || details.securityOrigin || details.requestingUrl;
  if (!requester || !sameOrigin(requester, uiUrl)) return false;
  if (permission === 'camera' || permission === 'microphone') return true;
  if (permission !== 'media') return false;
  const types = Array.isArray(details.mediaTypes) ? details.mediaTypes : [details.mediaType];
  return types.length > 0 && types.every(type => type === 'video' || type === 'audio');
}
function redactEvaluationToken(value, token) {
  const text = String(value).replace(/([?&#]token=)[^\s&#"'<>]+/gi, '$1[REDACTED]');
  return token ? text.split(token).join('[REDACTED]') : text;
}
module.exports = { evaluationEnabled, sameOrigin, trustedFrame, mediaAllowed, redactEvaluationToken };
