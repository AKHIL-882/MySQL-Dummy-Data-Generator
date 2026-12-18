import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, Eraser, Eye, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Button, Card, CardContent, CardHeader, CardTitle, Dialog, Empty, Spinner, toast } from '@/components/ui';
import { api } from '@/lib/api';
import { formatBytes, formatNumber } from '@/lib/utils';

/** Table list for a database with data preview, export and cleanup actions. */
export function DatabaseTools({ connectionId, database }: { connectionId: string; database: string }) {
  const qc = useQueryClient();
  const key = ['tables', connectionId, database];
  const tables = useQuery({ queryKey: key, queryFn: () => api.tables(connectionId, database), enabled: !!connectionId && !!database, retry: 0 });
  const [previewTable, setPreviewTable] = useState<string | null>(null);

  const cleanup = useMutation({
    mutationFn: (v: { mode: 'truncate' | 'drop'; tables?: string[] }) => api.cleanup(connectionId, database, v.mode, v.tables),
    onSuccess: (r) => { toast.success(`${r.affected.length} table(s) cleaned`); void qc.invalidateQueries({ queryKey: key }); },
    onError: (e: Error) => toast.error(e.message),
  });
  const ask = (msg: string, fn: () => void) => { if (confirm(msg)) fn(); };

  if (!database) return null;
  return (
    <Card>
      <CardHeader className="flex-row items-center justify-between">
        <CardTitle>Tables in “{database}”</CardTitle>
        <div className="flex flex-wrap gap-2">
          <a href={api.exportUrl(connectionId, database, true)} download><Button variant="outline" size="sm"><Download className="h-3.5 w-3.5" />Export SQL dump</Button></a>
          <a href={api.exportUrl(connectionId, database, false)} download><Button variant="outline" size="sm"><Download className="h-3.5 w-3.5" />Schema only</Button></a>
          <Button variant="outline" size="sm" disabled={!tables.data?.length} loading={cleanup.isPending}
            onClick={() => ask(`Delete ALL rows from every table in ${database}? This cannot be undone.`, () => cleanup.mutate({ mode: 'truncate' }))}><Eraser className="h-3.5 w-3.5" />Truncate all</Button>
          <Button variant="destructive" size="sm" disabled={!tables.data?.length} loading={cleanup.isPending}
            onClick={() => ask(`DROP every table in ${database}? This cannot be undone.`, () => cleanup.mutate({ mode: 'drop' }))}><Trash2 className="h-3.5 w-3.5" />Drop all</Button>
        </div>
      </CardHeader>
      <CardContent>
        {tables.isLoading ? <Spinner /> : tables.isError ? <p className="text-sm text-destructive">{(tables.error as Error).message}</p> : !tables.data?.length ? (
          <Empty title="No tables yet">The database is empty or doesn't exist yet.</Empty>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead><tr className="border-b text-left text-xs text-muted-foreground"><th className="py-2">Table</th><th className="text-right">Rows (approx.)</th><th className="text-right">Data</th><th className="text-right">Indexes</th><th /></tr></thead>
              <tbody>
                {tables.data.map((t) => (
                  <tr key={t.name} className="border-b last:border-0">
                    <td className="py-2 font-mono text-xs">{t.name}</td>
                    <td className="text-right tabular-nums">{formatNumber(t.rows)}</td>
                    <td className="text-right tabular-nums">{formatBytes(t.dataBytes)}</td>
                    <td className="text-right tabular-nums">{formatBytes(t.indexBytes)}</td>
                    <td className="space-x-1 py-1 text-right">
                      <Button variant="ghost" size="sm" onClick={() => setPreviewTable(t.name)}><Eye className="h-3.5 w-3.5" />Preview</Button>
                      <Button variant="ghost" size="sm" onClick={() => ask(`Truncate ${t.name}?`, () => cleanup.mutate({ mode: 'truncate', tables: [t.name] }))}><Eraser className="h-3.5 w-3.5" /></Button>
                      <Button variant="ghost" size="sm" onClick={() => ask(`Drop ${t.name}?`, () => cleanup.mutate({ mode: 'drop', tables: [t.name] }))}><Trash2 className="h-3.5 w-3.5 text-destructive" /></Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </CardContent>
      {previewTable && <PreviewDialog connectionId={connectionId} database={database} table={previewTable} onClose={() => setPreviewTable(null)} />}
    </Card>
  );
}

function PreviewDialog({ connectionId, database, table, onClose }: { connectionId: string; database: string; table: string; onClose: () => void }) {
  const [offset, setOffset] = useState(0);
  const limit = 25;
  const q = useQuery({ queryKey: ['preview', connectionId, database, table, offset], queryFn: () => api.preview(connectionId, database, table, limit, offset), placeholderData: (p) => p });
  const d = q.data;
  return (
    <Dialog open onClose={onClose} wide title={`${database}.${table}`} description={d ? `≈ ${formatNumber(d.approxTotal)} rows · showing ${offset + 1}–${offset + d.rows.length}` : undefined}
      footer={<><Button variant="outline" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - limit))}>Previous</Button><Button variant="outline" disabled={!d || d.rows.length < limit} onClick={() => setOffset(offset + limit)}>Next</Button></>}>
      {q.isLoading ? <Spinner /> : q.isError ? <p className="text-destructive">{(q.error as Error).message}</p> : d && (
        <div className="max-h-[60vh] overflow-auto rounded-md border">
          <table className="w-full text-xs">
            <thead className="sticky top-0 bg-muted"><tr>{d.columns.map((c) => <th key={c} className="whitespace-nowrap px-3 py-2 text-left font-medium">{c}</th>)}</tr></thead>
            <tbody>
              {d.rows.map((r, i) => (
                <tr key={i} className="border-t">{d.columns.map((c) => <td key={c} className="max-w-[260px] truncate whitespace-nowrap px-3 py-1.5 font-mono" title={String(r[c] ?? '')}>{r[c] === null ? <span className="text-muted-foreground">NULL</span> : String(r[c])}</td>)}</tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Dialog>
  );
}
