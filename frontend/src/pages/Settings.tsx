import { useMutation, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { DatabaseTools } from '@/components/DatabaseTools';
import { Button, Card, CardContent, CardDescription, CardHeader, CardTitle, Field, PageHeader, Select, Switch, toast } from '@/components/ui';
import { api } from '@/lib/api';
import { useStore } from '@/lib/store';

export default function SettingsPage() {
  const { theme, setTheme, ws, patch, reset } = useStore();
  const health = useQuery({ queryKey: ['health'], queryFn: api.health, retry: 0 });
  const conns = useQuery({ queryKey: ['connections'], queryFn: api.connections });
  const [cid, setCid] = useState('');
  const [db, setDb] = useState('');
  const dbs = useQuery({ queryKey: ['dbs', cid], queryFn: () => api.databases(cid), enabled: !!cid, retry: 0 });
  const drop = useMutation({
    mutationFn: () => api.dropDatabase(cid, db),
    onSuccess: () => { toast.success(`Database ${db} dropped`); setDb(''); void dbs.refetch(); },
    onError: (e: Error) => toast.error(e.message),
  });

  return (
    <>
      <PageHeader title="Settings" description="Appearance, defaults and database maintenance." />
      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader><CardTitle>Appearance</CardTitle></CardHeader>
          <CardContent><Switch checked={theme === 'dark'} onChange={(v) => setTheme(v ? 'dark' : 'light')} label="Dark theme" /></CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle>Generation defaults</CardTitle><CardDescription>Used as the starting values in the generator.</CardDescription></CardHeader>
          <CardContent className="grid gap-3 sm:grid-cols-2">
            <Field label="Batch size"><Select value={ws.batchSize} onChange={(e) => patch({ batchSize: Number(e.target.value) })}>{[500, 1000, 2000, 5000, 10000].map((n) => <option key={n}>{n}</option>)}</Select></Field>
            <Field label="Parallel inserts"><Select value={ws.insertConcurrency} onChange={(e) => patch({ insertConcurrency: Number(e.target.value) })}>{[1, 2, 4, 8].map((n) => <option key={n}>{n}</option>)}</Select></Field>
            <div className="sm:col-span-2"><Button variant="outline" size="sm" onClick={() => { reset(); toast.success('Generator workspace reset'); }}>Reset generator workspace</Button></div>
          </CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle>System</CardTitle></CardHeader>
          <CardContent className="space-y-1 text-sm">
            <p>API: {health.data ? <b className="text-success">online</b> : <b className="text-destructive">unreachable</b>} {health.data && `· v${health.data.version} · up ${health.data.uptime}s`}</p>
            <p>Redis / job queue: {health.data?.redis ? <b className="text-success">connected</b> : <b className="text-destructive">unavailable</b>}</p>
          </CardContent>
        </Card>
        <Card className="lg:col-span-2">
          <CardHeader><CardTitle>Database cleanup</CardTitle><CardDescription>Truncate or drop tables, or drop an entire database created by DatabaseForge. System schemas are protected.</CardDescription></CardHeader>
          <CardContent className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Connection"><Select value={cid} onChange={(e) => { setCid(e.target.value); setDb(''); }}><option value="">— select —</option>{conns.data?.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>
              <Field label="Database"><Select value={db} onChange={(e) => setDb(e.target.value)} disabled={!cid}><option value="">— select —</option>{dbs.data?.filter((d) => !d.system).map((d) => <option key={d.name}>{d.name}</option>)}</Select></Field>
            </div>
            {db && <Button variant="destructive" size="sm" loading={drop.isPending} onClick={() => confirm(`DROP DATABASE ${db}? This cannot be undone.`) && drop.mutate()}>Drop database “{db}”</Button>}
            {cid && db && <DatabaseTools connectionId={cid} database={db} />}
          </CardContent>
        </Card>
      </div>
    </>
  );
}
