import { AsyncLocalStorage } from 'node:async_hooks';
import { assertHostWork, hostWorkSignal, trackHostProcess } from './hostApprovalWork.mjs';

export const actionExecutionContext = new AsyncLocalStorage();

export function assertActionExecution() {
  assertHostWork();
  actionExecutionContext.getStore()?.assertActive();
}

export const actionExecutionSignal = () => {
  const signals = [actionExecutionContext.getStore()?.controller.signal, hostWorkSignal()].filter(Boolean);
  return signals.length ? AbortSignal.any(signals) : undefined;
};

export function guardExecution(perform) {
  return (...args) => {
    assertActionExecution();
    return trackHostProcess(perform(...args), args[2]);
  };
}

export function executionFetch(url, options = {}) {
  assertActionExecution();
  const signal = actionExecutionSignal();
  return globalThis.fetch(url, signal ? {
    ...options,
    signal: options.signal ? AbortSignal.any([signal, options.signal]) : signal,
  } : options);
}
