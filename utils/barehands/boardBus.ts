export type BoardCommand = {
  a: string;
  title?: string;
  body?: string;
  src?: string;
  file?: string;
  open?: number;
  hand?: number;
  [key: string]: unknown;
};

type CmdListener = (cmd: BoardCommand) => void;

const listeners = new Set<CmdListener>();
const pending: BoardCommand[] = [];

export function enqueueBoardCommand(cmd: BoardCommand) {
  if (listeners.size === 0) {
    pending.push(cmd);
    if (pending.length > 256) pending.shift();
    return;
  }
  listeners.forEach(listener => listener(cmd));
}

export function subscribeBoardCommands(listener: CmdListener) {
  listeners.add(listener);
  if (pending.length) {
    const queued = pending.splice(0);
    queued.forEach(listener);
  }
  return () => {
    listeners.delete(listener);
  };
}
