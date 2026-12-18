import { useQuery } from '@tanstack/react-query';
import { Background, Controls, Handle, MarkerType, MiniMap, Position, ReactFlow, type Edge, type Node, type NodeProps } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { Check, Copy, Key, Link2 } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Badge, Button, Card, CardContent, CardHeader, CardTitle, Spinner } from '@/components/ui';
import { api } from '@/lib/api';
import { useStore } from '@/lib/store';
import type { Schema, Table } from '@/lib/types';
import { cn, formatBytes, formatNumber } from '@/lib/utils';

export function useDebounced<T>(value: T, ms = 400): T {
  const [v, setV] = useState(value);
  useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t); }, [value, ms]);
  return v;
}

// ---------------------------------------------------------------- Estimate
export function EstimatePanel({ schema, compact }: { schema: Schema | null; compact?: boolean }) {
  const debounced = useDebounced(schema, 350);
  const key = useMemo(() => (debounced ? JSON.stringify(debounced) : ''), [debounced]);
  const q = useQuery({ queryKey: ['estimate', key], queryFn: () => api.estimate(debounced!), enabled: !!debounced, placeholderData: (p) => p });
  if (!schema) return <p className="text-sm text-muted-foreground">Choose or design a schema to see estimates.</p>;
  const e = q.data;
  const rows: [string, number | undefined, string?][] = [
    ['Table data', e?.dataBytes], ['Index overhead', e?.indexBytes], ['JSON storage', e?.jsonBytes], ['BLOB (in database)', e?.blobBytes], ['Files on disk', e?.fileBytes],
  ];
  return (
    <div className="space-y-3 text-sm">
      {q.isFetching && <div className="flex items-center gap-2 text-xs text-muted-foreground"><Spinner className="h-3 w-3" />Recalculating…</div>}
      {e && (
        <>
          <div className="grid grid-cols-2 gap-2">
            <div className="rounded-md bg-accent p-3"><p className="text-xs text-accent-foreground/80">Estimated total</p><p className="text-lg font-semibold text-accent-foreground">{formatBytes(e.totalBytes)}</p></div>
            <div className="rounded-md bg-warning/15 p-3"><p className="text-xs text-warning">Recommended free disk</p><p className="text-lg font-semibold text-warning">{formatBytes(e.recommendedDiskBytes)}</p></div>
          </div>
          <dl className="space-y-1">
            {rows.map(([k, v]) => <div key={k} className="flex justify-between"><dt className="text-muted-foreground">{k}</dt><dd className="tabular-nums">{formatBytes(v)}</dd></div>)}
            <div className="flex justify-between border-t pt-1 font-medium"><dt>Database size</dt><dd className="tabular-nums">{formatBytes(e.databaseBytes)}</dd></div>
          </dl>
          {!compact && (
            <div className="max-h-56 overflow-auto rounded-md border">
              <table className="w-full text-xs">
                <thead className="bg-muted"><tr><th className="p-2 text-left">Table</th><th className="p-2 text-right">Rows</th><th className="p-2 text-right">Row size</th><th className="p-2 text-right">Total</th></tr></thead>
                <tbody>{e.tables.map((t) => <tr key={t.name} className="border-t"><td className="p-2 font-mono">{t.name}</td><td className="p-2 text-right tabular-nums">{formatNumber(t.rows)}</td><td className="p-2 text-right tabular-nums">{formatBytes(t.rowBytes)}</td><td className="p-2 text-right tabular-nums">{formatBytes(t.totalBytes)}</td></tr>)}</tbody>
              </table>
            </div>
          )}
          <p className="text-xs text-muted-foreground">Estimates assume InnoDB, ASCII-heavy values and ~89% page fill; actual size is shown during generation.</p>
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- SQL preview
export function SqlPreview({ schema, database }: { schema: Schema | null; database: string }) {
  const { ws } = useStore();
  const debounced = useDebounced(schema, 400);
  const q = useQuery({
    queryKey: ['sql', debounced ? JSON.stringify(debounced) : '', database, ws.engine, ws.charset, ws.collation],
    queryFn: () => api.schemaSql(debounced!, database || 'my_database', { charset: ws.charset, collation: ws.collation, engine: ws.engine }),
    enabled: !!debounced,
    placeholderData: (p) => p,
  });
  const [copied, setCopied] = useState(false);
  if (!schema) return <p className="text-sm text-muted-foreground">No schema yet.</p>;
  return (
    <div className="space-y-2">
      {q.data?.errors.length ? <ul className="rounded-md border border-destructive/40 bg-destructive/10 p-3 text-xs text-destructive">{q.data.errors.map((e, i) => <li key={i}>• {e}</li>)}</ul> : null}
      <div className="relative">
        <Button variant="outline" size="sm" className="absolute right-2 top-2" onClick={() => { void navigator.clipboard.writeText(q.data?.sql ?? ''); setCopied(true); setTimeout(() => setCopied(false), 1500); }}>
          {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}{copied ? 'Copied' : 'Copy'}
        </Button>
        <pre className="max-h-[520px] overflow-auto rounded-md border bg-muted/50 p-4 pr-24 text-xs leading-relaxed">{q.isLoading ? 'Generating…' : q.data?.sql}</pre>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- ER diagram
interface TableNodeData extends Record<string, unknown> { table: Table }

function TableNode({ data }: NodeProps<Node<TableNodeData>>) {
  const t = data.table;
  const fkCols = new Set(t.foreignKeys.map((f) => f.column));
  return (
    <div className="w-60 overflow-hidden rounded-lg border bg-card text-card-foreground shadow-md">
      <Handle type="target" position={Position.Left} className="!bg-primary" />
      <div className={cn('flex items-center justify-between px-3 py-2 text-sm font-semibold', t.junction ? 'bg-warning/20' : 'bg-primary/15')}>
        <span className="truncate">{t.name}</span>
        <span className="text-[10px] font-normal text-muted-foreground">{t.junction ? 'M:N · ' : ''}{formatNumber(t.rows)} rows</span>
      </div>
      <ul className="max-h-56 divide-y overflow-hidden text-xs">
        {t.columns.slice(0, 12).map((c) => (
          <li key={c.name} className="flex items-center gap-1.5 px-3 py-1">
            {c.primaryKey ? <Key className="h-3 w-3 text-warning" /> : fkCols.has(c.name) ? <Link2 className="h-3 w-3 text-primary" /> : <span className="w-3" />}
            <span className="flex-1 truncate font-mono">{c.name}</span>
            <span className="text-[10px] text-muted-foreground">{c.type}</span>
          </li>
        ))}
        {t.columns.length > 12 && <li className="px-3 py-1 text-[10px] text-muted-foreground">+ {t.columns.length - 12} more</li>}
      </ul>
      <Handle type="source" position={Position.Right} className="!bg-primary" />
    </div>
  );
}
const nodeTypes = { table: TableNode };

export function ERDiagram({ schema, height = 560 }: { schema: Schema; height?: number }) {
  const { nodes, edges } = useMemo(() => {
    const byName = new Map(schema.tables.map((t) => [t.name, t]));
    const depth = new Map<string, number>();
    const d = (t: Table, seen = new Set<string>()): number => {
      if (depth.has(t.name)) return depth.get(t.name)!;
      if (seen.has(t.name)) return 0;
      seen.add(t.name);
      const v = Math.max(-1, ...t.foreignKeys.filter((f) => f.refTable !== t.name).map((f) => (byName.has(f.refTable) ? d(byName.get(f.refTable)!, seen) : -1))) + 1;
      depth.set(t.name, v);
      return v;
    };
    schema.tables.forEach((t) => d(t));
    const colCount = new Map<number, number>();
    const nodes: Node<TableNodeData>[] = schema.tables.map((t) => {
      const lvl = depth.get(t.name) ?? 0;
      const i = colCount.get(lvl) ?? 0;
      colCount.set(lvl, i + 1);
      return { id: t.name, type: 'table', position: { x: lvl * 340, y: i * 330 }, data: { table: t } };
    });
    const edges: Edge[] = schema.tables.flatMap((t) => t.foreignKeys.filter((f) => byName.has(f.refTable)).map((f) => ({
      id: `${t.name}.${f.column}`, source: f.refTable, target: t.name, label: f.relation === 'one-to-one' ? '1 : 1' : t.junction ? 'M : N' : '1 : N',
      markerEnd: { type: MarkerType.ArrowClosed }, animated: t.junction, labelStyle: { fontSize: 10, fill: 'hsl(var(--foreground))' }, labelBgStyle: { fill: 'hsl(var(--card))' },
    })));
    return { nodes, edges };
  }, [schema]);
  return (
    <div style={{ height }} className="overflow-hidden rounded-lg border bg-background">
      <ReactFlow nodes={nodes} edges={edges} nodeTypes={nodeTypes} fitView minZoom={0.1} nodesConnectable={false} proOptions={{ hideAttribution: true }}>
        <Background gap={20} />
        <Controls showInteractive={false} />
        <MiniMap pannable zoomable nodeColor="hsl(var(--primary))" maskColor="hsl(var(--background) / 0.6)" />
      </ReactFlow>
    </div>
  );
}

export function SchemaSummary({ schema }: { schema: Schema }) {
  const total = schema.tables.reduce((s, t) => s + t.rows, 0);
  const fks = schema.tables.reduce((s, t) => s + t.foreignKeys.length, 0);
  const m2m = schema.tables.filter((t) => t.junction).length;
  return (
    <Card>
      <CardHeader><CardTitle>Schema summary</CardTitle></CardHeader>
      <CardContent className="flex flex-wrap gap-2 text-sm">
        <Badge variant="secondary">{schema.tables.length} tables</Badge>
        <Badge variant="secondary">{formatNumber(total)} rows</Badge>
        <Badge variant="secondary">{fks} foreign keys</Badge>
        <Badge variant="secondary">{m2m} many-to-many</Badge>
      </CardContent>
    </Card>
  );
}
