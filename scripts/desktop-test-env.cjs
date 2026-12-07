const { devNull } = require('node:os');

// Build and isolated Electron/helper processes must see the same Git file set
// despite different HOME directories. Keep repository attributes/ignores, but
// remove user/system configuration, implicit XDG defaults and injected overrides.
function desktopTestGitEnv(input = process.env) {
  const env = { ...input };
  for (const key of Object.keys(env)) {
    if (/^GIT_CONFIG_(?:COUNT|PARAMETERS|KEY_\d+|VALUE_\d+)$/.test(key)) delete env[key];
  }
  return { ...env, JASPER_NATIVE_AUTH_DISABLED: '1', GIT_CONFIG_GLOBAL: devNull, GIT_CONFIG_SYSTEM: devNull,
    GIT_CONFIG_NOSYSTEM: '1', GIT_ATTR_NOSYSTEM: '1',
    GIT_CONFIG_COUNT: '2', GIT_CONFIG_KEY_0: 'core.excludesFile', GIT_CONFIG_VALUE_0: devNull,
    GIT_CONFIG_KEY_1: 'core.attributesFile', GIT_CONFIG_VALUE_1: devNull };
}
module.exports = { desktopTestGitEnv };
