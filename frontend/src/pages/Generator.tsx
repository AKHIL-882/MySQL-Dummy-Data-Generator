import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, ArrowRight, Check, Dices, Rocket } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { DatabaseTools } from '@/components/DatabaseTools';
import { JobMonitor } from '@/components/JobMonitor';
import { EstimatePanel, SchemaSummary, SqlPreview } from '@/components/SchemaViews';
import { RecordCountPicker, SchemaSource } from '@/components/SchemaSource';
import { Badge, Button, Card, CardContent, CardDescription, CardHeader, CardTitle, Field, Input, PageHeader, Select, Switch, Tabs, toast } from '@/components/ui';
import { api } from '@/lib/api';
import { useStore } from '@/lib/store';
import { cn, formatNumber, randomSeed } from '@/lib/utils';
import { ENGINE_DEFAULTS, ENGINE_LABEL, type Engine } from '@/lib/types';

const STEPS = ['Engine & connection', 'Database', 'Schema', 'Data options', 'Review', 'Generate'];

export default function Generator() {
  const { ws, patch, reset } = useStore();
  // A persisted step can be ahead of what's available (e.g. schema cleared) – never render a step whose data is missing.
  const step = ws.step >= 4 && ws.step < 5 && !ws.schema ? 2 : ws.step;
  const go = (s: number) => patch({ step: Math.max(0, Math.min(STEPS.length - 1, s)) });
  const conns = useQuery({ queryKey: ['connections'], queryFn: api.connections });
  const conn = conns.data?.find((c) => c.id === ws.connectionId && (c.engine ?? 'mysql') === ws.engine);
  const label = ENGINE_LABEL[ws.engine];
  const total = ws.schema?.tables.reduce((s, t) => s + t.rows, 0) ?? 0;

  const canNext = [!!conn, !!ws.database && /^[A-Za-z0-9_$]{1,64}$/.test(ws.database), !!ws.schema && total > 0, true, true, false][step];

  return (
    <>
      <PageHeader title="Database Generator" description="Configure a database, design its schema and populate it with realistic synthetic data."
        actions={step === 5 ? <Button variant="outline" onClick={() => { reset(); }}>Start over</Button> : undefined} />

      <ol className="mb-6 flex flex-wrap gap-2">
        {STEPS.map((s, i) => (
          <li key={s}>
            <button onClick={() => (i <= step || canNext) && step !== 5 && go(i)} disabled={step === 5 && i !== 5}
              className={cn('flex items-center gap-2 rounded-full border px-3 py-1.5 text-sm transition-colors', i === step ? 'border-primary bg-primary text-primary-foreground' : i < step ? 'bg-accent text-accent-foreground' : 'text-muted-foreground')}>
              <span className="flex h-5 w-5 items-center justify-center rounded-full bg-background/20 text-xs">{i < step ? <Check className="h-3 w-3" /> : i + 1}</span>{s}
            </button>
          </li>
        ))}
      </ol>

      <div className="grid gap-6 xl:grid-cols-[1fr_340px]">
        <div className="min-w-0 space-y-4">
          {step === 0 && <StepConnection />}
          {step === 1 && <StepDatabase />}
          {step === 2 && <StepSchema />}
          {step === 3 && <StepOptions />}
          {step === 4 && ws.schema && <StepReview onStarted={() => go(5)} />}
          {step === 5 && (ws.activeJobId ? <JobMonitor jobId={ws.activeJobId} /> : <p className="text-sm text-muted-foreground">No job started yet.</p>)}

          {step < 5 && (
            <div className="flex justify-between">
              <Button variant="outline" disabled={step === 0} onClick={() => go(step - 1)}><ArrowLeft className="h-4 w-4" />Back</Button>
              {step < 4 && <Button disabled={!canNext} onClick={() => go(step + 1)}>Next<ArrowRight className="h-4 w-4" /></Button>}
            </div>
          )}
        </div>

        <aside className="space-y-4 xl:sticky xl:top-6 xl:h-fit">
          <Card>
            <CardHeader><CardTitle>Live summary</CardTitle></CardHeader>
            <CardContent className="space-y-2 text-sm">
              <Row k="Engine" v={<Badge>{label}</Badge>} />
              <Row k="Connection" v={conn ? <>{conn.name} {conn.lastStatus?.ok && <Badge variant="success">{label} {conn.lastStatus.version}</Badge>}</> : '—'} />
              <Row k="Database" v={ws.database ? <>{ws.database} {ws.dbExists !== null && <Badge variant={ws.dbExists ? 'secondary' : 'default'}>{ws.dbExists ? 'existing' : 'new'}</Badge>}</> : '—'} />
              <Row k={ws.engine === 'mssql' ? 'Collation' : 'Charset'} v={ws.engine === 'mssql' ? ws.collation : `${ws.charset} / ${ws.collation}`} />
              <Row k="Tables" v={ws.schema ? ws.schema.tables.length : '—'} />
              <Row k="Records" v={ws.schema ? formatNumber(total) : '—'} />
              <Row k="Data type" v={<Badge variant={ws.dataType === 'structured' ? 'secondary' : 'warning'}>{ws.dataType}</Badge>} />
              <Row k="Seed" v={ws.seed ?? 'random'} />
              <Row k="Batch size" v={`${formatNumber(ws.batchSize)} × ${ws.insertConcurrency}`} />
            </CardContent>
          </Card>
          {ws.schema && <Card><CardHeader><CardTitle>Storage estimate</CardTitle></CardHeader><CardContent><EstimatePanel schema={ws.schema} compact /></CardContent></Card>}
        </aside>
      </div>
    </>
  );
}

