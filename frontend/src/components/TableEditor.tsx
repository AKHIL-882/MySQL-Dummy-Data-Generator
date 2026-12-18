import { useQuery } from '@tanstack/react-query';
import { ChevronDown, ChevronRight, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Button, Input, Select, Switch } from '@/components/ui';
import { api } from '@/lib/api';
import type { Column, ForeignKey, IndexDef, Schema, Table } from '@/lib/types';
import { cn } from '@/lib/utils';

const INT_TYPES = ['TINYINT', 'SMALLINT', 'INT', 'BIGINT'];
const NUMERIC = [...INT_TYPES, 'DECIMAL', 'FLOAT', 'DOUBLE'];

const mini = 'h-8 text-xs';

export function newColumn(name: string): Column {
  return { name, type: 'VARCHAR', length: 100, nullable: true, primaryKey: false, autoIncrement: false, unique: false, generator: 'word' };
}

export function TableEditor({ table, schema, onChange }: { table: Table; schema: Schema; onChange: (t: Table) => void }) {
  const meta = useQuery({ queryKey: ['meta'], queryFn: api.meta, staleTime: Infinity });
  const gens = meta.data?.generators ?? [];
  const types = meta.data?.columnTypes ?? [];
  const [open, setOpen] = useState<Record<number, boolean>>({});
  const upd = (patch: Partial<Table>) => onChange({ ...table, ...patch });
  const updCol = (i: number, patch: Partial<Column>) => upd({ columns: table.columns.map((c, k) => (k === i ? { ...c, ...patch } : c)) });
  const grouped = [...new Set(gens.map((g) => g.category))];
  const fkCols = new Set(table.foreignKeys.map((f) => f.column));

  const setType = (i: number, type: string) => {
    const c = table.columns[i];
    const patch: Partial<Column> = { type };
    if (['VARCHAR', 'CHAR'].includes(type)) patch.length = c.length ?? 100;
    if (type === 'DECIMAL') { patch.precision = c.precision ?? 10; patch.scale = c.scale ?? 2; }
    if (type === 'ENUM') patch.enumValues = c.enumValues?.length ? c.enumValues : ['a', 'b', 'c'];
    if (type.includes('BLOB')) patch.storage = c.storage ?? 'database';
    // keep the generator compatible with the new type
    const match = gens.find((g) => g.id === c.generator && (g.sqlType === type || (NUMERIC.includes(g.sqlType) && NUMERIC.includes(type))));
    if (!match) patch.generator = 'auto';
    updCol(i, patch);
  };

  const updFk = (i: number, patch: Partial<ForeignKey>) => upd({ foreignKeys: table.foreignKeys.map((f, k) => (k === i ? { ...f, ...patch } : f)) });
  const updIdx = (i: number, patch: Partial<IndexDef>) => upd({ indexes: table.indexes.map((f, k) => (k === i ? { ...f, ...patch } : f)) });

  return (
    <div className="space-y-6">
      <div className="grid gap-3 sm:grid-cols-3">
        <label className="space-y-1.5 text-xs font-medium text-muted-foreground">Table name
          <Input value={table.name} onChange={(e) => upd({ name: e.target.value.replace(/[^A-Za-z0-9_$]/g, '') })} />
        </label>
        <label className="space-y-1.5 text-xs font-medium text-muted-foreground">Records to generate
          <Input type="number" min={0} value={table.rows} onChange={(e) => upd({ rows: Math.max(0, Math.floor(Number(e.target.value) || 0)) })} />
        </label>
        <div className="flex items-end pb-1"><Switch checked={!!table.junction} onChange={(v) => upd({ junction: v || undefined })} label="Many-to-many link table" /></div>
      </div>

      <section>
        <div className="mb-2 flex items-center justify-between">
          <h4 className="text-sm font-semibold">Columns</h4>
          <Button size="sm" variant="outline" onClick={() => upd({ columns: [...table.columns, newColumn(`column_${table.columns.length + 1}`)] })}><Plus className="h-3.5 w-3.5" />Add column</Button>
        </div>
        <div className="overflow-x-auto rounded-md border">
          <table className="w-full min-w-[860px] text-sm">
            <thead className="bg-muted text-xs text-muted-foreground">
              <tr><th className="w-8" /><th className="p-2 text-left">Name</th><th className="p-2 text-left">Type</th><th className="p-2 text-left">Len / precision</th><th className="p-2 text-left">Generator</th><th className="p-2">PK</th><th className="p-2">AI</th><th className="p-2">Null</th><th className="p-2">Unique</th><th className="w-8" /></tr>
            </thead>
            <tbody>
              {table.columns.map((c, i) => (
                <ColumnRows key={i} {...{ c, i, gens, grouped, types, open: !!open[i], isFk: fkCols.has(c.name) }}
                  toggle={() => setOpen({ ...open, [i]: !open[i] })}
                  onName={(name) => {
                    const renamed = { foreignKeys: table.foreignKeys.map((f) => (f.column === c.name ? { ...f, column: name } : f)), indexes: table.indexes.map((x) => ({ ...x, columns: x.columns.map((cc) => (cc === c.name ? name : cc)) })) };
                    onChange({ ...table, ...renamed, columns: table.columns.map((x, k) => (k === i ? { ...x, name } : x)) });
                  }}
                  onType={(t) => setType(i, t)} onChange={(p) => updCol(i, p)}
                  onRemove={() => upd({ columns: table.columns.filter((_, k) => k !== i), foreignKeys: table.foreignKeys.filter((f) => f.column !== c.name), indexes: table.indexes.filter((x) => !x.columns.includes(c.name)) })} />
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section>
        <div className="mb-2 flex items-center justify-between">
          <h4 className="text-sm font-semibold">Foreign keys &amp; relationships</h4>
          <Button size="sm" variant="outline" disabled={!schema.tables.length}
            onClick={() => {
              const ref = schema.tables[0];
              const col = table.columns.find((c) => !c.primaryKey && !fkCols.has(c.name) && INT_TYPES.includes(c.type));
              if (!col) { alert('Add an integer column first, then reference it.'); return; }
              upd({ foreignKeys: [...table.foreignKeys, { column: col.name, refTable: ref.name, refColumn: ref.columns.find((c) => c.primaryKey)?.name ?? ref.columns[0].name, onDelete: 'CASCADE', relation: 'one-to-many' }] });
            }}><Plus className="h-3.5 w-3.5" />Add foreign key</Button>
        </div>
        {table.foreignKeys.length === 0 ? <p className="text-sm text-muted-foreground">No foreign keys.</p> : (
          <div className="space-y-2">
            {table.foreignKeys.map((f, i) => {
              const ref = schema.tables.find((t) => t.name === f.refTable);
              return (
                <div key={i} className="grid items-center gap-2 rounded-md border p-2 sm:grid-cols-[1fr_1fr_1fr_1fr_1fr_auto]">
                  <Select className={mini} value={f.column} onChange={(e) => updFk(i, { column: e.target.value })}>{table.columns.map((c) => <option key={c.name}>{c.name}</option>)}</Select>
                  <Select className={mini} value={f.refTable} onChange={(e) => { const t = schema.tables.find((x) => x.name === e.target.value)!; updFk(i, { refTable: t.name, refColumn: t.columns.find((c) => c.primaryKey)?.name ?? t.columns[0].name }); }}>{schema.tables.map((t) => <option key={t.name}>{t.name}</option>)}</Select>
                  <Select className={mini} value={f.refColumn} onChange={(e) => updFk(i, { refColumn: e.target.value })}>{(ref?.columns ?? []).map((c) => <option key={c.name}>{c.name}</option>)}</Select>
                  <Select className={mini} value={f.relation} onChange={(e) => updFk(i, { relation: e.target.value as ForeignKey['relation'] })}><option value="one-to-many">one-to-many</option><option value="one-to-one">one-to-one</option></Select>
                  <Select className={mini} value={f.onDelete} onChange={(e) => updFk(i, { onDelete: e.target.value as ForeignKey['onDelete'] })}>{['CASCADE', 'SET NULL', 'RESTRICT', 'NO ACTION'].map((o) => <option key={o}>{o}</option>)}</Select>
                  <Button variant="ghost" size="icon" onClick={() => upd({ foreignKeys: table.foreignKeys.filter((_, k) => k !== i) })}><Trash2 className="h-3.5 w-3.5" /></Button>
                </div>
              );
            })}
          </div>
        )}
      </section>

      <section>
        <div className="mb-2 flex items-center justify-between">
          <h4 className="text-sm font-semibold">Indexes</h4>
          <Button size="sm" variant="outline" onClick={() => upd({ indexes: [...table.indexes, { name: `idx_${table.name}_${table.indexes.length + 1}`, columns: [table.columns[0].name], unique: false }] })}><Plus className="h-3.5 w-3.5" />Add index</Button>
        </div>
        {table.indexes.length === 0 ? <p className="text-sm text-muted-foreground">No secondary indexes (indexes for foreign keys are added automatically).</p> : (
          <div className="space-y-2">
            {table.indexes.map((x, i) => (
              <div key={i} className="grid items-center gap-2 rounded-md border p-2 sm:grid-cols-[1fr_2fr_auto_auto]">
                <Input className={mini} value={x.name} onChange={(e) => updIdx(i, { name: e.target.value.replace(/[^A-Za-z0-9_$]/g, '') })} />
                <Input className={mini} value={x.columns.join(', ')} placeholder="col_a, col_b" onChange={(e) => updIdx(i, { columns: e.target.value.split(',').map((s) => s.trim()).filter(Boolean) })} />
                <Switch checked={x.unique} onChange={(v) => updIdx(i, { unique: v })} label="Unique" />
                <Button variant="ghost" size="icon" onClick={() => upd({ indexes: table.indexes.filter((_, k) => k !== i) })}><Trash2 className="h-3.5 w-3.5" /></Button>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

function ColumnRows(p: {
  c: Column; i: number; gens: { id: string; label: string; category: string; sqlType: string }[]; grouped: string[]; types: string[]; open: boolean; isFk: boolean;
  toggle: () => void; onName: (n: string) => void; onType: (t: string) => void; onChange: (patch: Partial<Column>) => void; onRemove: () => void;
}) {
  const { c } = p;
  const isNum = NUMERIC.includes(c.type);
  const isBlob = c.type.includes('BLOB');
  const sized = isBlob || c.type === 'JSON' || c.type === 'LONGTEXT';
  const flag = (k: 'primaryKey' | 'autoIncrement' | 'nullable' | 'unique') => (
    <td className="p-2 text-center"><input type="checkbox" className="h-4 w-4 accent-[hsl(var(--primary))]" checked={c[k]} aria-label={k}
      onChange={(e) => p.onChange(k === 'primaryKey' && e.target.checked ? { primaryKey: true, nullable: false } : { [k]: e.target.checked })} /></td>
  );
  return (
    <>
      <tr className="border-t">
        <td className="pl-2"><button onClick={p.toggle} className="text-muted-foreground hover:text-foreground" aria-label="Column options">{p.open ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}</button></td>
        <td className="p-1.5"><Input className={mini} value={c.name} onChange={(e) => p.onName(e.target.value.replace(/[^A-Za-z0-9_$]/g, ''))} /></td>
        <td className="p-1.5"><Select className={mini} value={c.type} onChange={(e) => p.onType(e.target.value)}>{p.types.map((t) => <option key={t}>{t}</option>)}</Select></td>
        <td className="p-1.5">
          {['VARCHAR', 'CHAR'].includes(c.type) ? <Input className={cn(mini, 'w-20')} type="number" value={c.length ?? ''} onChange={(e) => p.onChange({ length: Number(e.target.value) || undefined })} />
            : c.type === 'DECIMAL' ? <div className="flex gap-1"><Input className={cn(mini, 'w-14')} type="number" value={c.precision ?? 10} onChange={(e) => p.onChange({ precision: Number(e.target.value) })} /><Input className={cn(mini, 'w-14')} type="number" value={c.scale ?? 2} onChange={(e) => p.onChange({ scale: Number(e.target.value) })} /></div>
              : <span className="text-xs text-muted-foreground">—</span>}
        </td>
        <td className="p-1.5">
          {p.isFk ? <span className="text-xs text-muted-foreground">foreign key</span> : c.primaryKey ? <span className="text-xs text-muted-foreground">primary key</span> : (
            <Select className={mini} value={c.generator ?? 'auto'} onChange={(e) => p.onChange({ generator: e.target.value })}>
              <option value="auto">Auto-detect</option>
              {p.grouped.map((g) => <optgroup key={g} label={g}>{p.gens.filter((x) => x.category === g).map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}</optgroup>)}
            </Select>
          )}
        </td>
        {flag('primaryKey')}{flag('autoIncrement')}{flag('nullable')}{flag('unique')}
        <td className="pr-2"><Button variant="ghost" size="icon" onClick={p.onRemove} aria-label="Remove column"><Trash2 className="h-3.5 w-3.5" /></Button></td>
      </tr>
      {p.open && (
        <tr className="border-t bg-muted/30">
          <td colSpan={10} className="p-3">
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <label className="space-y-1 text-xs text-muted-foreground">Distribution
                <Select className={mini} value={c.distribution ?? 'uniform'} onChange={(e) => p.onChange({ distribution: e.target.value as Column['distribution'] })}><option value="uniform">Uniform</option><option value="normal">Normal (bell curve)</option><option value="skewed">Skewed (long tail)</option></Select></label>
              {c.nullable && <label className="space-y-1 text-xs text-muted-foreground">NULL rate (0–1)<Input className={mini} type="number" step="0.05" min={0} max={1} value={c.nullRate ?? 0.05} onChange={(e) => p.onChange({ nullRate: Number(e.target.value) })} /></label>}
              {!sized && <label className="space-y-1 text-xs text-muted-foreground">Min / offset<Input className={mini} type="number" value={c.min ?? ''} placeholder={isNum ? 'e.g. 0' : 'days ago (dates)'} onChange={(e) => p.onChange({ min: e.target.value === '' ? undefined : Number(e.target.value) })} /></label>}
              {!sized && <label className="space-y-1 text-xs text-muted-foreground">Max<Input className={mini} type="number" value={c.max ?? ''} onChange={(e) => p.onChange({ max: e.target.value === '' ? undefined : Number(e.target.value) })} /></label>}
              {sized && <label className="space-y-1 text-xs text-muted-foreground">Min size (bytes)<Input className={mini} type="number" value={c.sizeMin ?? ''} onChange={(e) => p.onChange({ sizeMin: e.target.value === '' ? undefined : Number(e.target.value) })} /></label>}
              {sized && <label className="space-y-1 text-xs text-muted-foreground">Max size (bytes)<Input className={mini} type="number" value={c.sizeMax ?? ''} onChange={(e) => p.onChange({ sizeMax: e.target.value === '' ? undefined : Number(e.target.value) })} /></label>}
              {isBlob && <label className="space-y-1 text-xs text-muted-foreground">Storage location
                <Select className={mini} value={c.storage ?? 'database'} onChange={(e) => p.onChange({ storage: e.target.value as Column['storage'] })}><option value="database">In database (BLOB)</option><option value="filesystem">Files on disk (path in column)</option></Select></label>}
              {(c.type === 'ENUM' || c.generator === 'choice') && <label className="space-y-1 text-xs text-muted-foreground sm:col-span-2">Values (comma separated)
                <Input className={mini} value={(c.enumValues ?? []).join(', ')} onChange={(e) => p.onChange({ enumValues: e.target.value.split(',').map((s) => s.trim()).filter(Boolean) })} /></label>}
              {c.type !== 'ENUM' && <label className="space-y-1 text-xs text-muted-foreground">Default value<Input className={mini} value={c.defaultValue ?? ''} onChange={(e) => p.onChange({ defaultValue: e.target.value === '' ? null : e.target.value })} /></label>}
              {isNum && <div className="flex items-end"><Switch checked={!!c.unsigned} onChange={(v) => p.onChange({ unsigned: v || undefined })} label="Unsigned" /></div>}
            </div>
          </td>
        </tr>
      )}
    </>
  );
}
