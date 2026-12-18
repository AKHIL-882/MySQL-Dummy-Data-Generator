import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, Pencil, Plug, Plus, RefreshCw, Trash2, XCircle } from 'lucide-react';
import { useState } from 'react';
import { Badge, Button, Card, CardContent, Dialog, Empty, Field, Input, PageHeader, Select, Spinner, Textarea, toast } from '@/components/ui';
import { api, type ConnectionInput } from '@/lib/api';
import { useStore } from '@/lib/store';
import { ENGINE_DEFAULTS, ENGINE_LABEL, type Engine, type PublicConnection, type TestResult } from '@/lib/types';
import { timeAgo } from '@/lib/utils';

const blankFor = (engine: Engine): ConnectionInput => ({ engine, name: '', host: ENGINE_DEFAULTS[engine].host, port: ENGINE_DEFAULTS[engine].port, username: ENGINE_DEFAULTS[engine].username, password: '', ssl: { mode: 'disabled' }, connectTimeoutMs: 10000 });

export default function Connections() {
  const qc = useQueryClient();
  const { ws, patch } = useStore();
  const list = useQuery({ queryKey: ['connections'], queryFn: api.connections });
  const [editing, setEditing] = useState<PublicConnection | 'new' | null>(null);

  const recheck = useMutation({
    mutationFn: (id: string) => api.recheckConnection(id),
    onSuccess: (r) => { r.ok ? toast.success(`Connected – ${r.versionComment ?? r.version}`) : toast.error(r.error ?? 'Failed'); void qc.invalidateQueries({ queryKey: ['connections'] }); },
  });
  const del = useMutation({
    mutationFn: (id: string) => api.deleteConnection(id),
    onSuccess: (_d, id) => { toast.success('Connection deleted'); if (ws.connectionId === id) patch({ connectionId: '', database: '' }); void qc.invalidateQueries({ queryKey: ['connections'] }); },
    onError: (e: Error) => toast.error(e.message),
  });

  return (
    <>
      <PageHeader title="Connections" description="Manage MySQL and SQL Server profiles. Passwords are encrypted at rest and never sent back to the browser."
        actions={<Button onClick={() => setEditing('new')}><Plus className="h-4 w-4" />New connection</Button>} />
      {list.isLoading ? <Spinner /> : !list.data?.length ? (
        <Empty icon={<Plug className="h-8 w-8" />} title="No connections yet">Add the MySQL or SQL Server instance you want to generate data into.<div className="mt-3"><Button onClick={() => setEditing('new')}>Add connection</Button></div></Empty>
      ) : (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {list.data.map((c) => (
            <Card key={c.id}>
              <CardContent className="space-y-3 p-5">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="flex items-center gap-2 truncate font-semibold">{c.name} <Badge variant="secondary">{ENGINE_LABEL[c.engine ?? 'mysql']}</Badge></p>
                    <p className="truncate font-mono text-xs text-muted-foreground">{c.username}@{c.host}:{c.port}</p>
                  </div>
                  {c.lastStatus ? (c.lastStatus.ok ? <Badge variant="success"><CheckCircle2 className="h-3 w-3" />Connected</Badge> : <Badge variant="destructive"><XCircle className="h-3 w-3" />Failed</Badge>) : <Badge variant="secondary">Unchecked</Badge>}
                </div>
                <div className="space-y-1 text-xs text-muted-foreground">
                  <p>Server version: <span className="font-medium text-foreground">{c.lastStatus?.version ?? '—'}</span></p>
                  <p>SSL: {c.ssl.mode} · timeout {c.connectTimeoutMs / 1000}s · checked {timeAgo(c.lastStatus?.checkedAt)}</p>
                  {c.lastStatus && !c.lastStatus.ok && <p className="text-destructive">{c.lastStatus.error}</p>}
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" variant="outline" loading={recheck.isPending && recheck.variables === c.id} onClick={() => recheck.mutate(c.id)}><RefreshCw className="h-3.5 w-3.5" />Test</Button>
                  <Button size="sm" variant="outline" onClick={() => setEditing(c)}><Pencil className="h-3.5 w-3.5" />Edit</Button>
                  <Button size="sm" variant="ghost" onClick={() => confirm(`Delete connection "${c.name}"? Generated data stays in the database.`) && del.mutate(c.id)}><Trash2 className="h-3.5 w-3.5 text-destructive" />Delete</Button>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
      {editing && <ConnectionDialog existing={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </>
  );
}

function ConnectionDialog({ existing, onClose }: { existing: PublicConnection | null; onClose: () => void }) {
  const qc = useQueryClient();
  const { ws, patch } = useStore();
  const [f, setF] = useState<ConnectionInput>(existing ? { engine: existing.engine ?? 'mysql', name: existing.name, host: existing.host, port: existing.port, username: existing.username, ssl: { mode: existing.ssl.mode as 'disabled' }, connectTimeoutMs: existing.connectTimeoutMs } : blankFor('mysql'));
  const [result, setResult] = useState<TestResult | null>(null);
  const set = (p: Partial<ConnectionInput>) => { setF({ ...f, ...p }); setResult(null); };
  /** Switching engine swaps the port / username only if they still hold the other engine's defaults. */
  const switchEngine = (engine: Engine) => {
    const old = ENGINE_DEFAULTS[f.engine], next = ENGINE_DEFAULTS[engine];
    set({ engine, port: f.port === old.port ? next.port : f.port, username: f.username === old.username ? next.username : f.username });
  };
  const body = (): ConnectionInput => ({ ...f, password: f.password === '' && existing ? undefined : f.password });

  const test = useMutation({ mutationFn: () => api.testConnection({ ...body(), id: existing?.id }), onSuccess: setResult, onError: (e: Error) => setResult({ ok: false, error: e.message }) });
  const save = useMutation({
    mutationFn: () => (existing ? api.updateConnection(existing.id, body()) : api.createConnection(body())),
    onSuccess: (c) => { toast.success(existing ? 'Connection updated' : 'Connection saved'); if (!ws.connectionId) patch({ connectionId: c.id }); void qc.invalidateQueries({ queryKey: ['connections'] }); onClose(); },
    onError: (e: Error) => toast.error(e.message),
  });
  const valid = f.name.trim() && f.host.trim() && f.username.trim();

  return (
    <Dialog open onClose={onClose} title={existing ? 'Edit connection' : 'New connection'}
      footer={<><Button variant="outline" onClick={onClose}>Cancel</Button><Button variant="secondary" disabled={!valid} loading={test.isPending} onClick={() => test.mutate()}>Test connection</Button><Button disabled={!valid} loading={save.isPending} onClick={() => save.mutate()}>Save</Button></>}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Database engine" className="sm:col-span-2">
          <div className="grid grid-cols-2 gap-2">
            {(['mysql', 'mssql'] as const).map((e) => (
              <button key={e} type="button" disabled={!!existing} onClick={() => switchEngine(e)} className={`rounded-md border px-3 py-2 text-sm font-medium transition-colors disabled:opacity-60 ${f.engine === e ? 'border-primary bg-accent' : 'hover:bg-secondary'}`}>{ENGINE_LABEL[e]}</button>
            ))}
          </div>
        </Field>
        <Field label="Connection name" className="sm:col-span-2"><Input value={f.name} placeholder={`Local ${ENGINE_LABEL[f.engine]}`} onChange={(e) => set({ name: e.target.value })} autoFocus /></Field>
        <Field label="Host"><Input value={f.host} onChange={(e) => set({ host: e.target.value })} /></Field>
        <Field label="Port"><Input type="number" value={f.port} onChange={(e) => set({ port: Number(e.target.value) })} /></Field>
        <Field label="Username"><Input value={f.username} autoComplete="off" onChange={(e) => set({ username: e.target.value })} /></Field>
        <Field label="Password" hint={existing?.hasPassword ? 'Leave blank to keep the stored password.' : undefined}><Input type="password" autoComplete="new-password" value={f.password ?? ''} onChange={(e) => set({ password: e.target.value })} /></Field>
        <Field label="SSL"><Select value={f.ssl.mode} onChange={(e) => set({ ssl: { ...f.ssl, mode: e.target.value as 'disabled' } })}><option value="disabled">Disabled</option><option value="required">Required (no verification)</option><option value="verify-ca">Verify CA certificate</option></Select></Field>
        <Field label="Connection timeout (seconds)"><Input type="number" min={1} value={f.connectTimeoutMs / 1000} onChange={(e) => set({ connectTimeoutMs: Math.max(1, Number(e.target.value)) * 1000 })} /></Field>
        {f.ssl.mode === 'verify-ca' && <Field label="CA certificate (PEM)" className="sm:col-span-2"><Textarea className="font-mono text-xs" value={f.ssl.ca ?? ''} onChange={(e) => set({ ssl: { ...f.ssl, ca: e.target.value } })} /></Field>}
      </div>
      {result && (
        <div className={`mt-4 rounded-md border p-3 text-sm ${result.ok ? 'border-success/50 bg-success/10' : 'border-destructive/50 bg-destructive/10'}`}>
          {result.ok ? <>Connected · {ENGINE_LABEL[f.engine]} <b>{result.version}</b> {result.versionComment && `(${result.versionComment})`} · {result.latencyMs} ms</> : <>Connection failed: {result.error}</>}
        </div>
      )}
    </Dialog>
  );
}
