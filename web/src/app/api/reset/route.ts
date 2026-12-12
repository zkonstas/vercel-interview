import { getRun } from 'workflow/api';
import { fetchDashboardFromGcp, resetDemoOnGcp } from '@/lib/gcp-client';
import { isLocalPreview, resetLocalPreview } from '@/lib/local-preview';

/**
 * Stateless demo reset:
 * 1) Cancels any open paused Vercel Workflow runs via `getRun(runId).cancel()`.
 * 2) Appends closing `'cancelled'` rows to BigQuery `approval_events` via Cloud Run
 *    (no BigQuery tables are ever truncated or deleted).
 * 3) Returns the refreshed dashboard snapshot so the UI returns cleanly to its idle state.
 */
export async function POST() {
  if (isLocalPreview()) {
    return Response.json({ ok: true, data: resetLocalPreview() });
  }
  try {
    const current = await fetchDashboardFromGcp();
    const openRuns = current.pendingApprovals ?? [];

    if (openRuns.length > 0) {
      await Promise.allSettled(
        openRuns.map((p) =>
          getRun(p.run_id).cancel({ cancelReason: 'Reset demo' })
        )
      );
    }

    const data = await resetDemoOnGcp();
    return Response.json({
      ok: true,
      cancelledRuns: openRuns.length,
      data,
    });
  } catch (err) {
    return Response.json(
      { ok: false, error: (err as Error).message },
      { status: 500 }
    );
  }
}
