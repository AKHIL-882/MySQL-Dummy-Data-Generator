import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { Engine, Schema } from './types';

export interface Workspace {
  /** Which database engine the user chose to generate data for. */
  engine: Engine;
  connectionId: string;
  database: string;
  dbExists: boolean | null;
  charset: string;
  collation: string;
  schema: Schema | null;
  schemaSource: string;
  totalRecords: number;
  seed: number | null;
  batchSize: number;
  insertConcurrency: number;
  maxRetries: number;
  applySchema: boolean;
  dropExisting: boolean;
  dataType: 'structured' | 'unstructured';
  messy: { nullRate: number; orphanRate: number; dirtyRate: number };
  step: number;
  activeJobId: string | null;
}

export const defaultWorkspace: Workspace = {
  engine: 'mysql', connectionId: '', database: '', dbExists: null, charset: 'utf8mb4', collation: 'utf8mb4_unicode_ci', schema: null, schemaSource: '',
  totalRecords: 100_000, seed: null, batchSize: 2000, insertConcurrency: 2, maxRetries: 3, applySchema: true, dropExisting: false, dataType: 'structured', messy: { nullRate: 0.15, orphanRate: 0.05, dirtyRate: 0.05 }, step: 0, activeJobId: null,
};

interface State {
  theme: 'light' | 'dark';
  setTheme: (t: 'light' | 'dark') => void;
  ws: Workspace;
  patch: (p: Partial<Workspace>) => void;
  reset: () => void;
}

export const useStore = create<State>()(
  persist(
    (set) => ({
      theme: window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light',
      setTheme: (theme) => set({ theme }),
      ws: defaultWorkspace,
      patch: (p) => set((s) => ({ ws: { ...s.ws, ...p } })),
      reset: () => set((s) => ({ ws: { ...defaultWorkspace, connectionId: s.ws.connectionId } })),
    }),
    { name: 'databaseforge', version: 3, migrate: (s: any) => ({ ...s, ws: { ...defaultWorkspace, ...s?.ws } }) },
  ),
);
