'use client';

import { useCallback, useEffect, useState } from 'react';
import { Activity, Loader2, RotateCcw, SlidersHorizontal } from 'lucide-react';
import { ApprovalQueue, type ApprovalDecisionEvent } from './ApprovalQueue';
import { ComparisonStrip } from './ComparisonStrip';
import { UploadBar, type UploadEventPayload } from './UploadBar';
import { WorkflowStageTracker, type ActiveFlight } from './WorkflowStageTracker';
import type { DashboardSnapshot, WorkflowStageEvent } from '@/lib/schemas';

type TabKey = 'ledger' | 'runs' | 'pos' | 'legacy';

function money(val: number | null | undefined): string {
  if (val === null || val === undefined) return '—';
  return `$${Number(val).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export function TriageDashboard({
  initialData,
  initialError,
}: {
  initialData: DashboardSnapshot;
  initialError: string | null;
}) {
  const [data, setData] = useState<DashboardSnapshot>(initialData);
  const [banner, setBanner] = useState<string>('');
  const [error, setError] = useState<string>(initialError || '');
  const [resetting, setResetting] = useState(false);
  const [tab, setTab] = useState<TabKey>('runs');
  const [autoPollCount, setAutoPollCount] = useState(0);
  const [activeFlight, setActiveFlight] = useState<ActiveFlight | null>(null);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);

  // Live Vercel Workflow Durable Stream state (`getRun(runId).getReadable()`)
  const [streamRunId, setStreamRunId] = useState<string | null>(null);
  const [streamEvents, setStreamEvents] = useState<WorkflowStageEvent[]>([]);

  const refresh = useCallback(async () => {
    try {
      const res = await fetch('/api/dashboard', { cache: 'no-store' });
      const json = (await res.json()) as DashboardSnapshot & { error?: string };
      if (!res.ok) {
        throw new Error(json.error || `HTTP ${res.status}`);
      }
      setData(json);
      setError('');

      setActiveFlight((flight) => {
        if (!flight) return null;

        if (flight.kind === 'uploading') {
          const newPending = json.pendingApprovals.find(
            (p) => !flight.baselinePendingIds.includes(p.run_id)
          );
          if (newPending) {
            setSelectedRunId(newPending.run_id);
            setStreamRunId(newPending.run_id);
            return null;
          }
          const newRun = json.runs.find(
            (r) =>
              r.pipeline_source === 'vercel_workflow' &&
              !flight.baselineRunIds.includes(r.run_id)
          );
          if (newRun) {
            setSelectedRunId(newRun.run_id);
            setStreamRunId(newRun.run_id);
            return null;
          }
        }

        if (flight.kind === 'resuming' && flight.targetRunId) {
          const finished = json.runs.find((r) => r.run_id === flight.targetRunId);
          if (finished) {
            setSelectedRunId(finished.run_id);
            return null;
          }
        }

        if (Date.now() - flight.startedAtMs > 45_000) {
          return null;
        }
        return flight;
      });
    } catch (err) {
      setError(`Could not refresh BigQuery snapshot: ${(err as Error).message}`);
    }
  }, []);

  async function handleResetDemo() {
    setResetting(true);
    setError('');
    try {
      const res = await fetch('/api/reset', { method: 'POST' });
      const json = (await res.json()) as {
        ok?: boolean;
        data?: DashboardSnapshot;
        error?: string;
      };
      if (!res.ok || !json.ok || !json.data) {
        throw new Error(json.error || `HTTP ${res.status}`);
      }
      setData(json.data);
      setActiveFlight(null);
      setSelectedRunId(null);
      setStreamRunId(null);
      setStreamEvents([]);
      setAutoPollCount(0);
      setBanner('');
    } catch (err) {
      setError(`Reset failed: ${(err as Error).message}`);
    } finally {
      setResetting(false);
    }
  }

  // Resolve a newly uploaded GCS objectName -> Workflow runId via getHookByToken()
  // so we can attach directly to the Workflow's durable stream within ~1s of upload.
  useEffect(() => {
    if (activeFlight?.kind !== 'uploading' || !activeFlight.objectName) return;
    let cancelled = false;
    let attempts = 0;

    async function pollRunId() {
      if (cancelled || attempts >= 20) return;
      attempts += 1;
      try {
        const res = await fetch(
          `/api/runs/resolve?objectName=${encodeURIComponent(activeFlight!.objectName!)}`,
          { cache: 'no-store' }
        );
        if (res.ok) {
          const json = (await res.json()) as { found?: boolean; runId?: string | null };
          if (!cancelled && json.found && json.runId) {
            setSelectedRunId(json.runId);
            setStreamRunId(json.runId);
            return;
          }
        }
      } catch {
        // Ignore transient network errors while waiting for Eventarc
      }
      if (!cancelled) {
        setTimeout(() => void pollRunId(), 750);
      }
    }

    const initialTimer = setTimeout(() => void pollRunId(), 600);
    return () => {
      cancelled = true;
      clearTimeout(initialTimer);
    };
  }, [activeFlight]);

  // Attach to Vercel Workflow's durable NDJSON stream (`GET /api/runs/[runId]/stream`)
  useEffect(() => {
    if (!streamRunId) {
      setStreamEvents([]);
      return;
    }

    // Legacy Part 1 GCP runs don't have Vercel Workflow streams
    const isLegacyRun = data.runs.some(
      (r) => r.run_id === streamRunId && r.pipeline_source === 'gcp_direct'
    );
    if (isLegacyRun) {
      setStreamEvents([]);
      return;
    }

    const abortController = new AbortController();
    setStreamEvents([]);

    async function readStream() {
      try {
        const res = await fetch(`/api/runs/${encodeURIComponent(streamRunId!)}/stream`, {
          signal: abortController.signal,
          cache: 'no-store',
        });
        if (!res.ok || !res.body) {
          return;
        }

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split('\n');
          buffer = lines.pop() ?? '';

          const parsed: WorkflowStageEvent[] = [];
          for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed) continue;
            try {
              parsed.push(JSON.parse(trimmed) as WorkflowStageEvent);
            } catch {
              // Skip partial/malformed lines
            }
          }

          if (parsed.length > 0) {
            setStreamEvents((prev) => [...prev, ...parsed]);
            if (
              parsed.some(
                (ev) => ev.type === 'paused_for_human' || ev.type === 'completed'
              )
            ) {
              void refresh();
            }
          }
        }
      } catch (err) {
        if ((err as Error).name !== 'AbortError') {
          // Gracefully fall back to BigQuery snapshot if stream disconnects
        }
      }
    }

    void readStream();
    return () => {
      abortController.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [streamRunId]);

  // Safety-net polling while an upload or approval action is in flight
  useEffect(() => {
    if (autoPollCount <= 0) return;
    const timer = setTimeout(() => {
      void refresh();
      setAutoPollCount((c) => c - 1);
    }, 2500);
    return () => clearTimeout(timer);
  }, [autoPollCount, refresh]);

  function handleUploaded(ev: UploadEventPayload) {
    setBanner(ev.message);
    setStreamRunId(null);
    setStreamEvents([]);
    setActiveFlight({
      kind: 'uploading',
      invoiceHint: ev.invoiceHint,
      objectName: ev.objectName,
      fileName: ev.fileName,
      simulateFailover: ev.simulateFailover,
      startedAtMs: Date.now(),
      baselineRunIds: data.runs.map((r) => r.run_id),
      baselinePendingIds: data.pendingApprovals.map((p) => p.run_id),
    });
    setAutoPollCount(12);
    void refresh();
  }

  function handleApprovalResolved(ev: ApprovalDecisionEvent) {
    setBanner(ev.message);
    setActiveFlight({
      kind: 'resuming',
      invoiceHint: ev.invoiceId,
      simulateFailover: false,
      startedAtMs: Date.now(),
      baselineRunIds: data.runs.map((r) => r.run_id),
      baselinePendingIds: data.pendingApprovals.map((p) => p.run_id),
      targetRunId: ev.runId,
      decision: ev.approved ? 'approved' : 'rejected',
    });
    setSelectedRunId(ev.runId);
    setStreamRunId(ev.runId);
    setAutoPollCount(12);
    void refresh();
  }

  function handleSelectRun(runId: string) {
    setActiveFlight(null);
    setSelectedRunId(runId);
    setStreamRunId(runId);
  }

  const selectedPending = selectedRunId
    ? (data.pendingApprovals.find((p) => p.run_id === selectedRunId) ?? null)
    : null;

  const selectedRun =
    selectedPending || !selectedRunId
      ? null
      : (data.runs.find((r) => r.run_id === selectedRunId) ?? null);

  return (
    <div className="mx-auto max-w-[1440px] px-4 py-6 sm:px-6 lg:px-8">
      {/* Header */}
      <header className="mb-5 flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
        <div>
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-xl font-bold tracking-tight text-slate-900 sm:text-2xl">
              Northstar Freight — Invoice Triage
            </h1>
            <span className="rounded-full bg-indigo-600 px-2.5 py-0.5 text-xs font-semibold text-white">
              Vercel Augments GCP
            </span>
          </div>
        </div>

        <button
          type="button"
          onClick={() => void handleResetDemo()}
          disabled={resetting}
          className="inline-flex cursor-pointer items-center gap-2 self-start rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 shadow-xs transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {resetting ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin text-indigo-600" />
          ) : (
            <RotateCcw className="h-3.5 w-3.5" />
          )}
          {resetting ? 'Resetting…' : 'Reset Demo'}
        </button>
      </header>

      {/* Full-Width Live Workflow Stage Visualizer (backed by Vercel Workflow Durable Streams) */}
      <WorkflowStageTracker
        activeFlight={activeFlight}
        streamEvents={streamEvents}
        selectedPending={selectedPending}
        selectedRun={selectedRun}
      />

      {/* Banners */}
      {banner && (
        <div className="mb-4 rounded-xl border border-indigo-200 bg-indigo-50 px-4 py-3 text-xs font-medium text-indigo-900">
          {banner}
        </div>
      )}
      {error && (
        <div className="mb-4 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs font-medium text-rose-900">
          {error}
        </div>
      )}

      {/* 2-Column Workspace: Controls (Left) + Observability (Right) */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 lg:items-start">
        {/* Column 1: Controls */}
        <div className="space-y-5 lg:col-span-5">
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-slate-500">
            <SlidersHorizontal className="h-3.5 w-3.5 text-indigo-600" />
            Controls
          </div>

          {/* Invoice Trigger (1 line per invoice with Download + Send to Workflow) */}
          <UploadBar onUploaded={handleUploaded} onError={setError} />

          {/* Pending Human Approvals */}
          <ApprovalQueue
            pendingApprovals={data.pendingApprovals}
            selectedRunId={selectedRunId}
            onSelectRun={handleSelectRun}
            onResolved={handleApprovalResolved}
            onError={setError}
          />
        </div>

        {/* Column 2: Observability */}
        <div className="space-y-5 lg:col-span-7">
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-slate-500">
            <Activity className="h-3.5 w-3.5 text-indigo-600" />
            Observability
          </div>

          {/* Tabbed BigQuery Tables (on top) */}
          <section className="rounded-xl border border-slate-200 bg-white shadow-xs">
            <div className="flex flex-wrap items-center gap-1 border-b border-slate-200 px-4 pt-3">
              {(
                [
                  { key: 'runs', label: `Run Telemetry (${data.runs.length})` },
                  { key: 'ledger', label: `Approved Ledger (${data.ledger.length})` },
                  { key: 'pos', label: `Purchase Orders (${data.purchaseOrders.length})` },
                  { key: 'legacy', label: `Part 1 Unresolved (${data.exceptions.length})` },
                ] as Array<{ key: TabKey; label: string }>
              ).map((t) => (
                <button
                  key={t.key}
                  type="button"
                  onClick={() => setTab(t.key)}
                  className={`cursor-pointer border-b-2 px-3.5 py-2.5 text-xs font-semibold transition ${
                    tab === t.key
                      ? 'border-indigo-600 text-indigo-700'
                      : 'border-transparent text-slate-500 hover:text-slate-800'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>

            <div className="overflow-x-auto p-4">
              {tab === 'runs' && (
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 text-[11px] uppercase tracking-wider text-slate-400">
                      <th className="py-2 pr-3">Pipeline</th>
                      <th className="py-2 pr-3">Invoice</th>
                      <th className="py-2 pr-3">Status</th>
                      <th className="py-2 pr-3">Model / Failover</th>
                      <th className="py-2 pr-3">Model Wait</th>
                      <th className="py-2 pr-3">Human Wait</th>
                      <th className="py-2 pr-3">Tokens</th>
                      <th className="py-2">Cost</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {data.runs.map((r) => {
                      const isSelected = !activeFlight && selectedRun?.run_id === r.run_id;
                      return (
                        <tr
                          key={r.run_id}
                          onClick={() => handleSelectRun(r.run_id)}
                          className={`cursor-pointer transition ${
                            isSelected ? 'bg-indigo-50/80' : 'hover:bg-slate-50/70'
                          }`}
                        >
                          <td className="py-2.5 pr-3">
                            <span
                              className={`rounded-full px-2 py-0.5 font-mono text-[11px] font-semibold ${
                                r.pipeline_source === 'vercel_workflow'
                                  ? 'bg-indigo-100 text-indigo-800'
                                  : 'bg-slate-100 text-slate-600'
                              }`}
                            >
                              {r.pipeline_source}
                            </span>
                          </td>
                          <td className="py-2.5 pr-3 font-mono font-semibold text-slate-800">
                            {r.invoice_id}
                          </td>
                          <td className="py-2.5 pr-3">
                            <span
                              className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                                r.status === 'auto_approved' || r.status === 'approved_by_human'
                                  ? 'bg-emerald-100 text-emerald-800'
                                  : r.status === 'rejected' || r.status === 'failed'
                                    ? 'bg-rose-100 text-rose-800'
                                    : 'bg-amber-100 text-amber-800'
                              }`}
                            >
                              {r.status}
                            </span>
                          </td>
                          <td className="py-2.5 pr-3 font-mono text-[11px] text-slate-700">
                            {r.model_version}
                            {r.fallback_used && (
                              <span className="ml-1.5 rounded bg-amber-100 px-1.5 py-0.5 font-sans text-[10px] font-semibold text-amber-800">
                                Failover
                              </span>
                            )}
                          </td>
                          <td className="py-2.5 pr-3 font-mono text-slate-600">
                            {r.model_latency_ms}ms
                          </td>
                          <td className="py-2.5 pr-3 font-mono text-slate-600">
                            {r.human_wait_ms ? `${(r.human_wait_ms / 1000).toFixed(1)}s` : '—'}
                          </td>
                          <td className="py-2.5 pr-3 font-mono text-slate-500">
                            {r.input_tokens}/{r.output_tokens}
                          </td>
                          <td className="py-2.5 font-mono text-slate-800">
                            ${Number(r.estimated_cost_usd || 0).toFixed(5)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}

              {tab === 'ledger' && (
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 text-[11px] uppercase tracking-wider text-slate-400">
                      <th className="py-2 pr-3">Invoice</th>
                      <th className="py-2 pr-3">PO</th>
                      <th className="py-2 pr-3">Vendor</th>
                      <th className="py-2 pr-3">Invoice Amt</th>
                      <th className="py-2 pr-3">PO Amt</th>
                      <th className="py-2 pr-3">Status</th>
                      <th className="py-2 pr-3">Approved By</th>
                      <th className="py-2">Processed At</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {data.ledger.map((row) => (
                      <tr key={row.run_id} className="hover:bg-slate-50/70">
                        <td className="py-2.5 pr-3 font-mono font-semibold text-slate-800">
                          {row.invoice_id}
                        </td>
                        <td className="py-2.5 pr-3 font-mono text-slate-600">{row.po_number}</td>
                        <td className="py-2.5 pr-3 text-slate-700">{row.vendor_name}</td>
                        <td className="py-2.5 pr-3 font-medium text-slate-900">
                          {money(row.invoice_amount)}
                        </td>
                        <td className="py-2.5 pr-3 text-slate-600">{money(row.po_amount)}</td>
                        <td className="py-2.5 pr-3">
                          <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-semibold text-emerald-800">
                            {row.status}
                          </span>
                        </td>
                        <td className="py-2.5 pr-3 text-slate-700">{row.approved_by}</td>
                        <td className="py-2.5 font-mono text-[11px] text-slate-500">
                          {row.processed_at}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}

              {tab === 'pos' && (
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 text-[11px] uppercase tracking-wider text-slate-400">
                      <th className="py-2 pr-3">PO Number</th>
                      <th className="py-2 pr-3">Vendor</th>
                      <th className="py-2 pr-3">Expected Amount</th>
                      <th className="py-2">Currency</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {data.purchaseOrders.map((po) => (
                      <tr key={po.po_number} className="hover:bg-slate-50/70">
                        <td className="py-2.5 pr-3 font-mono font-semibold text-slate-800">
                          {po.po_number}
                        </td>
                        <td className="py-2.5 pr-3 text-slate-700">{po.vendor_name}</td>
                        <td className="py-2.5 pr-3 font-medium text-slate-900">
                          {money(po.expected_amount)}
                        </td>
                        <td className="py-2.5 font-mono text-slate-600">{po.currency}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}

              {tab === 'legacy' && (
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 text-[11px] uppercase tracking-wider text-slate-400">
                      <th className="py-2 pr-3">Invoice</th>
                      <th className="py-2 pr-3">PO</th>
                      <th className="py-2 pr-3">Vendor</th>
                      <th className="py-2 pr-3">Billed vs PO</th>
                      <th className="py-2 pr-3">Reason</th>
                      <th className="py-2">Details (Part 1 Unresolved)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {data.exceptions.map((ex) => (
                      <tr key={ex.run_id} className="hover:bg-slate-50/70">
                        <td className="py-2.5 pr-3 font-mono font-semibold text-slate-800">
                          {ex.invoice_id}
                        </td>
                        <td className="py-2.5 pr-3 font-mono text-slate-600">
                          {ex.po_number || '—'}
                        </td>
                        <td className="py-2.5 pr-3 text-slate-700">{ex.vendor_name || '—'}</td>
                        <td className="py-2.5 pr-3 font-medium text-slate-900">
                          {money(ex.invoice_amount)} / {money(ex.po_amount)}
                        </td>
                        <td className="py-2.5 pr-3">
                          <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-800">
                            {ex.exception_reason}
                          </span>
                        </td>
                        <td className="py-2.5 text-slate-600">{ex.raw_error || '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </section>

          {/* Before vs After KPIs (below the table) */}
          <ComparisonStrip comparison={data.comparison} />
        </div>
      </div>
    </div>
  );
}
