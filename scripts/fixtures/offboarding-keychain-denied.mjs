// Test-only preload: never contact the real Keychain or execute any command.
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { EventEmitter } from 'node:events';
if (process.env.NODE_ENV !== 'test' || !process.env.JASPER_SKIP_LOCAL_ENV) throw new Error('Isolated test environment required.');
childProcess.execFile = (file, args, options, callback) => {
  const error = new Error('Synthetic command denial');
  error.code = file === '/usr/bin/security' && args[0] === 'delete-generic-password' ? 51 : 'TEST_COMMAND_BLOCKED';
  queueMicrotask(() => callback(error, '', ''));
  return new EventEmitter();
};
syncBuiltinESMExports();
