import pino from 'pino';
import { config } from './config';

export const logger = pino({
  level: config.logLevel,
  redact: ['password', '*.password', 'req.headers.authorization'],
  base: { app: 'databaseforge' },
});
