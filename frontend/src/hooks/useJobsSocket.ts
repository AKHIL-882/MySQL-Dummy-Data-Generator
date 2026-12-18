import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import type { Job } from '@/lib/types';

/** Single WebSocket that pushes job updates straight into the react-query cache. */
export function useJobsSocket() {
  const qc = useQueryClient();
  const [connected, setConnected] = useState(false);

  useEffect(() => {
    let ws: WebSocket | null = null;
    let closed = false;
    let retry: ReturnType<typeof setTimeout>;

    const upsert = (job: Job) => {
      qc.setQueryData<Job[]>(['jobs'], (old) => {
        const list = old ?? [];
        const i = list.findIndex((j) => j.id === job.id);
        if (i === -1) return [job, ...list];
        const next = list.slice();
        next[i] = { ...list[i], ...job };
        return next;
      });
      qc.setQueryData<Job>(['job', job.id], (old) => (old ? { ...old, ...job } : old));
    };

    const connect = () => {
      const proto = location.protocol === 'https:' ? 'wss' : 'ws';
      ws = new WebSocket(`${proto}://${location.host}/ws`);
      ws.onopen = () => setConnected(true);
      ws.onclose = () => { setConnected(false); if (!closed) retry = setTimeout(connect, 2000); };
      ws.onerror = () => ws?.close();
      ws.onmessage = (e) => {
        const m = JSON.parse(e.data);
        if (m.type === 'snapshot') qc.setQueryData<Job[]>(['jobs'], m.jobs);
        else if (m.type === 'job') upsert(m.job);
        else if (m.type === 'removed') qc.setQueryData<Job[]>(['jobs'], (old) => (old ?? []).filter((j) => j.id !== m.id));
      };
    };
    connect();
    return () => { closed = true; clearTimeout(retry); ws?.close(); };
  }, [qc]);

  return connected;
}
