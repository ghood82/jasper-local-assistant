import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import protocol from './hostApprovalProtocol.cjs';
import { hostApprovalUnavailable } from './hostApproval.mjs';
const { MAX_MESSAGE_BYTES, LIFETIME_MS, bindingFor, readMessages, sendMessage } = protocol;

export const approvalFailure = (status, message) => ({ ok: false, status, message });
const cancelled = () => approvalFailure('host_approval_cancelled', 'Native approval was cancelled or disconnected. Nothing was executed. Retry from the Jasper desktop app.');

export function inheritedHostApprovalPipe(env = process.env) {
  const fd = env.JASPER_HOST_APPROVAL_FD;
  delete env.JASPER_HOST_APPROVAL_FD;
  if (fd !== '4') return null;
  try {
    if (!fs.fstatSync(4).isSocket()) return null;
    return new net.Socket({ fd: 4, readable: true, writable: true });
  } catch { return null; }
}

export function createHostApprovalSession({ pipe, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  const session = randomUUID();
  let available = false;
  let closed = !pipe;
  let pending = null;
  const finish = result => {
    const current = pending;
    if (!current) return;
    pending = null;
    clearTimer(current.timer);
    current.cleanup?.();
    current.resolve(result);
  };
  const close = () => {
    closed = true;
    available = false;
    finish(cancelled());
    pipe?.destroy();
  };
  if (pipe) {
    readMessages(pipe, message => {
      if (message.type === 'ready' && message.session === session && !available && !closed) { available = true; return; }
      const current = pending;
      if (!current || message.type !== 'result') return;
      if (message.session !== session || message.id !== current.request.id || message.binding !== current.request.binding) return close();
      if (now() >= current.request.expiresAt) return finish(approvalFailure('host_approval_expired', 'Native approval expired. Review the action again; nothing was executed.'));
      finish(message.decision === 'approved' ? { ok: true } : message.decision === 'unavailable' ? hostApprovalUnavailable() : cancelled());
    }, close);
    sendMessage(pipe, { type: 'hello', session });
  }
  return {
    available: () => available && !closed,
    close,
    cancel() {
      if (pending) sendMessage(pipe, { type: 'cancel', session, id: pending.request.id });
      finish(cancelled());
    },
    async approve(action, args, execute, signal) {
      if (signal?.aborted) return cancelled();
      if (!available || closed) return hostApprovalUnavailable();
      if (pending) return approvalFailure('host_approval_pending', 'Another native review is pending. Wait for it or cancel it before trying again.');
      const request = JSON.parse(JSON.stringify({ type: 'review', session, id: randomUUID(), action, args, expiresAt: now() + LIFETIME_MS }));
      request.binding = bindingFor(request);
      if (Buffer.byteLength(JSON.stringify(request)) > MAX_MESSAGE_BYTES - 1) return approvalFailure('host_approval_too_large', 'This action is too large for exact native review. Reduce its arguments and try again.');
      const result = await new Promise(resolve => {
        const abort = () => {
          if (pending?.request !== request) return;
          sendMessage(pipe, { type: 'cancel', session, id: request.id });
          finish(cancelled());
        };
        pending = { request, resolve, timer: setTimer(() => {
          sendMessage(pipe, { type: 'cancel', session, id: request.id });
          finish(approvalFailure('host_approval_expired', 'Native approval expired. Nothing was executed.'));
        }, LIFETIME_MS), cleanup: () => signal?.removeEventListener('abort', abort) };
        signal?.addEventListener('abort', abort, { once: true });
        sendMessage(pipe, request);
      });
      // The pending entry is synchronously removed before any awaiting dispatch resumes.
      if (!result.ok) return result;
      if (closed || signal?.aborted) return cancelled();
      if (now() >= request.expiresAt) return approvalFailure('host_approval_expired', 'Native approval expired before dispatch. Nothing was executed.');
      return execute(request.action, request.args, request.expiresAt);
    },
  };
}
