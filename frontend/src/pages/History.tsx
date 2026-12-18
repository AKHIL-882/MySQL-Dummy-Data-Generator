import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Trash2 } from 'lucide-react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { DatabaseTools } from '@/components/DatabaseTools';
import { isActive, JobMonitor, statusVariant } from '@/components/JobMonitor';
import { Badge, Button, Card, CardContent, Empty, PageHeader, Progress, toast } from '@/components/ui';
import { api } from '@/lib/api';
import { formatBytes, formatDuration, formatNumber, timeAgo } from '@/lib/utils';

export default function HistoryPage() {
  const { id } = useParams();
  return id ? <Detail id={id} /> : <List />;
}

function List() {
  const qc = useQueryClient();
  const jobs = useQuery({ queryKey: ['jobs'], queryFn: api.jobs });
  const del = useMutation({
    mutationFn: (id: string) => api.deleteJob(id),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['jobs'] }),
    onError: (e: Error) => toast.error(e.message),
  });
  return (
    <>
      <PageHeader title="Generation History" description="Every generation job, with its configuration and results." />
      {!jobs.data?.length ? <Empty title="No generation jobs yet">Jobs appear here once you start one from the Database Generator.</Empty> : (
        <Card><CardContent className="overflow-x-auto p-0">
          <table className="w-full text-sm">
            <thead><tr className="border-b text-left text-xs text-muted-foreground"><th className="p-3">Database</th><th>Connection</th><th>Status</th><th className="w-40">Progress</th><th className="text-right">Rows</th><th className="text-right">Size</th><th className="text-right">Duration</th><th className="text-right">Created</th><th className="p-3" /></tr></thead>
            <tbody>
              {jobs.data.map((j) => (
                <tr key={j.id} className="border-b last:border-0 hover:bg-secondary/50">
                  <td className="p-3"><Link to={`/history/${j.id}`} className="font-medium hover:underline">{j.database}</Link><div className="font-mono text-[10px] text-muted-foreground">{j.id} · seed {j.seed}</div></td>
                  <td>{j.connectionName}</td>
                  <td><Badge variant={statusVariant(j.status)}>{j.status}</Badge></td>
                  <td><Progress value={j.percent} tone={j.status === 'failed' ? 'destructive' : j.status === 'completed' ? 'success' : 'primary'} /></td>
                  <td className="text-right tabular-nums">{formatNumber(j.totalInserted)} / {formatNumber(j.totalPlanned)}</td>
                  <td className="text-right tabular-nums">{formatBytes(j.dbSizeBytes)}</td>
                  <td className="text-right tabular-nums">{j.startedAt ? formatDuration(((j.finishedAt ? +new Date(j.finishedAt) : Date.now()) - +new Date(j.startedAt)) / 1000) : '—'}</td>
                  <td className="text-right text-muted-foreground">{timeAgo(j.createdAt)}</td>
                  <td className="p-3 text-right"><Button variant="ghost" size="icon" disabled={isActive(j.status)} aria-label="Delete job" onClick={() => confirm('Remove this job from history? Generated data is not touched.') && del.mutate(j.id)}><Trash2 className="h-3.5 w-3.5" /></Button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </CardContent></Card>
      )}
    </>
  );
}

function Detail({ id }: { id: string }) {
  const nav = useNavigate();
  const job = useQuery({ queryKey: ['job', id], queryFn: () => api.job(id) });
  return (
    <>
      <PageHeader title={`Job ${id}`} description={job.data ? `${job.data.database} on ${job.data.connectionName} · created ${new Date(job.data.createdAt).toLocaleString()}` : undefined}
        actions={<Button variant="outline" onClick={() => nav('/history')}><ArrowLeft className="h-4 w-4" />All jobs</Button>} />
      {job.isError ? <Empty title="Job not found" /> : (
        <div className="space-y-6">
          <JobMonitor jobId={id} />
          {job.data && !isActive(job.data.status) && <DatabaseTools connectionId={job.data.connectionId} database={job.data.database} />}
        </div>
      )}
    </>
  );
}
