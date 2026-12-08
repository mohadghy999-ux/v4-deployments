import { useEffect, useRef } from 'react';
import { getMemoryToken } from '../lib/api';

export interface RealtimeEvent {
  type: string;
  payload?: unknown;
}

export function useRealtime(
  kind: 'team' | 'user' | null,
  tokenVersion: number,
  onEvent: (event: RealtimeEvent) => void
) {
  const callbackRef = useRef(onEvent);
  callbackRef.current = onEvent;

  useEffect(() => {
    const token = getMemoryToken();
    if (!kind || !token) return;

    let ws: WebSocket | null = null;
    let reconnectTimer: number | null = null;
    let pollTimer: number | null = null;
    let closedByCleanup = false;
    let openedAtLeastOnce = false;
    let consecutiveFailures = 0;

    const startFallbackPolling = () => {
      if (pollTimer !== null || closedByCleanup) return;
      pollTimer = window.setInterval(() => {
        if (!closedByCleanup) {
          callbackRef.current({ type: 'support:poll' });
        }
      }, 10000);
    };

    const connect = () => {
      if (closedByCleanup) return;
      const apiBase = ((import.meta as unknown as { env?: Record<string, string | undefined> }).env?.VITE_API_BASE_URL || '').trim();
      let url = '';
      if (apiBase && /^https?:\/\//i.test(apiBase)) {
        const parsed = new URL(apiBase);
        const wsProto = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
        url = `${wsProto}//${parsed.host}/ws`;
      } else {
        const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
        url = `${proto}//${window.location.host}/ws`;
      }
      ws = new WebSocket(url);

      ws.onopen = () => {
        openedAtLeastOnce = true;
        consecutiveFailures = 0;
        if (pollTimer !== null) {
          window.clearInterval(pollTimer);
          pollTimer = null;
        }
        ws?.send(JSON.stringify({ type: 'auth', kind, token }));
      };

      ws.onmessage = (evt) => {
        try {
          const parsed = JSON.parse(evt.data) as RealtimeEvent;
          callbackRef.current(parsed);
        } catch {
          // Ignore invalid JSON
        }
      };

      ws.onclose = () => {
        if (closedByCleanup) return;
        consecutiveFailures++;
        if (!openedAtLeastOnce && consecutiveFailures >= 2) {
          // Serverless environment (e.g., Vercel) does not support persistent WebSockets:
          // switch gracefully to lightweight HTTP polling without infinite WS retries.
          startFallbackPolling();
          return;
        }
        reconnectTimer = window.setTimeout(connect, 2500);
      };
    };

    connect();

    return () => {
      closedByCleanup = true;
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      if (pollTimer !== null) window.clearInterval(pollTimer);
      if (ws) ws.close();
    };
  }, [kind, tokenVersion]);
}
