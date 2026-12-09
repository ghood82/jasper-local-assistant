import { useEffect, useRef, useState } from 'react';
import { watchRestoredUiSetting } from '../utils/uiSettingsSync';

// Read once at mount, then again if the helper fills this missing preference.
export function useRestoredUiSetting<T>(key: string, read: () => T) {
  const [value, setValue] = useState(read);
  const reader = useRef(read);
  reader.current = read;
  useEffect(() => watchRestoredUiSetting(key, () => setValue(() => reader.current())), [key]);
  return [value, setValue] as const;
}
