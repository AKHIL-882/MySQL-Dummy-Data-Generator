import type { Server } from 'http';
import { WebSocketServer, WebSocket } from 'ws';
import { logger } from './logger';
import { lite, type JobService } from './services/jobs';

/** Broadcasts job progress to all connected dashboards. */
export function attachWebSocket(server: Server, jobs: JobService) {
  const wss = new WebSocketServer({ server, path: '/ws' });
  const send = (ws: WebSocket, msg: unknown) => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg)); };

  wss.on('connection', (ws) => {
    send(ws, { type: 'snapshot', jobs: jobs.list().slice(0, 100).map(lite) });
    ws.on('error', () => undefined);
  });
  const onUpdate = (job: Parameters<typeof lite>[0]) => {
    const msg = JSON.stringify({ type: 'job', job: lite(job) });
    for (const c of wss.clients) if (c.readyState === WebSocket.OPEN) c.send(msg);
  };
  const onRemoved = (id: string) => {
    const msg = JSON.stringify({ type: 'removed', id });
    for (const c of wss.clients) if (c.readyState === WebSocket.OPEN) c.send(msg);
  };
  jobs.on('update', onUpdate);
  jobs.on('removed', onRemoved);
  const hb = setInterval(() => { for (const c of wss.clients) send(c, { type: 'ping', t: Date.now() }); }, 25000);
  hb.unref();
  logger.info('websocket server ready at /ws');
  return () => { clearInterval(hb); jobs.off('update', onUpdate); jobs.off('removed', onRemoved); wss.close(); };
}
