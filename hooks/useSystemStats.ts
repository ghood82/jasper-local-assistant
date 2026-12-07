import { useState, useEffect } from 'react';

export function useSystemStats() {
  const [stats, setStats] = useState({ cpu: 12, mem: 8 });

  useEffect(() => {
    const interval = setInterval(() => {
      setStats({
        cpu: Math.floor(Math.random() * 30) + 5,
        mem: Math.floor(Math.random() * 4) + 12
      });
    }, 2000);
    return () => clearInterval(interval);
  }, []);

  return stats;
}