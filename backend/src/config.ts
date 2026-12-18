import path from 'path';

const env = process.env;
const dataDir = env.DATA_DIR ?? path.resolve(process.cwd(), 'data');

export const config = {
  env: env.NODE_ENV ?? 'development',
  port: Number(env.PORT ?? 4000),
  dataDir,
  filesDir: env.FILES_DIR ?? path.join(dataDir, 'files'),
  redisUrl: env.REDIS_URL ?? 'redis://localhost:6379',
  appSecret: env.APP_SECRET ?? 'dev-insecure-secret-change-me',
  corsOrigin: env.CORS_ORIGIN ?? '*',
  /** Comma separated allow-list of MySQL hosts users may connect to. Empty = any host. */
  allowedHosts: (env.ALLOWED_DB_HOSTS ?? '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean),
  /** When set (docker), connections to localhost/127.0.0.1 are routed to this host name (the Docker host). */
  localhostAlias: env.LOCALHOST_ALIAS ?? '',
  runWorker: env.RUN_WORKER !== 'false',
  workerConcurrency: Number(env.WORKER_CONCURRENCY ?? 2),
  logLevel: env.LOG_LEVEL ?? 'info',
  /** Optional connections that are created on first boot (used by docker compose for the bundled databases). */
  bootstrapConnections: [
    env.BOOTSTRAP_DB_HOST
      ? {
          engine: 'mysql' as const,
          name: env.BOOTSTRAP_DB_NAME ?? 'Local MySQL',
          host: env.BOOTSTRAP_DB_HOST,
          port: Number(env.BOOTSTRAP_DB_PORT ?? 3306),
          username: env.BOOTSTRAP_DB_USER ?? 'root',
          password: env.BOOTSTRAP_DB_PASSWORD ?? '',
        }
      : null,
    env.BOOTSTRAP_MSSQL_HOST
      ? {
          engine: 'mssql' as const,
          name: env.BOOTSTRAP_MSSQL_NAME ?? 'Local SQL Server',
          host: env.BOOTSTRAP_MSSQL_HOST,
          port: Number(env.BOOTSTRAP_MSSQL_PORT ?? 1433),
          username: env.BOOTSTRAP_MSSQL_USER ?? 'sa',
          password: env.BOOTSTRAP_MSSQL_PASSWORD ?? '',
        }
      : null,
  ].filter((x): x is NonNullable<typeof x> => x !== null),
};
