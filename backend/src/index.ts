import http from 'http';
import { createApp } from './app';
import { config } from './config';
import { logger } from './logger';
import { ConnectionService } from './services/connections';
import { JobService } from './services/jobs';
import { attachWebSocket } from './ws';
import { JobQueue } from './worker/queue';

async function main() {
  if (config.env === 'production' && config.appSecret === 'dev-insecure-secret-change-me') {
    logger.warn('APP_SECRET is not set – stored MySQL passwords are encrypted with an insecure default key!');
  }
  const connections = new ConnectionService();
  connections.bootstrap();
  const jobs = new JobService(connections);
  const queue = new JobQueue(jobs, connections);
  if (config.runWorker) {
    queue.startWorker();
    void queue.recover();
  }

  const app = createApp({ connections, jobs, queue });
  const server = http.createServer(app);
  const closeWs = attachWebSocket(server, jobs);
  server.listen(config.port, () => logger.info({ port: config.port }, 'DatabaseForge API listening'));

  const shutdown = async (sig: string) => {
    logger.info({ sig }, 'shutting down');
    closeWs();
    server.close();
    await queue.close();
    await jobs.flush();
    await connections.closeAll();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((err) => {
  logger.fatal({ err: err.message }, 'fatal startup error');
  process.exit(1);
});
