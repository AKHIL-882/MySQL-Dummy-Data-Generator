import type { Column, Schema, Table } from '../types';
import { effectiveColumn, isBlob, normalizeSchema } from './ddl';
import { resolveGenerator } from './generators';

export interface TableEstimate {
  name: string;
  rows: number;
  rowBytes: number;
  dataBytes: number;
  indexBytes: number;
  jsonBytes: number;
  blobBytes: number;
  fileBytes: number;
  totalBytes: number;
}
export interface Estimate {
  tables: TableEstimate[];
  totalRows: number;
  dataBytes: number;
  indexBytes: number;
  jsonBytes: number;
  blobBytes: number;
  fileBytes: number;
  /** Database (InnoDB) size, excluding files stored on disk. */
  databaseBytes: number;
  totalBytes: number;
  recommendedDiskBytes: number;
}

const PAGE_FILL = 1.12; // InnoDB 16KB pages fill ~89% on random inserts
const ROW_OVERHEAD = 5 + 6 + 7 + 2; // record header, trx id, roll pointer, null bitmap approx.
const SEC_ENTRY_OVERHEAD = 5 + 2;

function colBytes(c: Column): { bytes: number; kind: 'plain' | 'json' | 'blob' | 'file' } {
  const eff = effectiveColumn(c);
  const gen = resolveGenerator(c);
  const avgPayload = ((c.sizeMin ?? 0) + (c.sizeMax ?? 0)) / 2;
  switch (c.type) {
    case 'TINYINT': case 'BOOLEAN': case 'YEAR': return { bytes: 1, kind: 'plain' };
    case 'SMALLINT': return { bytes: 2, kind: 'plain' };
    case 'INT': case 'FLOAT': return { bytes: 4, kind: 'plain' };
    case 'BIGINT': case 'DOUBLE': return { bytes: 8, kind: 'plain' };
    case 'DECIMAL': { const p = c.precision ?? 10; return { bytes: Math.ceil(p / 9) * 4 - (p % 9 === 0 ? 0 : 0), kind: 'plain' }; }
    case 'DATE': return { bytes: 3, kind: 'plain' };
    case 'TIME': return { bytes: 3, kind: 'plain' };
    case 'DATETIME': case 'TIMESTAMP': return { bytes: 5, kind: 'plain' };
    case 'ENUM': return { bytes: 1, kind: 'plain' };
    case 'JSON': return { bytes: (avgPayload || gen.avgLen) + 8, kind: 'json' };
    case 'BLOB': case 'MEDIUMBLOB': case 'LONGBLOB': {
      if (c.storage === 'filesystem') return { bytes: avgPayload || gen.avgLen, kind: 'file' };
      return { bytes: (avgPayload || gen.avgLen) + 20, kind: 'blob' };
    }
    case 'TEXT': case 'LONGTEXT': return { bytes: (avgPayload || gen.avgLen) + 4, kind: 'plain' };
    case 'CHAR': return { bytes: Math.min(eff.length ?? 1, gen.avgLen > 0 ? Math.max(gen.avgLen, 1) : 1), kind: 'plain' };
    case 'VARCHAR': {
      const len = eff.length ?? 255;
      return { bytes: Math.min(len, Math.max(gen.avgLen, 4)) + (len > 255 ? 2 : 1), kind: 'plain' };
    }
    default: return { bytes: 8, kind: 'plain' };
  }
}

export function estimateTable(t: Table): TableEstimate {
  let rowBytes = ROW_OVERHEAD, jsonRow = 0, blobRow = 0, fileRow = 0;
  const colMap = new Map<string, number>();
  for (const c of t.columns) {
    const { bytes, kind } = colBytes(c);
    const inRow = kind === 'file' ? effectiveColumn(c).length ?? 255 : bytes;
    // Large values spill to off-page storage but still occupy a 20 byte pointer in-row.
    if (kind === 'json') jsonRow += bytes;
    if (kind === 'blob') blobRow += bytes;
    if (kind === 'file') { fileRow += bytes; rowBytes += 40; colMap.set(c.name, 40); continue; }
    rowBytes += kind === 'plain' ? inRow : (inRow > 8000 ? 20 : inRow);
    colMap.set(c.name, kind === 'plain' ? inRow : 20);
  }
  const pkBytes = t.columns.filter((c) => c.primaryKey).reduce((s, c) => s + (colMap.get(c.name) ?? 4), 0) || 8;
  const dataBytes = t.rows * rowBytes * PAGE_FILL;
  // Secondary indexes: key columns + clustered key + entry overhead.
  const idxDefs = [...t.indexes.map((i) => i.columns), ...t.columns.filter((c) => c.unique && !c.primaryKey).map((c) => [c.name])];
  const uniq = new Set<string>();
  let indexBytes = 0;
  for (const cols of idxDefs) {
    const key = cols.join(',');
    if (uniq.has(key)) continue;
    uniq.add(key);
    const keyBytes = cols.reduce((s, c) => s + Math.min(colMap.get(c) ?? 8, 255), 0);
    indexBytes += t.rows * (keyBytes + pkBytes + SEC_ENTRY_OVERHEAD) * PAGE_FILL * 1.1;
  }
  const outOfRow = t.rows * (jsonRow + blobRow);
  const fileBytes = t.rows * fileRow;
  const jsonBytes = t.rows * jsonRow, blobBytes = t.rows * blobRow;
  void outOfRow; void isBlob;
  const totalBytes = dataBytes + indexBytes + jsonBytes + blobBytes + fileBytes;
  return { name: t.name, rows: t.rows, rowBytes: Math.round(rowBytes + jsonRow + blobRow), dataBytes: Math.round(dataBytes), indexBytes: Math.round(indexBytes), jsonBytes: Math.round(jsonBytes), blobBytes: Math.round(blobBytes), fileBytes: Math.round(fileBytes), totalBytes: Math.round(totalBytes) };
}

export function estimateSchema(input: Schema): Estimate {
  const schema = normalizeSchema(input);
  const tables = schema.tables.map(estimateTable);
  const sum = (k: keyof TableEstimate) => tables.reduce((s, t) => s + (t[k] as number), 0);
  // data + json + blob are part of the InnoDB tablespace; JSON/BLOB are reported separately but not double counted.
  const dataBytes = sum('dataBytes');
  const indexBytes = sum('indexBytes');
  const jsonBytes = sum('jsonBytes');
  const blobBytes = sum('blobBytes');
  const fileBytes = sum('fileBytes');
  const databaseBytes = dataBytes + indexBytes + jsonBytes + blobBytes;
  const totalBytes = databaseBytes + fileBytes;
  // headroom for redo/undo logs, binlog, temp tablespace, and fragmentation
  const recommendedDiskBytes = Math.round(totalBytes * 1.5 + 512 * 1024 * 1024);
  return { tables, totalRows: sum('rows'), dataBytes, indexBytes, jsonBytes, blobBytes, fileBytes, databaseBytes, totalBytes, recommendedDiskBytes };
}