const Row = ({ k, v }: { k: string; v: React.ReactNode }) => <div className="flex items-start justify-between gap-3"><span className="text-muted-foreground">{k}</span><span className="flex flex-wrap items-center justify-end gap-1.5 text-right font-medium">{v}</span></div>;

// ---------------------------------------------------------------- step 1
const ENGINE_INFO: Record<Engine, { title: string; desc: string }> = {
  mysql: { title: 'MySQL', desc: 'MySQL 5.7 / 8.x and compatible servers (MariaDB, Aurora). Uses InnoDB tables and utf8mb4.' },
  mssql: { title: 'Microsoft SQL Server', desc: 'SQL Server 2017+, Azure SQL, Express. Uses T-SQL, IDENTITY columns and Unicode (NVARCHAR) text.' },
};

function StepConnection() {
  const { ws, patch } = useStore();
  const conns = useQuery({ queryKey: ['connections'], queryFn: api.connections });
  const label = ENGINE_LABEL[ws.engine];
  const mine = conns.data?.filter((c) => (c.engine ?? 'mysql') === ws.engine) ?? [];
  const pick = (engine: Engine) => {
    if (engine === ws.engine) return;
    const d = ENGINE_DEFAULTS[engine];
    patch({ engine, connectionId: '', database: '', dbExists: null, charset: d.charset, collation: d.collation });
  };
  return (
    <>
      <Card>
        <CardHeader><CardTitle>Which database do you want to use?</CardTitle><CardDescription>The generated schema, SQL and data are tailored to the engine you pick.</CardDescription></CardHeader>
        <CardContent className="grid gap-3 sm:grid-cols-2">
          {(['mysql', 'mssql'] as const).map((e) => (
            <button key={e} onClick={() => pick(e)} className={cn('rounded-lg border p-4 text-left transition-colors', ws.engine === e ? 'border-primary bg-accent' : 'hover:bg-secondary')}>
              <p className="font-medium">{ENGINE_INFO[e].title}</p><p className="mt-1 text-xs text-muted-foreground">{ENGINE_INFO[e].desc}</p>
            </button>
          ))}
        </CardContent>
      </Card>
      <Card>
        <CardHeader><CardTitle>Choose a {label} connection</CardTitle><CardDescription>Pick a saved profile or <Link to="/connections" className="text-primary underline">create a new {label} connection</Link>.</CardDescription></CardHeader>
        <CardContent className="grid gap-3 sm:grid-cols-2">
          {mine.map((c) => (
            <button key={c.id} onClick={() => patch({ connectionId: c.id, database: '', dbExists: null })} className={cn('rounded-lg border p-3 text-left transition-colors', ws.connectionId === c.id ? 'border-primary bg-accent' : 'hover:bg-secondary')}>
              <p className="font-medium">{c.name}</p>
              <p className="font-mono text-xs text-muted-foreground">{c.username}@{c.host}:{c.port}</p>
              <div className="mt-2">{c.lastStatus?.ok ? <Badge variant="success">Connected · {label} {c.lastStatus.version}</Badge> : c.lastStatus ? <Badge variant="destructive">Unreachable</Badge> : <Badge variant="secondary">Unchecked</Badge>}</div>
            </button>
          ))}
          {!mine.length && <p className="text-sm text-muted-foreground">No {label} connections yet.</p>}
        </CardContent>
      </Card>
    </>
  );
}

