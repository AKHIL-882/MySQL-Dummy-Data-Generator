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
const MSSQL_TRANSIENT = new Set(['ETIMEOUT', 'ESOCKET', 'ECONNCLOSED', 'ECONNRESET', 'ENOTOPEN']);
const MSSQL_TRANSIENT_NUMBERS = new Set([1205, 1222, -2, 10053, 10054, 10060, 40197, 40501, 40613]);

export function isTransient(err: unknown): boolean {
  const e = err as { code?: string; number?: number; originalError?: { number?: number } };
  if (e?.code && (TRANSIENT_CODES.has(e.code) || MSSQL_TRANSIENT.has(e.code))) return true;
  const n = e?.number ?? e?.originalError?.number;
  return typeof n === 'number' && MSSQL_TRANSIENT_NUMBERS.has(n);
}

export function friendlyDbError(err: unknown, engine: 'mysql' | 'mssql' = 'mysql'): string {
  if (engine === 'mssql') return friendlyMssqlError(err);
  return friendlyMysqlError(err);
}

function friendlyMssqlError(err: unknown): string {
  const e = err as { code?: string; message?: string; number?: number; originalError?: { message?: string; code?: string } };
  const msg = e.originalError?.message || e.message || 'Unknown database error';
  const code = e.code ?? e.originalError?.code;
  if (code === 'ELOGIN' || e.number === 18456) return 'Login failed – check the username and password, and that SQL Server allows SQL authentication (mixed mode). ' + msg;
  if (code === 'ESOCKET' || code === 'ECONNREFUSED') return 'Cannot reach SQL Server – is it running, is TCP/IP enabled on that port, and reachable from the backend? (' + msg + ')';
  if (code === 'ENOTFOUND') return 'Host not found – check the hostname.';
  if (code === 'ETIMEOUT' || code === 'ETIMEDOUT') return 'Connection timed out.';
  if (e.number === 4060) return 'The login has no permission on that database, or it does not exist.';
  if (e.number === 262 || e.number === 229) return 'The login lacks permission for this operation: ' + msg;
  return msg;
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
