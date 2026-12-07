import { useState, useCallback } from 'react';
import { SystemLog } from '../types';

export function useLogs() {
  const [logs, setLogs] = useState<SystemLog[]>([]);

  const addLog = useCallback((message: string, source: 'SYSTEM' | 'JARVIS' | 'USER') => {
    setLogs(prev => {
      const newLog: SystemLog = {
        id: Math.random().toString(36).substr(2, 9),
        timestamp: new Date().toLocaleTimeString([], { hour12: false, hour: '2-digit', minute:'2-digit', second:'2-digit' }),
        message,
        source
      };
      // Keep only the last 50 logs to prevent memory bloat
      return [...prev.slice(-49), newLog];
    });
  }, []);

  return { logs, addLog };
}