// ---------------------------------------------------------------- step 2
function StepDatabase() {
  const { ws, patch } = useStore();
  const qc = useQueryClient();
  const dbs = useQuery({ queryKey: ['dbs', ws.connectionId], queryFn: () => api.databases(ws.connectionId), enabled: !!ws.connectionId, retry: 0 });
  const colls = useQuery({ queryKey: ['colls', ws.connectionId], queryFn: () => api.collations(ws.connectionId), enabled: !!ws.connectionId, retry: 0 });
  const sql = useQuery({ queryKey: ['dbsql', ws.engine, ws.database, ws.charset, ws.collation], queryFn: () => api.databaseSql({ name: ws.database, charset: ws.charset, collation: ws.collation, engine: ws.engine }), enabled: /^[A-Za-z0-9_$]{1,64}$/.test(ws.database) });
  const check = useMutation({
    mutationFn: () => api.checkDatabase(ws.connectionId, ws.database),
    onSuccess: (r) => { patch({ dbExists: r.exists }); toast.info(r.exists ? `Database "${r.name}" already exists` : `Database "${r.name}" does not exist yet`); },
    onError: (e: Error) => toast.error(e.message),
  });
  const create = useMutation({
    mutationFn: () => api.createDatabase(ws.connectionId, { name: ws.database, charset: ws.charset, collation: ws.collation }),
    onSuccess: () => { patch({ dbExists: true }); toast.success(`Database ${ws.database} created`); void qc.invalidateQueries({ queryKey: ['dbs', ws.connectionId] }); },
    onError: (e: Error) => toast.error(e.message),
  });

  // keep "exists" flag in sync as the name changes
  useEffect(() => {
    if (!dbs.data) return;
    patch({ dbExists: ws.database ? dbs.data.some((d) => d.name === ws.database) : null });
  }, [ws.database, dbs.data]); // eslint-disable-line react-hooks/exhaustive-deps

  const charsets = Object.keys(colls.data ?? { utf8mb4: 1 });
  const collations = ws.engine === 'mssql'
    ? Array.from(new Set([ws.collation, ...(colls.data?.['SQL Server']?.collations ?? [])]))
    : colls.data?.[ws.charset]?.collations ?? ['utf8mb4_unicode_ci'];

  return (
    <>
      <Card>
        <CardHeader><CardTitle>Database</CardTitle><CardDescription>Enter a new name or select an existing database.</CardDescription></CardHeader>
        <CardContent className="space-y-4">
          {dbs.isError && <p className="rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive">Cannot reach the server: {(dbs.error as Error).message}</p>}
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Database name"><Input value={ws.database} placeholder="my_test_db" onChange={(e) => patch({ database: e.target.value.replace(/[^A-Za-z0-9_$]/g, '').slice(0, 64) })} /></Field>
            <Field label="Or select existing">
              <Select value={dbs.data?.some((d) => d.name === ws.database) ? ws.database : ''} onChange={(e) => e.target.value && patch({ database: e.target.value, dbExists: true })}>
                <option value="">— select —</option>
                {dbs.data?.filter((d) => !d.system).map((d) => <option key={d.name}>{d.name}</option>)}
              </Select>
            </Field>
            {ws.engine === 'mysql' && <Field label="Character set"><Select value={ws.charset} onChange={(e) => patch({ charset: e.target.value, collation: colls.data?.[e.target.value]?.default ?? ws.collation })}>{charsets.map((c) => <option key={c}>{c}</option>)}</Select></Field>}
            <Field label="Collation"><Select value={ws.collation} onChange={(e) => patch({ collation: e.target.value })}>{collations.map((c) => <option key={c}>{c}</option>)}</Select></Field>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" disabled={!ws.database} loading={check.isPending} onClick={() => check.mutate()}>Check if exists</Button>
            <Button disabled={!ws.database || ws.dbExists === true} loading={create.isPending} onClick={() => create.mutate()}>Create database</Button>
            {ws.dbExists !== null && ws.database && <Badge variant={ws.dbExists ? 'secondary' : 'default'}>{ws.dbExists ? 'Exists' : 'Will be created when generation starts'}</Badge>}
          </div>
          {sql.data && <div><p className="mb-1 text-xs font-medium text-muted-foreground">SQL preview</p><pre className="overflow-auto rounded-md border bg-muted/50 p-3 text-xs">{sql.data.sql}</pre></div>}
        </CardContent>
      </Card>
      {ws.dbExists && <DatabaseTools connectionId={ws.connectionId} database={ws.database} />}
    </>
  );
}

