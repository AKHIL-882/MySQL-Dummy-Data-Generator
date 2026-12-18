import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Button, Card, CardContent, CardHeader, CardTitle, CardDescription, Field, Input, Select, Switch, Tabs, Textarea, toast } from '@/components/ui';
import { api } from '@/lib/api';
import { useStore } from '@/lib/store';
import type { Schema } from '@/lib/types';
import { formatNumber, randomSeed } from '@/lib/utils';

export const RECORD_PRESETS = [1_000, 10_000, 100_000, 1_000_000, 10_000_000, 50_000_000];
export const TABLE_PRESETS = [5, 10, 20, 40, 100];

export function RecordCountPicker({ value, onChange }: { value: number; onChange: (n: number) => void }) {
  const preset = RECORD_PRESETS.includes(value) ? String(value) : 'custom';
  return (
    <div className="flex gap-2">
      <Select value={preset} onChange={(e) => e.target.value !== 'custom' && onChange(Number(e.target.value))} className="w-36">
        {RECORD_PRESETS.map((n) => <option key={n} value={n}>{n >= 1e6 ? `${n / 1e6}M` : `${n / 1e3}K`}</option>)}
        <option value="custom">Custom…</option>
      </Select>
      <Input type="number" min={1} value={value} onChange={(e) => onChange(Math.max(1, Math.floor(Number(e.target.value) || 1)))} className="flex-1" aria-label="Total records" />
    </div>
  );
}

