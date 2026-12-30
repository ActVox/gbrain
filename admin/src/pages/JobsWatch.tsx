import { useEffect, useState } from 'react';
import { api } from '../api';
import { JobsView } from '../components/JobsView';

/**
 * v0.41 D2 — live jobs dashboard. Browser counterpart to the TTY
 * `gbrain jobs watch` command. Polls `/admin/api/jobs/watch` every
 * 1s (matches TTY refresh cadence; SSE upgrade is a v0.42 follow-up
 * once the same wiring lands in serve-http for the TTY command).
 *
 * The panels have the same order as the TTY. components/JobsView.tsx draws
 * them with the lists of the other pages (ActVox fork).
 */

export interface WatchSnapshot {
  ts_ms: number;
  by_type: Array<{ name: string; total: number; completed: number; failed: number; dead: number }>;
  queue_health: { waiting: number; active: number; stalled: number };
  lease_pressure_1h: number;
  top_errors: Array<{ cluster: string; count: number }>;
  budget_owners: Array<{ owner_id: number; remaining_cents: number; total_spent_cents: number }>;
}

export function JobsWatchPage() {
  const [snap, setSnap] = useState<WatchSnapshot | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const tick = async () => {
      try {
        const data = await api.jobsWatch();
        if (alive) {
          setSnap(data);
          setErr(null);
        }
      } catch (e) {
        if (alive) setErr(e instanceof Error ? e.message : String(e));
      }
      if (alive) timer = setTimeout(tick, 1000);
    };

    tick();
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
    };
  }, []);

  return <JobsView snap={snap} error={err} />;
}
