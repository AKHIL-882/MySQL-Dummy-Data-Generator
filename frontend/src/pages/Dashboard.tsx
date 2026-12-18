import { useQuery } from '@tanstack/react-query';
import { Activity, CheckCircle2, Database, Plug, Rows3, Sparkles } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { isActive, statusVariant } from '@/components/JobMonitor';
import { Badge, Button, Card, CardContent, CardHeader, CardTitle, Empty, PageHeader, Progress, Stat } from '@/components/ui';
import { api } from '@/lib/api';
import { formatBytes, formatCompact, formatNumber, timeAgo } from '@/lib/utils';

export default function Dashboard() {
  const jobs = useQuery({ queryKey: ['jobs'], queryFn: api.jobs });
  const conns = useQuery({ queryKey: ['connections'], queryFn: api.connections });
  const all = jobs.data ?? [];
  const active = all.filter((j) => isActive(j.status));
  const rows = all.reduce((s, j) => s + j.totalInserted, 0);
  const done = all.filter((j) => j.status === 'completed').length;
  const chart = all.filter((j) => j.totalInserted > 0).slice(0, 10).reverse().map((j) => ({ name: j.database, rows: j.totalInserted }));

  return (
    <>
      <PageHeader title="Dashboard" description="Overview of your connections and data generation jobs."
        actions={<Link to="/generator"><Button><Sparkles className="h-4 w-4" />New generation</Button></Link>} />
      <div className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Connections" value={conns.data?.length ?? '—'} sub={`${conns.data?.filter((c) => c.lastStatus?.ok).length ?? 0} reachable`} icon={<Plug className="h-4 w-4" />} />
        <Stat label="Active jobs" value={active.length} icon={<Activity className="h-4 w-4" />} />
        <Stat label="Completed jobs" value={done} sub={`${all.length} total`} icon={<CheckCircle2 className="h-4 w-4" />} />
        <Stat label="Rows generated" value={formatCompact(rows)} sub={formatNumber(rows)} icon={<Rows3 className="h-4 w-4" />} />
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader><CardTitle>Active generation</CardTitle></CardHeader>
          <CardContent className="space-y-4">
            {active.length === 0 ? <Empty icon={<Database className="h-7 w-7" />} title="Nothing running">Start a new generation to see live progress here.</Empty> : active.map((j) => (
              <Link key={j.id} to={`/history/${j.id}`} className="block rounded-md border p-3 hover:bg-secondary">
                <div className="mb-2 flex items-center justify-between"><span className="font-medium">{j.database}</span><Badge variant={statusVariant(j.status)}>{j.status}</Badge></div>
                <Progress value={j.percent} />
                <p className="mt-1.5 text-xs text-muted-foreground tabular-nums">{formatNumber(j.totalInserted)} / {formatNumber(j.totalPlanned)} · {formatNumber(j.rps)} rows/s</p>
              </Link>
            ))}
          </CardContent>
        </Card>

        <Card>
          <CardHeader><CardTitle>Rows per recent job</CardTitle></CardHeader>
          <CardContent className="h-64">
            {chart.length === 0 ? <p className="text-sm text-muted-foreground">No data yet.</p> : (
              <ResponsiveContainer>
                <BarChart data={chart}>
                  <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
                  <XAxis dataKey="name" stroke="hsl(var(--muted-foreground))" fontSize={11} />
                  <YAxis tickFormatter={formatCompact} stroke="hsl(var(--muted-foreground))" fontSize={11} width={45} />
                  <Tooltip contentStyle={{ background: 'hsl(var(--card))', border: '1px solid hsl(var(--border))', borderRadius: 8 }} formatter={(v: number) => formatNumber(v)} />
                  <Bar dataKey="rows" fill="hsl(var(--primary))" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            )}
          </CardContent>
        </Card>

        <Card className="lg:col-span-2">
          <CardHeader><CardTitle>Recent jobs</CardTitle></CardHeader>
          <CardContent>
            {all.length === 0 ? <p className="text-sm text-muted-foreground">No jobs yet.</p> : (
              <table className="w-full text-sm">
                <thead><tr className="border-b text-left text-xs text-muted-foreground"><th className="py-2">Database</th><th>Status</th><th className="text-right">Rows</th><th className="text-right">Size</th><th className="text-right">Started</th></tr></thead>
                <tbody>
                  {all.slice(0, 6).map((j) => (
                    <tr key={j.id} className="border-b last:border-0">
                      <td className="py-2"><Link className="font-medium hover:underline" to={`/history/${j.id}`}>{j.database}</Link><span className="ml-2 text-xs text-muted-foreground">{j.connectionName}</span></td>
                      <td><Badge variant={statusVariant(j.status)}>{j.status}</Badge></td>
                      <td className="text-right tabular-nums">{formatNumber(j.totalInserted)}</td>
                      <td className="text-right tabular-nums">{formatBytes(j.dbSizeBytes)}</td>
                      <td className="text-right text-muted-foreground">{timeAgo(j.createdAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </CardContent>
        </Card>
      </div>
    </>
  );
}
