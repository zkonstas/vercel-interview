'use client';

import { useState } from 'react';
import { Check, Clock, Loader2, ShieldAlert, X, Zap } from 'lucide-react';
import type { ApprovalEvent } from '@/lib/schemas';

function money(val: number | null | undefined): string {
  if (val === null || val === undefined) return 'Not found';
  return `$${Number(val).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export interface ApprovalDecisionEvent {
  message: string;
  runId: string;
  invoiceId: string;
  approved: boolean;
}

interface ApprovalQueueProps {
  pendingApprovals: ApprovalEvent[];
  selectedRunId: string | null;
  onSelectRun: (runId: string) => void;
  onResolved: (event: ApprovalDecisionEvent) => void;
  onError: (message: string) => void;
}

export function ApprovalQueue({
  pendingApprovals,
  selectedRunId,
  onSelectRun,
  onResolved,
  onError,
}: ApprovalQueueProps) {
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [reviewer, setReviewer] = useState('Jane Doe (Finance Ops)');
  const [busyRunId, setBusyRunId] = useState<string | null>(null);

  async function decide(item: ApprovalEvent, approved: boolean) {
    setBusyRunId(item.run_id);
    onError('');
    try {
      const res = await fetch('/api/approvals/resume', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          hookToken: item.hook_token,
          approved,
          reviewer,
          note: notes[item.run_id] || '',
        }),
      });
      const data = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok || !data.ok) {
        throw new Error(data.error || `HTTP ${res.status}`);
      }
      onResolved({
        message: `${approved ? 'Approved' : 'Rejected'} ${item.invoice_id} — resumed Vercel Workflow (run ${item.run_id.slice(0, 8)}…) and writing decision to BigQuery.`,
        runId: item.run_id,
        invoiceId: item.invoice_id,
        approved,
      });
    } catch (err) {
      onError(`Failed to resume workflow: ${(err as Error).message}`);
    } finally {
      setBusyRunId(null);
    }
  }

  return (
    <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs">
      <div className="border-b border-slate-100 pb-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Clock className="h-4 w-4 text-amber-600" />
            <h2 className="text-base font-semibold text-slate-900">Pending Human Approvals</h2>
            <span className="rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-semibold text-amber-800">
              {pendingApprovals.length} paused
            </span>
          </div>
        </div>
        <div className="mt-3 flex items-center gap-2">
          <label className="text-xs font-medium text-slate-500" htmlFor="reviewer-input">
            Reviewer:
          </label>
          <input
            id="reviewer-input"
            type="text"
            value={reviewer}
            onChange={(e) => setReviewer(e.target.value)}
            className="flex-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-800 focus:border-indigo-400 focus:bg-white focus:outline-none"
          />
        </div>
      </div>

      {pendingApprovals.length === 0 ? (
        <div className="mt-4 flex flex-col items-center justify-center rounded-lg border border-dashed border-slate-200 bg-slate-50/60 px-4 py-8 text-center">
          <Check className="h-6 w-6 text-emerald-500" />
          <p className="mt-2 text-sm font-medium text-slate-700">No workflows waiting for approval</p>
          <p className="mt-1 text-xs text-slate-500">
            Send <strong>INV-106</strong> or <strong>INV-107</strong> above to pause a durable
            Workflow here.
          </p>
        </div>
      ) : (
        <div className="mt-4 space-y-4">
          {pendingApprovals.map((item) => {
            const isBusy = busyRunId === item.run_id;
            const delta =
              item.invoice_amount !== null && item.po_amount !== null
                ? item.invoice_amount - item.po_amount
                : null;

            return (
              <div
                key={item.run_id}
                onClick={() => onSelectRun(item.run_id)}
                className={`cursor-pointer rounded-xl border p-4 transition ${
                  selectedRunId === item.run_id
                    ? 'border-amber-400 bg-amber-50/60 ring-2 ring-amber-200/70'
                    : 'border-amber-200 bg-amber-50/30 hover:border-amber-300'
                }`}
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-mono text-sm font-bold text-slate-900">
                        {item.invoice_id}
                      </span>
                      <span className="text-xs font-medium text-slate-700">
                        {item.vendor_name || 'Unknown Vendor'}
                      </span>
                      <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-900">
                        <ShieldAlert className="h-3 w-3" />
                        {item.reason}
                      </span>
                      {item.fallback_used && (
                        <span className="inline-flex items-center gap-1 rounded-full bg-indigo-100 px-2 py-0.5 text-[10px] font-semibold text-indigo-800">
                          <Zap className="h-3 w-3" /> Failover
                        </span>
                      )}
                    </div>
                    <p className="mt-1 text-xs text-slate-600">{item.details}</p>
                  </div>
                </div>

                <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11px] text-slate-500">
                  <span>run: {item.run_id.slice(0, 14)}…</span>
                  <span>
                    model: <span className="text-slate-700">{item.model_used || '—'}</span> · $
                    {Number(item.cost_usd || 0).toFixed(5)}
                  </span>
                </div>

                {/* Invoice vs BigQuery PO comparison */}
                <div className="mt-3 grid grid-cols-3 gap-2">
                  <div className="rounded-lg bg-white p-2.5 ring-1 ring-slate-200">
                    <div className="text-[10px] font-medium uppercase tracking-wide text-slate-400">
                      Invoice
                    </div>
                    <div className="mt-0.5 text-sm font-bold text-slate-900">
                      {money(item.invoice_amount)}
                    </div>
                    <div className="font-mono text-[11px] text-slate-500">
                      {item.po_number || '—'}
                    </div>
                  </div>

                  <div className="rounded-lg bg-white p-2.5 ring-1 ring-slate-200">
                    <div className="text-[10px] font-medium uppercase tracking-wide text-slate-400">
                      BigQuery PO
                    </div>
                    <div className="mt-0.5 text-sm font-bold text-slate-900">
                      {money(item.po_amount)}
                    </div>
                    <div className="text-[11px] text-slate-500">GCP truth</div>
                  </div>

                  <div className="rounded-lg bg-white p-2.5 ring-1 ring-slate-200">
                    <div className="text-[10px] font-medium uppercase tracking-wide text-slate-400">
                      Variance
                    </div>
                    <div
                      className={`mt-0.5 text-sm font-bold ${
                        delta !== null && Math.abs(delta) >= 0.01
                          ? 'text-rose-600'
                          : 'text-amber-700'
                      }`}
                    >
                      {delta === null
                        ? 'Missing PO'
                        : delta === 0
                          ? 'Over $5k'
                          : `${delta > 0 ? '+' : ''}${money(delta)}`}
                    </div>
                    <div className="text-[11px] text-indigo-600">Paused</div>
                  </div>
                </div>

                {/* Human decision controls */}
                <div className="mt-3 space-y-2">
                  <input
                    type="text"
                    placeholder="Optional note (saved to BigQuery audit trail)…"
                    value={notes[item.run_id] || ''}
                    onChange={(e) =>
                      setNotes((prev) => ({ ...prev, [item.run_id]: e.target.value }))
                    }
                    className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-800 placeholder:text-slate-400 focus:border-indigo-400 focus:outline-none"
                  />
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => decide(item, true)}
                      className="inline-flex flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-2 text-xs font-semibold text-white transition hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {isBusy ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Check className="h-3.5 w-3.5" />
                      )}
                      Approve & Write to Ledger
                    </button>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => decide(item, false)}
                      className="inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-rose-200 bg-white px-3 py-2 text-xs font-semibold text-rose-700 transition hover:bg-rose-50 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <X className="h-3.5 w-3.5" />
                      Reject
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
