import type { Engine } from '../types';

/** Identifier quoting per engine. */
export function quoteId(id: string, engine: Engine = 'mysql'): string {
  return engine === 'mssql' ? '[' + id.replace(/\]/g, ']]') + ']' : '`' + id.replace(/`/g, '``') + '`';
}

/** String literal per engine (MySQL escapes backslashes; SQL Server uses N'' Unicode literals). */
export function quoteString(s: string, engine: Engine = 'mysql'): string {
  return engine === 'mssql' ? "N'" + s.replace(/'/g, "''") + "'" : "'" + s.replace(/\\/g, '\\\\').replace(/'/g, "''") + "'";
}

export const SYSTEM_DBS: Record<Engine, Set<string>> = {
  mysql: new Set(['mysql', 'sys', 'information_schema', 'performance_schema']),
  mssql: new Set(['master', 'tempdb', 'model', 'msdb']),
};

export const DEFAULT_COLLATION: Record<Engine, string> = { mysql: 'utf8mb4_unicode_ci', mssql: 'SQL_Latin1_General_CP1_CI_AS' };
export const DEFAULT_CHARSET: Record<Engine, string> = { mysql: 'utf8mb4', mssql: '' };

export const ENGINE_LABEL: Record<Engine, string> = { mysql: 'MySQL', mssql: 'SQL Server' };
