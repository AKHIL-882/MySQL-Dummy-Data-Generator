export class AppError extends Error {
  constructor(public status: number, message: string, public code = 'APP_ERROR', public details?: unknown) {
    super(message);
  }
}

const TRANSIENT_CODES = new Set([
  'ER_LOCK_DEADLOCK', 'ER_LOCK_WAIT_TIMEOUT', 'PROTOCOL_CONNECTION_LOST', 'ECONNRESET', 'ETIMEDOUT', 'EPIPE',
  'ER_CON_COUNT_ERROR', 'ER_SERVER_SHUTDOWN', 'ER_QUERY_INTERRUPTED', 'PROTOCOL_SEQUENCE_TIMEOUT', 'ER_NET_READ_ERROR',
  'ER_NET_WRITE_INTERRUPTED', 'ER_NET_ERROR_ON_WRITE', 'ER_NET_READ_INTERRUPTED', 'ER_CLIENT_INTERACTION_TIMEOUT',
]);

/** Errors worth retrying (network blips, deadlocks) as opposed to data/schema errors. */
export function isTransient(err: unknown): boolean {
  const code = (err as { code?: string })?.code;
  return !!code && TRANSIENT_CODES.has(code);
}

export function friendlyMysqlError(err: unknown): string {
  const e = err as { code?: string; sqlMessage?: string; message?: string; errno?: number };
  switch (e.code) {
    case 'ECONNREFUSED': return 'Connection refused – is the MySQL server running and reachable from the backend?';
    case 'ENOTFOUND': return 'Host not found – check the hostname.';
    case 'ETIMEDOUT': return 'Connection timed out.';
    case 'ER_ACCESS_DENIED_ERROR': return 'Access denied – check username and password. If MySQL runs on your PC and this app in Docker, the account must allow connections from other hosts (e.g. user@\'%\'), not only root@localhost.';
    case 'ER_DBACCESS_DENIED_ERROR': return 'The user has no permission on that database.';
    case 'ER_BAD_DB_ERROR': return 'Database does not exist.';
    default: return e.sqlMessage || e.message || 'Unknown database error';
  }
}
