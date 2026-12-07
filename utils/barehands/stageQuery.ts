export const BOARD_STAGE_VERSION = '20260818h';

export type BoardStageRes = '' | '1280x720' | '3840x2160';

export type BoardStageMode = {
  portrait: boolean;
  res: BoardStageRes;
};

const DEFAULT_MODE: BoardStageMode = { portrait: false, res: '' };

let current: BoardStageMode = { ...DEFAULT_MODE };
const listeners = new Set<(mode: BoardStageMode) => void>();

const emit = () => {
  listeners.forEach(listener => listener(current));
};

export function getBoardStageMode(): BoardStageMode {
  return current;
}

export function subscribeBoardStageMode(listener: (mode: BoardStageMode) => void) {
  listeners.add(listener);
  listener(current);
  return () => {
    listeners.delete(listener);
  };
}

export function setBoardStageMode(next: Partial<BoardStageMode>) {
  current = {
    portrait: next.portrait ?? current.portrait,
    res: next.res ?? current.res,
  };
  emit();
}

export function toggleBoardPortrait() {
  current = { ...current, portrait: !current.portrait };
  emit();
}

export function toggleBoardRes(res: BoardStageRes) {
  current = { ...current, res: current.res === res ? '' : res };
  emit();
}

export function buildBoardStageSrc(mode: BoardStageMode = current, runtime?: { apiUrl: string; token: string }) {
  const query = new URLSearchParams({
    mode: 'overlay',
    jasper: '1',
    camera: '1',
    v: BOARD_STAGE_VERSION,
  });
  if (mode.portrait) query.set('portrait', '1');
  if (mode.res) query.set('res', mode.res);
  const fragment = runtime ? new URLSearchParams({ api: runtime.apiUrl, token: runtime.token }).toString() : '';
  return `/barehands/stage.html?${query.toString()}#${fragment}`;
}
