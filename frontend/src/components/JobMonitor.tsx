import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Activity, AlertTriangle, CheckCircle2, Clock, Database, HardDrive, Pause, Play, RotateCw, Square, Zap } from 'lucide-react';
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Badge, Button, Card, CardContent, CardHeader, CardTitle, Progress, Stat, toast } from '@/components/ui';
import { api } from '@/lib/api';
import type { Job, JobStatus } from '@/lib/types';
import { formatBytes, formatDuration, formatNumber } from '@/lib/utils';

export const statusVariant = (s: string): 'default' | 'success' | 'warning' | 'destructive' | 'secondary' =>
  ({ completed: 'success', done: 'success', running: 'default', paused: 'warning', queued: 'secondary', pending: 'secondary', failed: 'destructive', cancelled: 'secondary', skipped: 'secondary' } as const)[s as JobStatus] ?? 'secondary';

export const isActive = (s: string) => ['queued', 'running', 'paused'].includes(s);

export function JobMonitor({ jobId, compact }: { jobId: string; compact?: boolean }) {
  const qc = useQueryClient();
  const { data: job } = useQuery({
    queryKey: ['job', jobId],
    queryFn: () => api.job(jobId),
    refetchInterval: (q) => (q.state.data && isActive(q.state.data.status) ? 4000 : false),
  });
  const act = useMutation({
    mutationFn: (a: 'pause' | 'resume' | 'cancel') => api.jobAction(jobId, a),
    onSuccess: (j) => qc.setQueryData<Job>(['job', jobId], (old) => (old ? { ...old, ...j } : old)),
    onError: (e: Error) => toast.error(e.message),
  });
  const rerun = useMutation({
    mutationFn: () => api.rerun(jobId),
    onSuccess: (j) => { toast.success(`Started job ${j.id}`); void qc.invalidateQueries({ queryKey: ['jobs'] }); },
    onError: (e: Error) => toast.error(e.message),
  });
  if (!job) return <p className="text-sm text-muted-foreground">Loading job…</p>;

  const active = isActive(job.status);
  const chart = job.history.map(([t, v]) => ({ t, v }));
  const failedTables = job.tables.filter((t) => t.status === 'failed').length;

  return (
    <div className="space-y-4">
      <Card>
        <CardContent className="space-y-4 p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-3">
              <Badge variant={statusVariant(job.status)} className="text-sm">{job.status}</Badge>
              <span className="font-medium">{job.database}</span>
              <span className="text-sm text-muted-foreground">on {job.connectionName} · seed {job.seed}</span>
            </div>
            <div className="flex gap-2">
              {job.status === 'running' && <Button variant="outline" size="sm" onClick={() => act.mutate('pause')}><Pause className="h-3.5 w-3.5" />Pause</Button>}
              {job.status === 'paused' && <Button size="sm" onClick={() => act.mutate('resume')}><Play className="h-3.5 w-3.5" />Resume</Button>}
              {active && <Button variant="destructive" size="sm" onClick={() => confirm('Cancel this generation? Rows already inserted are kept.') && act.mutate('cancel')}><Square className="h-3.5 w-3.5" />Cancel</Button>}
              {!active && <Button variant="outline" size="sm" loading={rerun.isPending} onClick={() => rerun.mutate()}><RotateCw className="h-3.5 w-3.5" />Run again (append)</Button>}
            </div>
          </div>
          <div>
            <div className="mb-1.5 flex justify-between text-sm">
              <span className="tabular-nums">{formatNumber(job.totalInserted)} / {formatNumber(job.totalPlanned)} rows</span>
              <span className="font-semibold tabular-nums">{job.percent.toFixed(1)}%</span>
            </div>
            <Progress value={job.percent} tone={job.status === 'failed' ? 'destructive' : job.status === 'completed' ? 'success' : job.status === 'paused' ? 'warning' : 'primary'} className="h-3" />
          </div>
        </CardContent>
      </Card>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Records planned" value={formatNumber(job.totalPlanned)} icon={<Database className="h-4 w-4" />} />
        <Stat label="Records inserted" value={formatNumber(job.totalInserted)} sub={`${job.percent.toFixed(1)}% complete`} icon={<CheckCircle2 className="h-4 w-4" />} />
        <Stat label="Records / second" value={formatNumber(job.rps)} icon={<Zap className="h-4 w-4" />} />
        <Stat label="Estimated completion" value={active ? formatDuration(job.etaSeconds) : job.finishedAt && job.startedAt ? formatDuration((+new Date(job.finishedAt) - +new Date(job.startedAt)) / 1000) : '—'} sub={active ? 'remaining' : 'total time'} icon={<Clock className="h-4 w-4" />} />
        <Stat label="Actual database size" value={formatBytes(job.dbSizeBytes)} sub={`estimated ${formatBytes(job.estimatedBytes)}`} icon={<HardDrive className="h-4 w-4" />} />
        <Stat label="Retries" value={formatNumber(job.retries)} icon={<RotateCw className="h-4 w-4" />} />
        <Stat label="Errors" value={formatNumber(job.errors.length)} sub={failedTables ? `${failedTables} table(s) failed` : undefined} icon={<AlertTriangle className="h-4 w-4" />} />
        <Stat label="Tables" value={`${job.tables.filter((t) => t.status === 'done').length} / ${job.tables.length}`} sub="completed" icon={<Activity className="h-4 w-4" />} />
      </div>

      {!compact && chart.length > 1 && (
        <Card>
          <CardHeader><CardTitle>Throughput (rows / second)</CardTitle></CardHeader>
          <CardContent className="h-52">
            <ResponsiveContainer>
              <AreaChart data={chart}>
                <defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="hsl(var(--primary))" stopOpacity={0.4} /><stop offset="100%" stopColor="hsl(var(--primary))" stopOpacity={0} /></linearGradient></defs>
                <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
                <XAxis dataKey="t" tickFormatter={(t) => new Date(t).toLocaleTimeString([], { minute: '2-digit', second: '2-digit' })} stroke="hsl(var(--muted-foreground))" fontSize={11} />
                <YAxis stroke="hsl(var(--muted-foreground))" fontSize={11} width={50} />
                <Tooltip contentStyle={{ background: 'hsl(var(--card))', border: '1px solid hsl(var(--border))', borderRadius: 8 }} labelFormatter={(t) => new Date(t as number).toLocaleTimeString()} formatter={(v: number) => [formatNumber(v), 'rows/s']} />
                <Area type="monotone" dataKey="v" stroke="hsl(var(--primary))" fill="url(#g)" strokeWidth={2} isAnimationActive={false} />
              </AreaChart>
            </ResponsiveContainer>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader><CardTitle>Per-table progress</CardTitle></CardHeader>
        <CardContent>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead><tr className="border-b text-left text-xs text-muted-foreground"><th className="py-2 pr-3">Table</th><th className="pr-3">Status</th><th className="w-1/3 pr-3">Progress</th><th className="pr-3 text-right">Inserted</th><th className="pr-3 text-right">Retries</th><th className="text-right">Errors</th></tr></thead>
              <tbody>
                {job.tables.map((t) => {
                  const pct = t.planned ? (t.inserted / t.planned) * 100 : 100;
                  return (
                    <tr key={t.name} className="border-b last:border-0">
                      <td className="py-2 pr-3 font-mono text-xs">{t.name}</td>
                      <td className="pr-3"><Badge variant={statusVariant(t.status)}>{t.status}</Badge></td>
                      <td className="pr-3"><div className="flex items-center gap-2"><Progress value={pct} tone={t.status === 'failed' ? 'destructive' : t.status === 'done' ? 'success' : 'primary'} /><span className="w-12 text-right text-xs tabular-nums">{pct.toFixed(0)}%</span></div></td>
                      <td className="pr-3 text-right tabular-nums">{formatNumber(t.inserted)} / {formatNumber(t.planned)}</td>
                      <td className="pr-3 text-right tabular-nums">{t.retries}</td>
                      <td className="text-right tabular-nums">{t.errors}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>

      {job.warnings.length > 0 && (
        <Card><CardHeader><CardTitle>Warnings</CardTitle></CardHeader><CardContent><ul className="list-disc pl-5 text-sm text-warning">{job.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul></CardContent></Card>
      )}
      {job.errors.length > 0 && (
        <Card>
          <CardHeader><CardTitle>Errors &amp; retries</CardTitle></CardHeader>
          <CardContent>
            <ul className="max-h-64 space-y-1.5 overflow-y-auto text-xs">
              {[...job.errors].reverse().map((e, i) => (
                <li key={i} className="rounded-md bg-muted p-2">
                  <span className="text-muted-foreground">{new Date(e.time).toLocaleTimeString()}</span>{' '}
                  <Badge variant={e.fatal ? 'destructive' : 'warning'}>{e.fatal ? 'fatal' : `retry ${e.attempt}`}</Badge>{' '}
                  <span className="font-mono">{e.table}</span> — {e.message}
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