// ---------------------------------------------------------------- step 3
function StepSchema() {
  const { ws, patch } = useStore();
  const [tab, setTab] = useState('records');
  const s = ws.schema;
  return (
    <>
      <SchemaSource />
      {s && (
        <>
          <SchemaSummary schema={s} />
          <Card>
            <CardHeader className="flex-row items-center justify-between"><div><CardTitle>Records per table</CardTitle><CardDescription>Set individual counts, or rescale everything with the total.</CardDescription></div><Link to="/schema"><Button variant="outline" size="sm">Open Schema Designer</Button></Link></CardHeader>
            <CardContent className="space-y-4">
              <Field label="Total records"><RecordCountPicker value={s.tables.reduce((a, t) => a + t.rows, 0)} onChange={async (n) => { try { patch({ schema: await api.scale(s, n) }); } catch (e) { toast.error((e as Error).message); } }} /></Field>
              <Tabs value={tab} onChange={setTab} tabs={[{ id: 'records', label: 'Counts' }, { id: 'sql', label: 'SQL preview' }]} />
              {tab === 'records' ? (
                <div className="max-h-[420px] overflow-auto rounded-md border">
                  <table className="w-full text-sm">
                    <thead className="sticky top-0 bg-muted text-xs text-muted-foreground"><tr><th className="p-2 text-left">Table</th><th className="p-2 text-left">Relations</th><th className="w-44 p-2 text-right">Records</th></tr></thead>
                    <tbody>
                      {s.tables.map((t, i) => (
                        <tr key={t.name} className="border-t">
                          <td className="p-2 font-mono text-xs">{t.name}{t.junction && <Badge variant="warning" className="ml-2">M:N</Badge>}</td>
                          <td className="p-2 text-xs text-muted-foreground">{t.foreignKeys.map((f) => `→ ${f.refTable}`).join(', ') || '—'}</td>
                          <td className="p-1.5"><Input type="number" min={0} className="h-8 text-right" value={t.rows} onChange={(e) => patch({ schema: { tables: s.tables.map((x, k) => (k === i ? { ...x, rows: Math.max(0, Math.floor(Number(e.target.value) || 0)) } : x)) } })} /></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : <SqlPreview schema={s} database={ws.database} />}
            </CardContent>
          </Card>
        </>
      )}
    </>
  );
}

// ---------------------------------------------------------------- step 4
function StepOptions() {
  const { ws, patch } = useStore();
  return (
    <Card>
      <CardHeader><CardTitle>Generation options</CardTitle><CardDescription>Data is generated in batches, streamed to the database and never held in memory.</CardDescription></CardHeader>
      <CardContent className="space-y-5">
        <div>
          <p className="mb-2 text-xs font-medium text-muted-foreground">Type of data</p>
          <div className="grid gap-3 sm:grid-cols-2">
            {([['structured', 'Structured', 'Clean, consistent data: valid foreign keys, proper values, NULLs only where you configured them.'], ['unstructured', 'Unstructured (messy)', 'Real-world mess: extra NULLs, orphan records (foreign keys to missing parents), blank / whitespace / placeholder text and noisy casing.']] as const).map(([id, title, desc]) => (
              <button key={id} onClick={() => patch({ dataType: id })} className={cn('rounded-lg border p-3 text-left transition-colors', ws.dataType === id ? 'border-primary bg-accent' : 'hover:bg-secondary')}>
                <p className="font-medium">{title}</p><p className="mt-1 text-xs text-muted-foreground">{desc}</p>
              </button>
            ))}
          </div>
          {ws.dataType === 'unstructured' && (
            <div className="mt-3 space-y-3 rounded-lg border p-4">
              {([['nullRate', 'NULL rate (nullable columns)', 0.9], ['orphanRate', 'Orphan record rate (foreign keys)', 0.5], ['dirtyRate', 'Dirty text rate', 0.5]] as const).map(([k, label, max]) => (
                <div key={k} className="grid items-center gap-3 sm:grid-cols-[240px_1fr_50px]">
                  <span className="text-sm">{label}</span>
                  <input type="range" min={0} max={max} step={0.01} value={ws.messy[k]} onChange={(e) => patch({ messy: { ...ws.messy, [k]: Number(e.target.value) } })} className="accent-[hsl(var(--primary))]" />
                  <span className="text-right text-sm tabular-nums">{Math.round(ws.messy[k] * 100)}%</span>
                </div>
              ))}
              {ws.messy.orphanRate > 0 && ws.applySchema && <p className="text-xs text-warning">With orphan records, tables are created without foreign key constraints (the database would reject orphans) and columns are made nullable. Existing tables keep their own rules.</p>}
              {ws.messy.orphanRate > 0 && !ws.applySchema && <p className="text-xs text-warning">Existing tables with real foreign key constraints may reject orphan rows – set the orphan rate to 0 or let the app create the tables.</p>}
            </div>
          )}
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Random seed" hint="Same seed + same schema = identical data. Leave empty for a random seed.">
            <div className="flex gap-2">
              <Input type="number" min={0} value={ws.seed ?? ''} placeholder="random" onChange={(e) => patch({ seed: e.target.value === '' ? null : Math.floor(Math.abs(Number(e.target.value))) })} />
              <Button variant="outline" size="icon" aria-label="Random seed" onClick={() => patch({ seed: randomSeed() })}><Dices className="h-4 w-4" /></Button>
            </div>
          </Field>
          <Field label="Batch size (rows per INSERT)"><Input type="number" min={50} max={20000} value={ws.batchSize} onChange={(e) => patch({ batchSize: Math.min(20000, Math.max(50, Number(e.target.value) || 2000)) })} /></Field>
          <Field label="Parallel insert connections" hint="Higher is faster until the database becomes the bottleneck."><Select value={ws.insertConcurrency} onChange={(e) => patch({ insertConcurrency: Number(e.target.value) })}>{[1, 2, 3, 4, 6, 8].map((n) => <option key={n}>{n}</option>)}</Select></Field>
          <Field label="Automatic retries per batch"><Select value={ws.maxRetries} onChange={(e) => patch({ maxRetries: Number(e.target.value) })}>{[0, 1, 2, 3, 5, 10].map((n) => <option key={n}>{n}</option>)}</Select></Field>
        </div>
        <div className="space-y-3">
          <Switch checked={ws.applySchema} onChange={(v) => patch({ applySchema: v })} label={`Create the schema in ${ENGINE_LABEL[ws.engine]} (create tables if missing)`} />
          <Switch checked={ws.dropExisting} disabled={!ws.applySchema} onChange={(v) => patch({ dropExisting: v })} label="Drop existing tables with the same names first" />
          {ws.applySchema && ws.dropExisting && ws.dbExists && <p className="text-xs text-destructive">Existing tables with matching names in “{ws.database}” will be permanently dropped.</p>}
          {!ws.applySchema && <p className="text-xs text-muted-foreground">Rows are appended to the existing tables; new keys continue after the current highest id.</p>}
        </div>
        <p className="text-xs text-muted-foreground">Per-column distributions (uniform, normal, skewed), NULL rates, value ranges and BLOB/JSON sizes are configured in the <Link to="/schema" className="text-primary underline">Schema Designer</Link>.</p>
      </CardContent>
    </Card>
  );
}

// ---------------------------------------------------------------- step 5
function StepReview({ onStarted }: { onStarted: () => void }) {
  const { ws, patch } = useStore();
  const qc = useQueryClient();
  const s = ws.schema!;
  const est = useQuery({ queryKey: ['estimate-review', JSON.stringify(s)], queryFn: () => api.estimate(s) });
  const problems = useMemo(() => {
    const p: string[] = [];
    if (!ws.database) p.push('No database selected');
    if (s.tables.every((t) => t.rows === 0)) p.push('All tables have 0 records');
    return p;
  }, [s, ws.database]);

  const start = useMutation({
    mutationFn: () => api.startJob({
      connectionId: ws.connectionId, database: ws.database, schema: s, charset: ws.charset, collation: ws.collation, seed: ws.seed ?? randomSeed(),
      dataType: ws.dataType, messy: ws.messy, batchSize: ws.batchSize, insertConcurrency: ws.insertConcurrency, maxRetries: ws.maxRetries, applySchema: ws.applySchema, dropExisting: ws.dropExisting,
    }),
    onSuccess: (job) => { patch({ activeJobId: job.id }); void qc.invalidateQueries({ queryKey: ['jobs'] }); toast.success('Generation queued'); onStarted(); },
    onError: (e: Error) => toast.error(e.message),
  });

  return (
    <Card>
      <CardHeader><CardTitle>Review &amp; start</CardTitle><CardDescription>Check the plan and the storage estimate, then start the background job.</CardDescription></CardHeader>
      <CardContent className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4 text-sm">
          <Box k="Engine" v={ENGINE_LABEL[ws.engine]} /><Box k="Database" v={ws.database} /><Box k="Tables" v={String(s.tables.length)} /><Box k="Records" v={formatNumber(s.tables.reduce((a, t) => a + t.rows, 0))} /><Box k="Seed" v={ws.seed === null ? 'random' : String(ws.seed)} />
        </div>
        <EstimatePanel schema={s} />
        {est.data && est.data.recommendedDiskBytes > 50 * 1024 ** 3 && <p className="rounded-md border border-warning/50 bg-warning/10 p-3 text-sm text-warning">This is a large dataset. Make sure the database server has the recommended free disk space.</p>}
        {problems.map((p) => <p key={p} className="text-sm text-destructive">• {p}</p>)}
        <Button size="lg" disabled={problems.length > 0} loading={start.isPending} onClick={() => start.mutate()}><Rocket className="h-4 w-4" />Start generation</Button>
      </CardContent>
    </Card>
  );
}
const Box = ({ k, v }: { k: string; v: string }) => <div className="rounded-md border p-3"><p className="text-xs text-muted-foreground">{k}</p><p className="truncate font-medium">{v}</p></div>;
