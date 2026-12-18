import { Link2, Plus, Search, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { EstimatePanel, ERDiagram, SchemaSummary, SqlPreview } from '@/components/SchemaViews';
import { RecordCountPicker, SchemaSource } from '@/components/SchemaSource';
import { TableEditor } from '@/components/TableEditor';
import { Button, Card, CardContent, CardHeader, CardTitle, Dialog, Empty, Field, Input, PageHeader, Select, Tabs, toast } from '@/components/ui';
import { api } from '@/lib/api';
import { useStore } from '@/lib/store';
import type { Schema, Table } from '@/lib/types';
import { cn, formatNumber } from '@/lib/utils';

export default function SchemaDesigner() {
  const { ws, patch } = useStore();
  const schema = ws.schema;
  const [tab, setTab] = useState('editor');
  const [selected, setSelected] = useState(0);
  const [filter, setFilter] = useState('');
  const [m2m, setM2m] = useState(false);
  const [showSource, setShowSource] = useState(!schema);

  useEffect(() => { if (schema && selected >= schema.tables.length) setSelected(Math.max(0, schema.tables.length - 1)); }, [schema, selected]);

  const setSchema = (s: Schema) => patch({ schema: s });
  const updateTable = (i: number, t: Table) => {
    if (!schema) return;
    const old = schema.tables[i];
    // keep references in other tables consistent when a table is renamed
    const tables = schema.tables.map((x, k) => k === i ? t : t.name !== old.name ? { ...x, foreignKeys: x.foreignKeys.map((f) => (f.refTable === old.name ? { ...f, refTable: t.name } : f)) } : x);
    setSchema({ tables });
  };
  const addTable = () => {
    if (!schema) return;
    let n = schema.tables.length + 1, name = `table_${n}`;
    while (schema.tables.some((t) => t.name === name)) name = `table_${++n}`;
    setSchema({ tables: [...schema.tables, { name, rows: 1000, indexes: [], foreignKeys: [], columns: [{ name: 'id', type: 'INT', unsigned: true, nullable: false, primaryKey: true, autoIncrement: true, unique: false, generator: 'integer' }, { name: 'name', type: 'VARCHAR', length: 100, nullable: false, primaryKey: false, autoIncrement: false, unique: false, generator: 'word' }] }] });
    setSelected(schema.tables.length);
  };
  const removeTable = (i: number) => {
    if (!schema) return;
    const name = schema.tables[i].name;
    if (!confirm(`Delete table ${name}? Foreign keys pointing to it are removed too.`)) return;
    setSchema({ tables: schema.tables.filter((_, k) => k !== i).map((t) => ({ ...t, foreignKeys: t.foreignKeys.filter((f) => f.refTable !== name) })) });
  };

  if (!schema) {
    return (<><PageHeader title="Schema Designer" description="Design tables, columns, keys and relationships." /><SchemaSource onApplied={() => setShowSource(false)} /></>);
  }

  const visible = schema.tables.map((t, i) => ({ t, i })).filter(({ t }) => t.name.toLowerCase().includes(filter.toLowerCase()));
  const current = schema.tables[selected];

  return (
    <>
      <PageHeader title="Schema Designer" description={`${schema.tables.length} tables · ${formatNumber(schema.tables.reduce((s, t) => s + t.rows, 0))} records`}
        actions={<><Button variant="outline" onClick={() => setShowSource(!showSource)}>{showSource ? 'Hide schema source' : 'Change schema source'}</Button><Button variant="outline" onClick={() => setM2m(true)}><Link2 className="h-4 w-4" />Add many-to-many</Button><Button onClick={addTable}><Plus className="h-4 w-4" />Add table</Button></>} />
      {showSource && <div className="mb-6"><SchemaSource onApplied={() => setShowSource(false)} /></div>}

      <div className="grid gap-6 xl:grid-cols-[1fr_340px]">
        <div className="min-w-0 space-y-4">
          <Tabs value={tab} onChange={setTab} tabs={[{ id: 'editor', label: 'Tables' }, { id: 'er', label: 'ER diagram' }, { id: 'sql', label: 'SQL preview' }]} />
          {tab === 'editor' && (
            <div className="grid gap-4 lg:grid-cols-[240px_1fr]">
              <Card className="h-fit">
                <CardContent className="space-y-2 p-3">
                  <div className="relative"><Search className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-muted-foreground" /><Input className="h-8 pl-8 text-xs" placeholder="Filter tables" value={filter} onChange={(e) => setFilter(e.target.value)} /></div>
                  <ul className="max-h-[560px] space-y-0.5 overflow-y-auto">
                    {visible.map(({ t, i }) => (
                      <li key={i} className="group flex items-center">
                        <button onClick={() => setSelected(i)} className={cn('flex-1 truncate rounded-md px-2 py-1.5 text-left text-sm', selected === i ? 'bg-accent font-medium text-accent-foreground' : 'hover:bg-secondary')}>
                          {t.name}<span className="ml-2 text-[10px] text-muted-foreground">{formatNumber(t.rows)}</span>
                        </button>
                        <button onClick={() => removeTable(i)} className="invisible p-1 text-muted-foreground hover:text-destructive group-hover:visible" aria-label={`Delete ${t.name}`}><Trash2 className="h-3.5 w-3.5" /></button>
                      </li>
                    ))}
                  </ul>
                </CardContent>
              </Card>
              <Card><CardContent className="p-5">{current ? <TableEditor key={selected} table={current} schema={schema} onChange={(t) => updateTable(selected, t)} /> : <Empty title="No tables" />}</CardContent></Card>
            </div>
          )}
          {tab === 'er' && <ERDiagram schema={schema} />}
          {tab === 'sql' && <SqlPreview schema={schema} database={ws.database} />}
        </div>

        <div className="space-y-4">
          <SchemaSummary schema={schema} />
          <Card>
            <CardHeader><CardTitle>Total records</CardTitle></CardHeader>
            <CardContent className="space-y-2">
              <RecordCountPicker value={schema.tables.reduce((s, t) => s + t.rows, 0)} onChange={async (n) => { try { setSchema(await api.scale(schema, n)); } catch (e) { toast.error((e as Error).message); } }} />
              <p className="text-xs text-muted-foreground">Rescales every table proportionally. Edit a table to set its own count.</p>
            </CardContent>
          </Card>
          <Card><CardHeader><CardTitle>Storage estimate</CardTitle></CardHeader><CardContent><EstimatePanel schema={schema} compact /></CardContent></Card>
        </div>
      </div>

      <ManyToMany open={m2m} onClose={() => setM2m(false)} schema={schema} onCreate={(t) => { setSchema({ tables: [...schema.tables, t] }); setSelected(schema.tables.length); setM2m(false); }} />
    </>
  );
}

function ManyToMany({ open, onClose, schema, onCreate }: { open: boolean; onClose: () => void; schema: Schema; onCreate: (t: Table) => void }) {
  const [a, setA] = useState(''), [b, setB] = useState('');
  const names = schema.tables.map((t) => t.name);
  const A = a || names[0], B = b || names[1] || names[0];
  const pk = (n: string) => schema.tables.find((t) => t.name === n)?.columns.find((c) => c.primaryKey)?.name ?? 'id';
  const create = () => {
    const s = (n: string) => n.replace(/s$/, '');
    const ca = `${s(A)}_id`, cb = A === B ? `${s(B)}_id_2` : `${s(B)}_id`;
    let name = `${A}_${B}`, k = 2;
    while (names.includes(name)) name = `${A}_${B}_${k++}`;
    const ra = schema.tables.find((t) => t.name === A)!.rows, rb = schema.tables.find((t) => t.name === B)!.rows;
    const col = (n: string) => ({ name: n, type: 'INT', unsigned: true, nullable: false, primaryKey: false, autoIncrement: false, unique: false, generator: 'integer' });
    onCreate({
      name, rows: Math.min(Math.max(ra, rb) * 2, ra * rb), junction: true, indexes: [],
      columns: [{ name: 'id', type: 'INT', unsigned: true, nullable: false, primaryKey: true, autoIncrement: true, unique: false, generator: 'integer' }, col(ca), col(cb)],
      foreignKeys: [{ column: ca, refTable: A, refColumn: pk(A), onDelete: 'CASCADE', relation: 'one-to-many' }, { column: cb, refTable: B, refColumn: pk(B), onDelete: 'CASCADE', relation: 'one-to-many' }],
    });
  };
  return (
    <Dialog open={open} onClose={onClose} title="Add many-to-many relationship" description="Creates a link table whose (A, B) pairs are always unique."
      footer={<><Button variant="outline" onClick={onClose}>Cancel</Button><Button onClick={create} disabled={names.length < 1}>Create link table</Button></>}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Table A"><Select value={A} onChange={(e) => setA(e.target.value)}>{names.map((n) => <option key={n}>{n}</option>)}</Select></Field>
        <Field label="Table B"><Select value={B} onChange={(e) => setB(e.target.value)}>{names.map((n) => <option key={n}>{n}</option>)}</Select></Field>
      </div>
    </Dialog>
  );
}
