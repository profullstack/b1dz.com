'use client';

/**
 * The inbox bell for signed-in navs: <pf-inbox> from @profullstack/messages,
 * reading /api/messages. `toast` pops the newest unread message once per
 * browser session, which is how a user hears about something new right after
 * signing in.
 */
import { createElement, useEffect } from 'react';

export function InboxBell() {
  useEffect(() => {
    // The element touches HTMLElement at import time, so it loads in the browser only.
    void import('@profullstack/messages/element');
  }, []);
  return createElement('pf-inbox', { endpoint: '/api/messages', toast: '', label: 'Messages', style: { fontSize: '14px' } });
}
