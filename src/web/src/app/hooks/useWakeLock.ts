import { useEffect, useRef } from 'react';
import { WakeLockManager } from '../../features/device/wake-lock';

export function useWakeLock(active: boolean): void {
  const managerRef = useRef<WakeLockManager | null>(null);

  const getManager = (): WakeLockManager => {
    managerRef.current ??= new WakeLockManager();
    return managerRef.current;
  };

  useEffect(() => {
    return () => {
      managerRef.current?.dispose();
      managerRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.body.classList.toggle('transferring', active);
    }
    const manager = getManager();
    if (active) {
      void manager.acquire();
    } else {
      manager.release();
    }
  }, [active]);
}
