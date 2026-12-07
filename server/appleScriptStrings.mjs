export function escapeAppleScriptString(value) {
  // The result is placed inside a double-quoted AppleScript expression.
  return String(value ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\r\n/g, '\n')
    .replace(/[\r\n]/g, '" & return & "');
}

export function escapeAppleScriptIdentifier(value) {
  if (/[\r\n]/.test(String(value ?? ''))) throw new Error('Recipient and target identifiers must be a single line.');
  return escapeAppleScriptString(value);
}