/** Lets the user pick how the schema is produced; writes it to the shared workspace. */
export function SchemaSource({ onApplied }: { onApplied?: () => void }) {
  const { ws, patch } = useStore();
  const meta = useQuery({ queryKey: ['meta'], queryFn: api.meta, staleTime: Infinity });
  const [mode, setMode] = useState('template');
  const [busy, setBusy] = useState(false);
  const [tpl, setTpl] = useState('ecommerce');
  const [tables, setTables] = useState(10);
  const [customTables, setCustomTables] = useState(false);
  const [json, setJson] = useState(true);
  const [blob, setBlob] = useState(false);
  const [blobStorage, setBlobStorage] = useState<'database' | 'filesystem'>('database');
  const [blobMin, setBlobMin] = useState(1024);
  const [blobMax, setBlobMax] = useState(16384);
  const [sql, setSql] = useState('');
  const [warnings, setWarnings] = useState<string[]>([]);

  const apply = async (fn: () => Promise<Schema>, source: string) => {
    setBusy(true);
    try {
      const schema = await fn();
      const total = schema.tables.reduce((s, t) => s + t.rows, 0);
      patch({ schema, schemaSource: source, totalRecords: total });
      toast.success(`Loaded ${schema.tables.length} tables`);
      onApplied?.();
    } catch (e) { toast.error((e as Error).message); } finally { setBusy(false); }
  };

  const blank = (): Schema => ({
    tables: [{ name: 'items', rows: 1000, indexes: [], foreignKeys: [], columns: [
      { name: 'id', type: 'INT', unsigned: true, nullable: false, primaryKey: true, autoIncrement: true, unique: false, generator: 'integer' },
      { name: 'name', type: 'VARCHAR', length: 100, nullable: false, primaryKey: false, autoIncrement: false, unique: false, generator: 'productName' },
    ] }],
  });

  return (
    <Card>
      <CardHeader>
        <CardTitle>Schema source</CardTitle>
        <CardDescription>Generate a schema automatically, start from a template, import SQL, or reuse an existing database.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <Tabs value={mode} onChange={setMode} tabs={[{ id: 'template', label: 'Template' }, { id: 'auto', label: 'Automatic' }, { id: 'sql', label: 'Import SQL' }, { id: 'db', label: 'Existing database' }, { id: 'blank', label: 'Blank' }]} />

        {mode === 'template' && (
          <div className="space-y-3">
            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {meta.data?.templates.map((t) => (
                <button key={t.id} onClick={() => setTpl(t.id)} className={`rounded-lg border p-3 text-left transition-colors ${tpl === t.id ? 'border-primary bg-accent' : 'hover:bg-secondary'}`}>
                  <p className="font-medium">{t.name} <span className="text-xs font-normal text-muted-foreground">· {t.tables} tables</span></p>
                  <p className="mt-1 text-xs text-muted-foreground">{t.description}</p>
                </button>
              ))}
            </div>
            <Field label="Total records (spread across tables by weight)"><RecordCountPicker value={ws.totalRecords} onChange={(n) => patch({ totalRecords: n })} /></Field>
            <Button loading={busy} onClick={() => apply(() => api.template(tpl, ws.totalRecords), `template:${tpl}`)}>Use template</Button>
          </div>
        )}

        {mode === 'auto' && (
          <div className="space-y-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Number of tables">
                <div className="flex gap-2">
                  <Select className="w-36" value={customTables ? 'custom' : String(tables)} onChange={(e) => { if (e.target.value === 'custom') setCustomTables(true); else { setCustomTables(false); setTables(Number(e.target.value)); } }}>
                    {TABLE_PRESETS.map((n) => <option key={n} value={n}>{n}</option>)}<option value="custom">Custom…</option>
                  </Select>
                  <Input type="number" min={1} max={500} value={tables} onChange={(e) => { setCustomTables(true); setTables(Math.min(500, Math.max(1, Number(e.target.value) || 1))); }} />
                </div>
              </Field>
              <Field label="Total records"><RecordCountPicker value={ws.totalRecords} onChange={(n) => patch({ totalRecords: n })} /></Field>
            </div>
            <div className="flex flex-wrap gap-6">
              <Switch checked={json} onChange={setJson} label="Include JSON (semi-structured) columns" />
              <Switch checked={blob} onChange={setBlob} label="Include binary / file (BLOB) columns" />
            </div>
            {blob && (
              <div className="grid gap-3 sm:grid-cols-3">
                <Field label="BLOB storage"><Select value={blobStorage} onChange={(e) => setBlobStorage(e.target.value as 'database' | 'filesystem')}><option value="database">In database</option><option value="filesystem">Files on disk</option></Select></Field>
                <Field label="Min file size (bytes)"><Input type="number" value={blobMin} onChange={(e) => setBlobMin(Number(e.target.value))} /></Field>
                <Field label="Max file size (bytes)"><Input type="number" value={blobMax} onChange={(e) => setBlobMax(Math.max(Number(e.target.value), blobMin))} /></Field>
              </div>
            )}
            <p className="text-xs text-muted-foreground">Relationships (one-to-many, optional links and many-to-many link tables) are generated automatically.</p>
            <Button loading={busy} onClick={() => apply(() => api.autoSchema({ tables, totalRecords: ws.totalRecords, seed: ws.seed ?? randomSeed(), includeJson: json, includeBlob: blob, blobStorage, blobSizeMin: blobMin, blobSizeMax: blobMax }), 'auto')}>Generate schema</Button>
          </div>
        )}

        {mode === 'sql' && (
          <div className="space-y-3">
            <Textarea className="min-h-[220px] font-mono text-xs" placeholder="Paste CREATE TABLE statements…" value={sql} onChange={(e) => setSql(e.target.value)} />
            <div className="flex flex-wrap items-center gap-2">
              <input type="file" accept=".sql,.txt" className="text-xs" onChange={async (e) => { const f = e.target.files?.[0]; if (f) setSql(await f.text()); }} />
              <Button loading={busy} disabled={sql.trim().length < 10} onClick={() => apply(async () => { const r = await api.importSql(sql); setWarnings(r.warnings); return r.schema; }, 'sql-import')}>Import schema</Button>
            </div>
            {warnings.length > 0 && <ul className="list-disc pl-5 text-xs text-warning">{warnings.map((w, i) => <li key={i}>{w}</li>)}</ul>}
          </div>
        )}

        {mode === 'db' && (
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">Reads tables, keys and indexes from <b>{ws.database || 'the database selected in step 2'}</b> and generates data for them.</p>
            <Button loading={busy} disabled={!ws.connectionId || !ws.database} onClick={() => apply(() => api.introspect(ws.connectionId, ws.database), 'existing-db')}>Read schema from database</Button>
            {(!ws.connectionId || !ws.database) && <p className="text-xs text-warning">Select a connection and database first (Database Generator → steps 1–2).</p>}
          </div>
        )}

        {mode === 'blank' && <Button onClick={() => { patch({ schema: blank(), schemaSource: 'blank', totalRecords: 1000 }); onApplied?.(); }}>Start with an empty table</Button>}

        {ws.schema && <p className="text-xs text-muted-foreground">Current schema: {ws.schema.tables.length} tables, {formatNumber(ws.schema.tables.reduce((s, t) => s + t.rows, 0))} records.</p>}
      </CardContent>
    </Card>
  );
}
