'use client';

import { ArrowRight, CheckCircle2, Clock, Cpu, ShieldAlert, Zap } from 'lucide-react';
import type { PipelineComparison } from '@/lib/schemas';

function fmtMs(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return '—';
  if (ms >= 60000) return `${(ms / 60000).toFixed(1)}m`;
  if (ms >= 1000) return `${(ms / 1000).toFixed(2)}s`;
  return `${Math.round(ms)}ms`;
}

function fmtCost(usd: number | null | undefined): string {
  if (usd === null || usd === undefined) return '$0.0000';
  return `$${Number(usd).toFixed(5)}`;
}

export function ComparisonStrip({ comparison }: { comparison: PipelineComparison[] }) {
  const gcp = comparison.find((c) => c.pipeline_source === 'gcp_direct');
  const vercel = comparison.find((c) => c.pipeline_source === 'vercel_workflow');

  const gcpIdlePct =
    gcp && gcp.avg_total_ms > 0
      ? Math.round((gcp.avg_model_wait_ms / gcp.avg_total_ms) * 100)
      : null;

  return (
    <section className="space-y-3">
      {/* Part 1: Current State Baseline */}
      <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="inline-flex h-2.5 w-2.5 rounded-full bg-slate-400" />
            <h2 className="text-sm font-semibold text-slate-800">
              Part 1 Baseline — 100% GCP Direct
            </h2>
          </div>
          <span className="rounded-full bg-slate-100 px-2.5 py-0.5 font-mono text-xs text-slate-600">
            gcp_direct
          </span>
        </div>

        <div className="mt-3 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
          <div className="rounded-lg bg-slate-50 p-2.5">
            <div className="text-xs text-slate-500">Runs</div>
            <div className="mt-0.5 text-lg font-semibold text-slate-900">{gcp?.runs ?? 0}</div>
          </div>
          <div className="rounded-lg bg-amber-50/70 p-2.5">
            <div className="flex items-center gap-1 text-xs text-amber-700">
              <ShieldAlert className="h-3.5 w-3.5" /> Unresolved
            </div>
            <div className="mt-0.5 text-lg font-semibold text-amber-900">
              {gcp?.exceptions_dead_end ?? 0}
            </div>
          </div>
          <div className="rounded-lg bg-slate-50 p-2.5">
            <div className="flex items-center gap-1 text-xs text-slate-500">
              <Cpu className="h-3.5 w-3.5" /> Model Wait
            </div>
            <div className="mt-0.5 text-lg font-semibold text-slate-900">
              {fmtMs(gcp?.avg_model_wait_ms)}
            </div>
            {gcpIdlePct !== null && (
              <div className="text-[11px] text-slate-500">{gcpIdlePct}% idle wait</div>
            )}
          </div>
          <div className="rounded-lg bg-slate-50 p-2.5">
            <div className="text-xs text-slate-500">Failovers</div>
            <div className="mt-0.5 text-lg font-semibold text-slate-400">0</div>
            <div className="text-[11px] text-slate-500">{fmtCost(gcp?.total_cost_usd)}</div>
          </div>
        </div>
      </div>

      {/* Part 2: Target State on Vercel */}
      <div className="rounded-xl border border-indigo-200 bg-gradient-to-br from-white to-indigo-50/40 p-4 shadow-xs">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="inline-flex h-2.5 w-2.5 rounded-full bg-indigo-600" />
            <h2 className="text-sm font-semibold text-slate-900">
              Part 2 Target — Vercel Augments GCP
            </h2>
          </div>
          <span className="rounded-full bg-indigo-100 px-2.5 py-0.5 font-mono text-xs font-medium text-indigo-700">
            vercel_workflow
          </span>
        </div>

        <div className="mt-3 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
          <div className="rounded-lg bg-white/90 p-2.5 ring-1 ring-slate-200/70">
            <div className="text-xs text-slate-500">Runs</div>
            <div className="mt-0.5 text-lg font-semibold text-slate-900">{vercel?.runs ?? 0}</div>
          </div>
          <div className="rounded-lg bg-emerald-50/80 p-2.5 ring-1 ring-emerald-200/70">
            <div className="flex items-center gap-1 text-xs text-emerald-700">
              <CheckCircle2 className="h-3.5 w-3.5" /> Resolved
            </div>
            <div className="mt-0.5 text-lg font-semibold text-emerald-900">
              {(vercel?.auto_approved ?? 0) + (vercel?.human_approved ?? 0) + (vercel?.rejected ?? 0)}
            </div>
            <div className="text-[11px] text-emerald-700">0 unresolved</div>
          </div>
          <div className="rounded-lg bg-white/90 p-2.5 ring-1 ring-slate-200/70">
            <div className="flex items-center gap-1 text-xs text-slate-500">
              <Clock className="h-3.5 w-3.5" /> Human Wait
            </div>
            <div className="mt-0.5 text-lg font-semibold text-slate-900">
              {fmtMs(vercel?.avg_human_wait_ms)}
            </div>
            <div className="text-[11px] text-indigo-600">0 compute while paused</div>
          </div>
          <div className="rounded-lg bg-white/90 p-2.5 ring-1 ring-slate-200/70">
            <div className="flex items-center gap-1 text-xs text-slate-500">
              <Zap className="h-3.5 w-3.5 text-amber-500" /> Failovers
            </div>
            <div className="mt-0.5 text-lg font-semibold text-slate-900">
              {vercel?.failovers ?? 0}
            </div>
            <div className="flex items-center gap-1 text-[11px] text-slate-500">
              {fmtCost(vercel?.total_cost_usd)} <ArrowRight className="h-2.5 w-2.5" /> GW
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
