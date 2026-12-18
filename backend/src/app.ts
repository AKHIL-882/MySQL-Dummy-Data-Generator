import cors from 'cors';
import express, { NextFunction, Request, Response } from 'express';
import helmet from 'helmet';
import { ZodError } from 'zod';
import { config } from './config';
import { AppError, friendlyDbError } from './errors';
import { logger } from './logger';
import { createApiRouter, type Deps } from './routes/api';

export function createApp(deps: Deps) {
  const app = express();
  app.disable('x-powered-by');
  app.use(helmet());
  app.use(cors({ origin: config.corsOrigin === '*' ? true : config.corsOrigin.split(',') }));
  app.use(express.json({ limit: '10mb' }));

  app.use((req, res, next) => {
    const start = Date.now();
    res.on('finish', () => {
      if (req.path !== '/api/health') logger.info({ method: req.method, url: req.originalUrl.split('?')[0], status: res.statusCode, ms: Date.now() - start }, 'http');
    });
    next();
  });

  app.get('/api/health', async (_req, res) => {
    const redis = await deps.queue.ping();
    res.status(redis ? 200 : 503).json({ ok: redis, redis, uptime: Math.round(process.uptime()), version: '1.0.0' });
  });
  app.use('/api', createApiRouter(deps));
  app.use('/api', (_req, res) => res.status(404).json({ error: { message: 'Not found', code: 'NOT_FOUND' } }));

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  app.use((err: unknown, req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof ZodError) {
      return res.status(400).json({ error: { message: 'Validation failed', code: 'VALIDATION', details: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })) } });
    }
    if ((err as { type?: string })?.type === 'entity.parse.failed') return res.status(400).json({ error: { message: 'Malformed JSON body', code: 'BAD_JSON' } });
    if ((err as { type?: string })?.type === 'entity.too.large') return res.status(413).json({ error: { message: 'Request body too large', code: 'TOO_LARGE' } });
    if (err instanceof AppError) return res.status(err.status).json({ error: { message: err.message, code: err.code, details: err.details } });
    const e = err as { code?: string; errno?: number; sqlState?: string; number?: number };
    if (e && (typeof e.code === 'string' && ['ELOGIN', 'ESOCKET', 'ETIMEOUT', 'EREQUEST', 'ECONNCLOSED'].includes(e.code))) {
      return res.status(502).json({ error: { message: friendlyDbError(err, 'mssql'), code: e.code } });
    }
    if (e && (e.sqlState || (typeof e.code === 'string' && (e.code.startsWith('ER_') || ['ECONNREFUSED', 'ENOTFOUND', 'ETIMEDOUT', 'PROTOCOL_CONNECTION_LOST'].includes(e.code))))) {
      return res.status(502).json({ error: { message: friendlyDbError(err, 'mysql'), code: e.code ?? 'MYSQL_ERROR' } });
    }
    logger.error({ err: (err as Error)?.message, stack: (err as Error)?.stack, url: req.originalUrl }, 'unhandled error');
    res.status(500).json({ error: { message: 'Internal server error', code: 'INTERNAL' } });
  });
  return app;
}
