import { useQuery } from '@tanstack/react-query';
import { Database, GitBranch, History, LayoutDashboard, Moon, Plug, Settings as SettingsIcon, Sparkles, Sun, Wifi, WifiOff } from 'lucide-react';
import { useEffect } from 'react';
import { NavLink, Route, Routes } from 'react-router-dom';
import { Toaster } from '@/components/ui';
import { useJobsSocket } from '@/hooks/useJobsSocket';
import { api } from '@/lib/api';
import { useStore } from '@/lib/store';
import { cn } from '@/lib/utils';
import Connections from '@/pages/Connections';
import Dashboard from '@/pages/Dashboard';
import Generator from '@/pages/Generator';
import HistoryPage from '@/pages/History';
import SchemaDesigner from '@/pages/SchemaDesigner';
import SettingsPage from '@/pages/Settings';

const NAV = [
  { to: '/', label: 'Dashboard', icon: LayoutDashboard, end: true },
  { to: '/connections', label: 'Connections', icon: Plug },
  { to: '/generator', label: 'Database Generator', icon: Sparkles },
  { to: '/schema', label: 'Schema Designer', icon: GitBranch },
  { to: '/history', label: 'Generation History', icon: History },
  { to: '/settings', label: 'Settings', icon: SettingsIcon },
];

export default function App() {
  const { theme, setTheme } = useStore();
  const wsConnected = useJobsSocket();
  const health = useQuery({ queryKey: ['health'], queryFn: api.health, refetchInterval: 15000, retry: 0 });
  useQuery({ queryKey: ['jobs'], queryFn: api.jobs });

  useEffect(() => { document.documentElement.classList.toggle('dark', theme === 'dark'); }, [theme]);

  return (
    <div className="flex min-h-screen">
      <aside className="sticky top-0 hidden h-screen w-60 shrink-0 flex-col border-r bg-card md:flex">
        <div className="flex items-center gap-2 px-5 py-5">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary text-primary-foreground"><Database className="h-4 w-4" /></div>
          <div>
            <p className="font-semibold leading-none">DatabaseForge</p>
            <p className="mt-1 text-[11px] text-muted-foreground">MySQL &amp; SQL Server data generator</p>
          </div>
        </div>
        <nav className="flex flex-1 flex-col gap-1 px-3">
          {NAV.map((n) => (
            <NavLink key={n.to} to={n.to} end={n.end}
              className={({ isActive }) => cn('flex items-center gap-3 rounded-md px-3 py-2 text-sm font-medium transition-colors', isActive ? 'bg-accent text-accent-foreground' : 'text-muted-foreground hover:bg-secondary hover:text-foreground')}>
              <n.icon className="h-4 w-4" />{n.label}
            </NavLink>
          ))}
        </nav>
        <div className="space-y-2 border-t p-4 text-xs text-muted-foreground">
          <div className="flex items-center gap-2" title="Live updates over WebSocket">
            {wsConnected ? <Wifi className="h-3.5 w-3.5 text-success" /> : <WifiOff className="h-3.5 w-3.5 text-destructive" />}
            {wsConnected ? 'Live updates on' : 'Reconnecting…'}
          </div>
          <div className="flex items-center gap-2">
            <span className={cn('h-2 w-2 rounded-full', health.data?.ok ? 'bg-success' : 'bg-destructive')} />
            {health.data?.ok ? 'Backend & Redis healthy' : health.isError ? 'Backend unreachable' : 'Redis unavailable'}
          </div>
          <button onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')} className="flex w-full items-center gap-2 rounded-md px-1 py-1 hover:text-foreground">
            {theme === 'dark' ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
            {theme === 'dark' ? 'Light theme' : 'Dark theme'}
          </button>
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex items-center gap-1 overflow-x-auto border-b bg-card p-2 md:hidden">
          {NAV.map((n) => (
            <NavLink key={n.to} to={n.to} end={n.end} title={n.label}
              className={({ isActive }) => cn('shrink-0 rounded-md p-2', isActive ? 'bg-accent text-accent-foreground' : 'text-muted-foreground')}>
              <n.icon className="h-5 w-5" />
            </NavLink>
          ))}
        </header>
        <main className="mx-auto w-full max-w-[1400px] flex-1 p-4 md:p-8">
          <Routes>
            <Route path="/" element={<Dashboard />} />
            <Route path="/connections" element={<Connections />} />
            <Route path="/generator" element={<Generator />} />
            <Route path="/schema" element={<SchemaDesigner />} />
            <Route path="/history" element={<HistoryPage />} />
            <Route path="/history/:id" element={<HistoryPage />} />
            <Route path="/settings" element={<SettingsPage />} />
          </Routes>
        </main>
      </div>
      <Toaster />
    </div>
  );
}
