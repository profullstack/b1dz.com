'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { DaemonSessionStatus } from './daemon-control';

const unavailable: DaemonSessionStatus = { unlocked: false, expiresAt: null, reachable: false };

export function useDaemonSession(enabled = true) {
  const [session, setSession] = useState<DaemonSessionStatus | null>(null);
  const inFlight = useRef<AbortController | null>(null);

  const refreshSession = useCallback(async () => {
    inFlight.current?.abort();
    const controller = new AbortController();
    inFlight.current = controller;

    try {
      const response = await fetch('/api/daemon/session', { cache: 'no-store', signal: controller.signal });
      const current = response.ok ? await response.json() as DaemonSessionStatus : unavailable;
      if (!controller.signal.aborted) setSession(current);
    } catch {
      if (!controller.signal.aborted) setSession(unavailable);
    }
  }, []);

  useEffect(() => {
    if (!enabled) return;
    void refreshSession();
    const timer = window.setInterval(refreshSession, 30_000);
    window.addEventListener('focus', refreshSession);

    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', refreshSession);
      inFlight.current?.abort();
    };
  }, [enabled, refreshSession]);

  return { session, refreshSession };
}
