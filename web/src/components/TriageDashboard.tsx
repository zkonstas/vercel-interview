'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { CANNED_INVOICES } from '@/lib/canned-invoices';
import type {
  ActiveFlight,
  ApprovalEvent,
  DashboardSnapshot,
  PurchaseOrder,
  RunTelemetry,
  WorkflowStageEvent,
} from '@/lib/schemas';
import { FutureObservabilityDrawer } from './FutureObservabilityDrawer';

function formatMoney(val: number | null | undefined): string {
  if (val === null || val === undefined || Number.isNaN(Number(val))) return 'Not found';
  return `$${Number(val).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function reasonPrefix(reason: string | null | undefined, reconciled: boolean): string {
  if (reconciled) {
    if (reason === 'approved_by_human') return 'Approved';
    return 'Matched';
  }
  if (reason === 'rejected') return 'Rejected';
  if (reason === 'malformed_invoice') return 'Malformed invoice';
  if (reason === 'over_threshold') return 'Over threshold';
  if (reason === 'po_mismatch') return 'Amount mismatch';
  if (reason === 'po_not_found') return 'PO not found';
  return 'Exception';
}

interface ComparisonViewModel {
  runId: string;
  state: 'reconciled' | 'pending_approval' | 'rejected';
  reasonCode: string;
  reasonDetail: string;
  invoiceNumber: string;
  poNumber: string | null;
  vendorName: string | null;
  invoiceAmount: number | null;
  currency: string;
  po: PurchaseOrder | null;
}

function deriveComparison(params: {
  selectedPending: ApprovalEvent | null;
  selectedRun: RunTelemetry | null;
  streamEvents: WorkflowStageEvent[];
  data: DashboardSnapshot;
}): ComparisonViewModel | null {
  const { selectedPending, selectedRun, streamEvents, data } = params;

  const findPo = (poNum: string | null | undefined): PurchaseOrder | null => {
    if (!poNum) return null;
    return data.purchaseOrders.find((p) => p.po_number === poNum) ?? null;
  };

  // 1) Durably paused approval (from BigQuery — survives page refreshes!)
  if (selectedPending) {
    const po = findPo(selectedPending.po_number);
    return {
      runId: selectedPending.run_id,
      state: 'pending_approval',
      reasonCode: selectedPending.reason,
      reasonDetail: selectedPending.details || selectedPending.reason,
      invoiceNumber: selectedPending.invoice_id,
      poNumber: selectedPending.po_number,
      vendorName: selectedPending.vendor_name,
      invoiceAmount: selectedPending.invoice_amount,
      currency: po?.currency || 'USD',
      po:
        po ??
        (selectedPending.po_amount !== null && selectedPending.po_number
          ? {
              po_number: selectedPending.po_number,
              vendor_name: selectedPending.vendor_name || '',
              expected_amount: selectedPending.po_amount,
              currency: 'USD',
            }
          : null),
    };
  }

  // 2) Completed Vercel Workflow run (auto_approved, approved_by_human, or rejected)
  if (selectedRun && selectedRun.pipeline_source === 'vercel_workflow') {
    const ledgerRow = data.ledger.find((l) => l.run_id === selectedRun.run_id) ?? null;
    const aiEv = [...streamEvents].reverse().find((e) => e.type === 'ai_completed');
    const po = findPo(ledgerRow?.po_number ?? selectedRun.po_number ?? aiEv?.poNumber);
    const sampleFallback = CANNED_INVOICES.find((c) => c.invoiceNumber === selectedRun.invoice_id);

    const invoiceAmount =
      ledgerRow?.invoice_amount ??
      aiEv?.invoiceAmount ??
      (sampleFallback ? Number(sampleFallback.amountLabel.replace(/[^0-9.]/g, '')) : null);

    const vendorName =
      ledgerRow?.vendor_name ?? aiEv?.vendorName ?? po?.vendor_name ?? sampleFallback?.vendorName ?? null;

    const poNumber = ledgerRow?.po_number ?? selectedRun.po_number ?? aiEv?.poNumber ?? null;

    if (selectedRun.status === 'auto_approved') {
      return {
        runId: selectedRun.run_id,
        state: 'reconciled',
        reasonCode: 'auto_approved',
        reasonDetail: po
          ? `Exact match against ${po.po_number} within auto-approval limit`
          : 'Auto-approved',
        invoiceNumber: selectedRun.invoice_id,
        poNumber,
        vendorName,
        invoiceAmount,
        currency: po?.currency || 'USD',
        po,
      };
    }

    if (selectedRun.status === 'approved_by_human') {
      return {
        runId: selectedRun.run_id,
        state: 'reconciled',
        reasonCode: 'approved_by_human',
        reasonDetail: `Approved by ${ledgerRow?.approved_by || 'Finance Ops'}`,
        invoiceNumber: selectedRun.invoice_id,
        poNumber,
        vendorName,
        invoiceAmount,
        currency: po?.currency || 'USD',
        po,
      };
    }

    return {
      runId: selectedRun.run_id,
      state: 'rejected',
      reasonCode: selectedRun.error_type || 'rejected',
      reasonDetail: 'Rejected by Finance Ops',
      invoiceNumber: selectedRun.invoice_id,
      poNumber,
      vendorName,
      invoiceAmount,
      currency: po?.currency || 'USD',
      po,
    };
  }

  // 3) Live stream already emitted ai_completed / paused_for_human before BigQuery snapshot caught up
  const pausedEv = [...streamEvents].reverse().find((e) => e.type === 'paused_for_human');
  const aiEv = [...streamEvents].reverse().find((e) => e.type === 'ai_completed');
  if (pausedEv && aiEv) {
    const po = findPo(pausedEv.poNumber ?? aiEv.poNumber);
    return {
      runId: pausedEv.runId,
      state: 'pending_approval',
      reasonCode: pausedEv.reason || 'exception',
      reasonDetail: pausedEv.detail || pausedEv.reason || 'Awaiting approval',
      invoiceNumber: pausedEv.invoiceId || aiEv.invoiceId || 'Invoice',
      poNumber: pausedEv.poNumber ?? aiEv.poNumber ?? null,
      vendorName: aiEv.vendorName ?? null,
      invoiceAmount: pausedEv.invoiceAmount ?? aiEv.invoiceAmount ?? null,
      currency: po?.currency || 'USD',
      po,
    };
  }

  return null;
}

export function TriageDashboard({
  initialData,
  initialError,
}: {
  initialData: DashboardSnapshot;
  initialError: string | null;
}) {
  const [data, setData] = useState<DashboardSnapshot>(initialData);
  const [selectedSampleId, setSelectedSampleId] = useState<string>(CANNED_INVOICES[0].id);
  const [simulateOutage, setSimulateOutage] = useState(false);
  const [error, setError] = useState<string>(initialError || '');
  const [runStatusText, setRunStatusText] = useState<string>('');
  const [resetting, setResetting] = useState(false);
  const [obsOpen, setObsOpen] = useState(false);
  const [autoPollCount, setAutoPollCount] = useState(0);
  const [activeFlight, setActiveFlight] = useState<ActiveFlight | null>(null);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(
    initialData.pendingApprovals[0]?.run_id ?? null
  );
  const [resolvingHookToken, setResolvingHookToken] = useState<string | null>(null);
  const [flashingRunId, setFlashingRunId] = useState<string | null>(null);
  const obsContainerRef = useRef<HTMLDivElement | null>(null);
  const anchoredObsTopRef = useRef<number | null>(null);

  // When the Observability drawer opens, scroll smoothly all the way down so the full pane is visible
  useEffect(() => {
    if (!obsOpen) return;
    const raf = requestAnimationFrame(() => {
      window.scrollTo({
        top: document.documentElement.scrollHeight,
        behavior: 'smooth',
      });
    });
    return () => cancelAnimationFrame(raf);
  }, [obsOpen]);

  // Preserve the Observability drawer's viewport Y position whenever approval rows shrink
  useLayoutEffect(() => {
    if (anchoredObsTopRef.current === null || !obsContainerRef.current) return;
    const prevTop = anchoredObsTopRef.current;
    const nextTop = obsContainerRef.current.getBoundingClientRect().top;
    const delta = nextTop - prevTop;
    if (Math.abs(delta) > 1) {
      window.scrollBy({ top: delta, behavior: 'instant' as ScrollBehavior });
    }
    anchoredObsTopRef.current = null;
  }, [data.pendingApprovals.length, data.runs.length]);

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
            setRunStatusText('');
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
            setRunStatusText('');
            return null;
          }
        }

        if (flight.kind === 'resuming' && flight.targetRunId) {
          const finished = json.runs.find((r) => r.run_id === flight.targetRunId);
          if (finished) {
            setSelectedRunId(finished.run_id);
            setRunStatusText('');
            return null;
          }
        }

        if (Date.now() - flight.startedAtMs > 45_000) {
          setRunStatusText('');
          return null;
        }
        return flight;
      });
    } catch (err) {
      setError(`Could not refresh state: ${(err as Error).message}`);
    }
  }, []);

  // Resolve newly uploaded GCS objectName -> Workflow runId via getHookByToken()
  useEffect(() => {
    if (activeFlight?.kind !== 'uploading' || !activeFlight.objectName) return;
    let cancelled = false;
    let attempts = 0;

    async function pollRunId() {
      if (cancelled || attempts >= 24) return;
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
            setRunStatusText('Reconciling invoice...');
            return;
          }
        }
      } catch {
        // Ignore transient network errors while waiting for Eventarc
      }
      if (!cancelled) {
        setTimeout(() => void pollRunId(), 650);
      }
    }

    const initialTimer = setTimeout(() => void pollRunId(), 500);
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

    const isLegacyRun = data.runs.some(
      (r) => r.run_id === streamRunId && r.pipeline_source === 'gcp_direct'
    );
    if (isLegacyRun) {
      setStreamEvents([]);
      return;
    }

    const abortController = new AbortController();
    let cancelled = false;
    let activeReader: ReadableStreamDefaultReader<Uint8Array> | null = null;
    setStreamEvents([]);

    async function readStream() {
      try {
        const res = await fetch(`/api/runs/${encodeURIComponent(streamRunId!)}/stream`, {
          signal: abortController.signal,
          cache: 'no-store',
        });
        if (cancelled || !res.ok || !res.body) return;

        const reader = res.body.getReader();
        activeReader = reader;
        const decoder = new TextDecoder();
        let buffer = '';

        while (!cancelled) {
          const { done, value } = await reader.read();
          if (done || cancelled) break;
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

          if (!cancelled && parsed.length > 0) {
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
      } catch {
        // Expected when switching runs or unmounting; fall back cleanly to snapshot
      } finally {
        activeReader = null;
      }
    }

    void readStream().catch(() => {});
    return () => {
      cancelled = true;
      if (activeReader) {
        void activeReader.cancel().catch(() => {});
      } else if (!abortController.signal.aborted) {
        try {
          abortController.abort('stream_closed');
        } catch {
          // Ignore abort cleanup error
        }
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [streamRunId]);

  // Safety-net polling while an upload or approval action is in flight
  useEffect(() => {
    if (autoPollCount <= 0) return;
    const timer = setTimeout(() => {
      void refresh();
      setAutoPollCount((c) => c - 1);
    }, 2000);
    return () => clearTimeout(timer);
  }, [autoPollCount, refresh]);

  const isRunning = activeFlight !== null;

  async function handleReconcile() {
    if (isRunning) return;
    const sample = CANNED_INVOICES.find((c) => c.id === selectedSampleId);
    if (!sample) return;

    // Prevent kicking off a duplicate workflow if this invoice is already awaiting approval
    const existingPending = data.pendingApprovals.find(
      (p) => p.invoice_id === sample.invoiceNumber
    );
    if (existingPending) {
      setError('');
      setSelectedRunId(existingPending.run_id);
      setStreamRunId(existingPending.run_id);
      setRunStatusText(`${sample.invoiceNumber} is already awaiting human approval below.`);
      setFlashingRunId(null);
      requestAnimationFrame(() => {
        setFlashingRunId(existingPending.run_id);
        const rowEl = document.getElementById(`approval-row-${existingPending.run_id}`);
        if (rowEl) {
          rowEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }
      });
      setTimeout(() => {
        setFlashingRunId((cur) => (cur === existingPending.run_id ? null : cur));
      }, 900);
      setTimeout(() => {
        setRunStatusText((cur) =>
          cur === `${sample.invoiceNumber} is already awaiting human approval below.` ? '' : cur
        );
      }, 3200);
      return;
    }

    setError('');
    setRunStatusText('Uploading invoice...');
    setStreamRunId(null);
    setStreamEvents([]);

    try {
      const res = await fetch('/api/demo-upload', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sampleId: sample.id,
          simulatePrimaryFailure: simulateOutage,
        }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        objectName?: string;
        error?: string;
      };
      if (!res.ok || !json.ok || !json.objectName) {
        throw new Error(json.error || `HTTP ${res.status}`);
      }

      setRunStatusText('Reconciling invoice...');
      setActiveFlight({
        kind: 'uploading',
        invoiceHint: sample.invoiceNumber,
        objectName: json.objectName,
        fileName: sample.filename,
        simulateFailover: simulateOutage,
        startedAtMs: Date.now(),
        baselineRunIds: data.runs.map((r) => r.run_id),
        baselinePendingIds: data.pendingApprovals.map((p) => p.run_id),
      });
      setAutoPollCount(16);
      void refresh();
    } catch (err) {
      setRunStatusText('');
      setError((err as Error).message || 'Reconciliation failed.');
    }
  }

  async function handleApprovalDecision(item: ApprovalEvent, approved: boolean) {
    if (obsOpen && obsContainerRef.current) {
      anchoredObsTopRef.current = obsContainerRef.current.getBoundingClientRect().top;
    }
    setResolvingHookToken(item.hook_token);
    setError('');
    setRunStatusText(approved ? 'Approving invoice...' : 'Rejecting invoice...');

    try {
      const res = await fetch('/api/approvals/resume', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          hookToken: item.hook_token,
          approved,
          reviewer: 'Finance Ops',
          note: approved ? 'Approved via Ops Triage UI' : 'Rejected via Ops Triage UI',
        }),
      });
      const json = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok || !json.ok) {
        throw new Error(json.error || `HTTP ${res.status}`);
      }

      setActiveFlight({
        kind: 'resuming',
        invoiceHint: item.invoice_id,
        simulateFailover: false,
        startedAtMs: Date.now(),
        baselineRunIds: data.runs.map((r) => r.run_id),
        baselinePendingIds: data.pendingApprovals.map((p) => p.run_id),
        targetRunId: item.run_id,
        decision: approved ? 'approved' : 'rejected',
      });
      setSelectedRunId(item.run_id);
      setStreamRunId(item.run_id);
      setAutoPollCount(12);
      void refresh();
    } catch (err) {
      setRunStatusText('');
      setError((err as Error).message || 'Failed to submit decision.');
    } finally {
      setResolvingHookToken(null);
    }
  }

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
      setSelectedSampleId(CANNED_INVOICES[0].id);
      setSimulateOutage(false);
      setActiveFlight(null);
      setSelectedRunId(null);
      setStreamRunId(null);
      setStreamEvents([]);
      setAutoPollCount(0);
      setRunStatusText('');
    } catch (err) {
      setError(`Reset failed: ${(err as Error).message}`);
    } finally {
      setResetting(false);
    }
  }

  const selectedPending = selectedRunId
    ? (data.pendingApprovals.find((p) => p.run_id === selectedRunId) ?? null)
    : null;

  const selectedRun =
    selectedPending || !selectedRunId
      ? null
      : (data.runs.find((r) => r.run_id === selectedRunId) ?? null);

  const comparison = deriveComparison({
    selectedPending,
    selectedRun,
    streamEvents,
    data,
  });

  const isAmountMismatch =
    comparison !== null &&
    comparison.state !== 'reconciled' &&
    comparison.reasonCode === 'po_mismatch' &&
    comparison.invoiceAmount !== null &&
    comparison.po !== null;

  const isOverThreshold =
    comparison !== null &&
    comparison.state !== 'reconciled' &&
    comparison.reasonCode === 'over_threshold';

  const isMissingPo =
    comparison !== null &&
    comparison.state !== 'reconciled' &&
    (comparison.reasonCode === 'po_not_found' ||
      comparison.reasonCode === 'malformed_invoice' ||
      comparison.po === null);

  return (
    <div className="flex min-h-screen flex-col bg-white">
      <main className="mx-auto w-full max-w-[960px] flex-1 px-6 pt-12 pb-12">
        {/* Header */}
        <header className="mb-8 flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="mb-2 text-[28px] leading-[36px] font-medium tracking-[-0.03em] text-[#171717]">
              Northstar Freight <span className="font-normal text-[#a3a3a3]">·</span>{' '}
              <span className="text-[#666666]">Future State</span>
            </h1>
            <p className="max-w-[64ch] text-[15px] leading-[24px] text-[#4d4d4d]">
              Select a vendor invoice to reconcile against purchase orders.
            </p>
          </div>

          <button
            type="button"
            onClick={() => void handleResetDemo()}
            disabled={resetting || isRunning}
            className="cursor-pointer rounded-[6px] border border-[#eaeaea] bg-white px-3 py-1.5 text-[13px] leading-[18px] font-medium text-[#4d4d4d] transition-colors hover:border-[#bdbdbd] hover:text-[#171717] disabled:cursor-not-allowed disabled:opacity-50"
          >
            {resetting ? 'Resetting...' : 'Reset demo'}
          </button>
        </header>

        {/* 4-Column Peer Invoice Selector */}
        <section aria-labelledby="selector-heading">
          <p
            id="selector-heading"
            className="mb-3 text-[13px] leading-[18px] font-medium text-[#4d4d4d]"
          >
            Vendor invoices
          </p>

          <div
            className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4"
            role="radiogroup"
            aria-labelledby="selector-heading"
          >
            {CANNED_INVOICES.map((sample, idx) => {
              const selected = sample.id === selectedSampleId;
              return (
                <div
                  key={sample.id}
                  role="radio"
                  aria-checked={selected}
                  tabIndex={selected ? 0 : -1}
                  onClick={() => {
                    if (!isRunning) setSelectedSampleId(sample.id);
                  }}
                  onKeyDown={(e) => {
                    if (isRunning) return;
                    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
                      e.preventDefault();
                      setSelectedSampleId(CANNED_INVOICES[(idx + 1) % CANNED_INVOICES.length].id);
                    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
                      e.preventDefault();
                      setSelectedSampleId(
                        CANNED_INVOICES[
                          (idx - 1 + CANNED_INVOICES.length) % CANNED_INVOICES.length
                        ].id
                      );
                    } else if (e.key === ' ' || e.key === 'Enter') {
                      e.preventDefault();
                      setSelectedSampleId(sample.id);
                    }
                  }}
                  className={`flex min-w-0 cursor-pointer flex-col gap-2 rounded-[8px] border p-4 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#171717] ${
                    selected
                      ? 'border-[#171717] bg-[#fafafa]'
                      : 'border-[#eaeaea] bg-white hover:border-[#bdbdbd]'
                  }`}
                >
                  <div className="flex items-center gap-2">
                    <span
                      aria-hidden="true"
                      className={`relative h-[14px] w-[14px] shrink-0 rounded-full border-[1.5px] ${
                        selected ? 'border-[#171717]' : 'border-[#a3a3a3]'
                      }`}
                    >
                      {selected && (
                        <span className="absolute inset-[3px] rounded-full bg-[#171717]" />
                      )}
                    </span>
                    <span className="font-mono text-[13px] font-medium text-[#171717]">
                      {sample.invoiceNumber}
                    </span>
                    <span className="ml-auto text-[14px] font-medium text-[#171717] tabular-nums">
                      {sample.amountLabel}
                    </span>
                  </div>

                  <div className="truncate text-[14px] leading-[20px] text-[#171717]">
                    {sample.vendorName}
                  </div>

                  <div className="text-[13px] leading-[18px] text-[#666666]">
                    {sample.scenarioLabel}
                  </div>

                  <div className="mt-1 flex items-baseline justify-between gap-2 border-t border-[#eaeaea] pt-2.5">
                    <span className="font-mono text-[12px] leading-[18px] text-[#666666]">
                      {sample.poNumber}
                    </span>
                    <a
                      href={`/samples/${encodeURIComponent(sample.filename)}`}
                      download={sample.filename}
                      onClick={(e) => e.stopPropagation()}
                      className="shrink-0 text-[13px] leading-[18px] font-medium text-[#4d4d4d] underline decoration-[#d4d4d4] underline-offset-[3px] hover:text-[#171717] hover:decoration-[#171717]"
                    >
                      Download PDF
                    </a>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Primary Action + Failover Simulation Toggle */}
          <div className="mt-5 flex flex-wrap items-center gap-4">
            <button
              type="button"
              onClick={() => void handleReconcile()}
              disabled={isRunning}
              className="inline-flex cursor-pointer items-center justify-center gap-2 rounded-[6px] border border-[#171717] bg-[#171717] px-5 py-2.5 text-[14px] leading-[20px] font-medium text-white transition-opacity hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#171717] disabled:cursor-wait disabled:opacity-75"
            >
              {isRunning && (
                <span
                  aria-hidden="true"
                  className="inline-block h-3.5 w-3.5 shrink-0 animate-spin rounded-full border-[1.75px] border-white/30 border-t-white"
                />
              )}
              <span>{isRunning ? 'Reconciling...' : 'Reconcile'}</span>
            </button>

            <label className="inline-flex cursor-pointer items-center gap-2 rounded-[6px] border border-[#eaeaea] bg-white px-3 py-2 text-[13px] leading-[18px] font-medium text-[#4d4d4d] select-none transition-colors hover:border-[#bdbdbd] hover:text-[#171717]">
              <input
                type="checkbox"
                checked={simulateOutage}
                onChange={(e) => setSimulateOutage(e.target.checked)}
                disabled={isRunning}
                className="h-3.5 w-3.5 cursor-pointer accent-[#171717]"
              />
              <span>Simulate Gemini outage</span>
              {simulateOutage && (
                <span className="rounded bg-[#fffbeb] px-1.5 py-0.5 text-[11px] font-medium text-[#b45309]">
                  Failover active
                </span>
              )}
            </label>

            {runStatusText && (
              <span role="status" aria-live="polite" className="text-[14px] text-[#4d4d4d]">
                {runStatusText}
              </span>
            )}
            {error && (
              <span role="alert" className="text-[14px] text-[#c62828]">
                {error}
              </span>
            )}
          </div>
        </section>

        {/* Reconciliation Comparison Result (Always Mounted for Zero Layout Shift) */}
        <section
          aria-live="polite"
          className={`mt-10 border-t border-[#eaeaea] pt-8 transition-opacity duration-150 ${
            isRunning ? 'opacity-45' : 'opacity-100'
          }`}
        >
          {/* Verdict Line (Aligned) */}
          <div className="mb-6 flex min-h-[24px] flex-wrap items-center gap-2.5">
            {!comparison ? (
              <span className="text-[15px] leading-[22px] text-[#666666]">
                Select a vendor invoice above and press Reconcile to view extracted fields against the purchase order.
              </span>
            ) : comparison.state === 'reconciled' ? (
              <>
                <span className="inline-flex shrink-0 items-center gap-1.5 text-[15px] leading-[22px] font-semibold text-[#0a7b3e]">
                  <svg
                    width="16"
                    height="16"
                    viewBox="0 0 16 16"
                    fill="none"
                    aria-hidden="true"
                    className="block shrink-0"
                  >
                    <circle cx="8" cy="8" r="7" stroke="currentColor" strokeWidth="1.5" />
                    <path
                      d="M5 8.2L7 10.2L11.2 6"
                      stroke="currentColor"
                      strokeWidth="1.5"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                  <span>Reconciled</span>
                </span>
                <span className="text-[15px] leading-[22px] text-[#4d4d4d]">
                  {reasonPrefix(comparison.reasonCode, true)}: {comparison.reasonDetail}
                </span>
              </>
            ) : (
              <>
                <span className="inline-flex shrink-0 items-center gap-1.5 text-[15px] leading-[22px] font-semibold text-[#c62828]">
                  <svg
                    width="16"
                    height="16"
                    viewBox="0 0 16 16"
                    fill="none"
                    aria-hidden="true"
                    className="block shrink-0"
                  >
                    <circle cx="8" cy="8" r="7" stroke="currentColor" strokeWidth="1.5" />
                    <path
                      d="M5.6 5.6L10.4 10.4M10.4 5.6L5.6 10.4"
                      stroke="currentColor"
                      strokeWidth="1.5"
                      strokeLinecap="round"
                    />
                  </svg>
                  <span>Not reconciled</span>
                </span>
                <span className="text-[15px] leading-[22px] text-[#4d4d4d]">
                  {reasonPrefix(comparison.reasonCode, false)}: {comparison.reasonDetail}
                </span>
              </>
            )}
          </div>

          {/* Aligned Invoice vs. PO Comparison Table */}
          <div className="w-full overflow-x-auto">
            <table className="w-full table-fixed border-collapse text-left">
              <thead>
                <tr>
                  <th
                    scope="col"
                    className="w-[24%] border-b border-[#d4d4d4] pb-2.5 pr-4 text-[13px] leading-[18px] font-medium text-[#4d4d4d]"
                  >
                    Field
                  </th>
                  <th
                    scope="col"
                    className="w-[38%] border-b border-[#d4d4d4] pb-2.5 pr-4 text-[13px] leading-[18px] font-medium text-[#4d4d4d]"
                  >
                    Extracted invoice
                  </th>
                  <th
                    scope="col"
                    className="w-[38%] border-b border-[#d4d4d4] pb-2.5 text-[13px] leading-[18px] font-medium text-[#4d4d4d]"
                  >
                    Purchase order
                  </th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <th
                    scope="row"
                    className="border-b border-[#eaeaea] py-3 pr-4 align-baseline text-[14px] leading-[20px] font-normal text-[#4d4d4d]"
                  >
                    Document ID
                  </th>
                  <td className="border-b border-[#eaeaea] py-3 pr-4 align-baseline font-mono text-[13px] text-[#171717]">
                    {comparison ? (
                      comparison.invoiceNumber
                    ) : (
                      <span className="font-sans text-[15px] text-[#a3a3a3]">-</span>
                    )}
                  </td>
                  <td className="border-b border-[#eaeaea] py-3 align-baseline font-mono text-[13px] text-[#171717]">
                    {!comparison ? (
                      <span className="font-sans text-[15px] text-[#a3a3a3]">-</span>
                    ) : comparison.po ? (
                      comparison.po.po_number
                    ) : (
                      <span className="font-sans text-[15px] text-[#666666]">Not found</span>
                    )}
                  </td>
                </tr>

                <tr>
                  <th
                    scope="row"
                    className="border-b border-[#eaeaea] py-3 pr-4 align-baseline text-[14px] leading-[20px] font-normal text-[#4d4d4d]"
                  >
                    PO reference
                  </th>
                  <td className="border-b border-[#eaeaea] py-3 pr-4 align-baseline text-[15px] leading-[22px] text-[#171717]">
                    {!comparison ? (
                      <span className="text-[#a3a3a3]">-</span>
                    ) : isMissingPo ? (
                      <span className="-mx-2 inline-flex rounded bg-[#fef2f2] px-2 py-0.5 font-mono text-[13px] text-[#c62828]">
                        {comparison.poNumber || 'Missing'}
                      </span>
                    ) : (
                      <span className="font-mono text-[13px]">
                        {comparison.poNumber || 'Not found'}
                      </span>
                    )}
                  </td>
                  <td className="border-b border-[#eaeaea] py-3 align-baseline text-[15px] leading-[22px] text-[#171717]">
                    {!comparison ? (
                      <span className="text-[#a3a3a3]">-</span>
                    ) : comparison.po ? (
                      <span className="font-mono text-[13px]">{comparison.po.po_number}</span>
                    ) : (
                      <span className="-mx-2 inline-flex rounded bg-[#fef2f2] px-2 py-0.5 text-[14px] font-medium text-[#c62828]">
                        No matching PO record
                      </span>
                    )}
                  </td>
                </tr>

                <tr>
                  <th
                    scope="row"
                    className="border-b border-[#eaeaea] py-3 pr-4 align-baseline text-[14px] leading-[20px] font-normal text-[#4d4d4d]"
                  >
                    Vendor
                  </th>
                  <td className="border-b border-[#eaeaea] py-3 pr-4 align-baseline text-[15px] leading-[22px] text-[#171717]">
                    {!comparison ? (
                      <span className="text-[#a3a3a3]">-</span>
                    ) : (
                      comparison.vendorName || 'Not found'
                    )}
                  </td>
                  <td className="border-b border-[#eaeaea] py-3 align-baseline text-[15px] leading-[22px] text-[#171717]">
                    {!comparison ? (
                      <span className="text-[#a3a3a3]">-</span>
                    ) : comparison.po ? (
                      comparison.po.vendor_name
                    ) : (
                      <span className="text-[#666666]">Not found</span>
                    )}
                  </td>
                </tr>

                <tr>
                  <th
                    scope="row"
                    className="border-b border-[#eaeaea] py-3 pr-4 align-baseline text-[14px] leading-[20px] font-normal text-[#4d4d4d]"
                  >
                    Amount
                  </th>
                  <td className="border-b border-[#eaeaea] py-3 pr-4 align-baseline text-[15px] leading-[22px] text-[#171717]">
                    {!comparison ? (
                      <span className="text-[#a3a3a3]">-</span>
                    ) : isAmountMismatch && comparison.invoiceAmount !== null && comparison.po ? (
                      (() => {
                        const diff = comparison.invoiceAmount - comparison.po.expected_amount;
                        const sign = diff >= 0 ? '+' : '-';
                        return (
                          <span className="-mx-2 inline-flex flex-wrap items-baseline gap-2 rounded bg-[#fef2f2] px-2 py-0.5 text-[#c62828]">
                            <span className="font-medium tabular-nums">
                              {formatMoney(comparison.invoiceAmount)}
                            </span>
                            <span className="text-[13px] font-medium tabular-nums">
                              ({sign}
                              {formatMoney(Math.abs(diff))})
                            </span>
                          </span>
                        );
                      })()
                    ) : isOverThreshold && comparison.invoiceAmount !== null ? (
                      <span className="-mx-2 inline-flex flex-wrap items-baseline gap-2 rounded bg-[#fffbeb] px-2 py-0.5 text-[#b45309]">
                        <span className="font-medium tabular-nums">
                          {formatMoney(comparison.invoiceAmount)}
                        </span>
                        <span className="text-[13px] font-medium">Exceeds $5,000 limit</span>
                      </span>
                    ) : (
                      <span className="font-medium tabular-nums">
                        {formatMoney(comparison.invoiceAmount)}
                      </span>
                    )}
                  </td>
                  <td className="border-b border-[#eaeaea] py-3 align-baseline text-[15px] leading-[22px] text-[#171717]">
                    {!comparison ? (
                      <span className="text-[#a3a3a3]">-</span>
                    ) : isAmountMismatch && comparison.po ? (
                      <span className="-mx-2 inline-flex rounded bg-[#fef2f2] px-2 py-0.5 font-medium text-[#c62828] tabular-nums">
                        {formatMoney(comparison.po.expected_amount)}
                      </span>
                    ) : comparison.po ? (
                      <span className="font-medium tabular-nums">
                        {formatMoney(comparison.po.expected_amount)}
                      </span>
                    ) : (
                      <span className="text-[#666666]">Not found</span>
                    )}
                  </td>
                </tr>

                <tr>
                  <th
                    scope="row"
                    className="border-b border-[#eaeaea] py-3 pr-4 align-baseline text-[14px] leading-[20px] font-normal text-[#4d4d4d]"
                  >
                    Currency
                  </th>
                  <td className="border-b border-[#eaeaea] py-3 pr-4 align-baseline text-[15px] leading-[22px] text-[#171717]">
                    {!comparison ? <span className="text-[#a3a3a3]">-</span> : comparison.currency}
                  </td>
                  <td className="border-b border-[#eaeaea] py-3 align-baseline text-[15px] leading-[22px] text-[#171717]">
                    {!comparison ? (
                      <span className="text-[#a3a3a3]">-</span>
                    ) : comparison.po ? (
                      comparison.po.currency
                    ) : (
                      <span className="text-[#666666]">Not found</span>
                    )}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>

          {/* Narrow Highlighted Outcome Banner (Fixed Slot Height) */}
          <div className="mt-5 min-h-[38px]">
            {comparison ? (
              <div
                className={`inline-flex items-center gap-2 rounded-[6px] border px-3.5 py-2 text-[14px] leading-[20px] font-medium ${
                  comparison.state === 'reconciled'
                    ? 'border-[#bbf7d0] bg-[#f0fdf4] text-[#0a7b3e]'
                    : comparison.state === 'pending_approval'
                      ? 'border-[#fde68a] bg-[#fffbeb] text-[#b45309]'
                      : 'border-[#fecaca] bg-[#fef2f2] text-[#c62828]'
                }`}
              >
                {comparison.state === 'reconciled'
                  ? 'Invoice sent for payment.'
                  : comparison.state === 'pending_approval'
                    ? 'Human approval required below to resume reconciliation.'
                    : 'Invoice rejected and closed.'}
              </div>
            ) : (
              <div className="inline-flex items-center rounded-[6px] border border-[#eaeaea] bg-[#fafafa] px-3.5 py-2 text-[14px] leading-[20px] text-[#666666]">
                Awaiting reconciliation.
              </div>
            )}
          </div>
        </section>

        {/* Human Approval Table (Always Mounted Below Comparison for Zero Layout Shift) */}
        <section
          aria-labelledby="approvals-heading"
          className="mt-10 border-t border-[#eaeaea] pt-8"
        >
            <div className="mb-4 flex items-baseline justify-between gap-4">
              <h2
                id="approvals-heading"
                className="text-[16px] leading-[24px] font-medium text-[#171717]"
              >
                Human approvals required ({data.pendingApprovals.length})
              </h2>
              {data.pendingApprovals.length > 0 && (
                <span className="text-[13px] leading-[18px] text-[#666666]">
                  Click a row to inspect details, or approve / reject to resume immediately.
                </span>
              )}
            </div>

            {data.pendingApprovals.length === 0 ? (
              <p className="py-3 text-[14px] leading-[20px] text-[#666666]">
                No invoices currently awaiting approval.
              </p>
            ) : (
            <div className="w-full overflow-x-auto">
              <table className="w-full border-collapse text-left">
                <thead>
                  <tr>
                    <th
                      scope="col"
                      className="border-b border-[#d4d4d4] pb-2.5 pr-4 text-[13px] leading-[18px] font-medium text-[#4d4d4d]"
                    >
                      Invoice
                    </th>
                    <th
                      scope="col"
                      className="border-b border-[#d4d4d4] pb-2.5 pr-4 text-[13px] leading-[18px] font-medium text-[#4d4d4d]"
                    >
                      Vendor
                    </th>
                    <th
                      scope="col"
                      className="border-b border-[#d4d4d4] pb-2.5 pr-4 text-[13px] leading-[18px] font-medium text-[#4d4d4d]"
                    >
                      Invoice vs. PO
                    </th>
                    <th
                      scope="col"
                      className="border-b border-[#d4d4d4] pb-2.5 pr-4 text-[13px] leading-[18px] font-medium text-[#4d4d4d]"
                    >
                      Reason
                    </th>
                    <th
                      scope="col"
                      className="border-b border-[#d4d4d4] pb-2.5 text-right text-[13px] leading-[18px] font-medium text-[#4d4d4d]"
                    >
                      Action
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {data.pendingApprovals.map((item) => {
                    const isSelectedRow = selectedRunId === item.run_id;
                    const isFlashing = flashingRunId === item.run_id;
                    const busy = resolvingHookToken === item.hook_token || isRunning;
                    return (
                      <tr
                        id={`approval-row-${item.run_id}`}
                        key={item.hook_token}
                        onClick={() => {
                          setSelectedRunId(item.run_id);
                          setStreamRunId(item.run_id);
                        }}
                        className={`cursor-pointer transition-colors duration-300 ${
                          isFlashing
                            ? 'bg-[#fef3c7]'
                            : isSelectedRow
                              ? 'bg-[#fafafa]'
                              : 'hover:bg-[#fafafa]'
                        }`}
                      >
                        <td className="border-b border-[#eaeaea] py-3 pr-4 align-baseline font-mono text-[13px] font-medium whitespace-nowrap text-[#171717]">
                          {item.invoice_id}
                        </td>
                        <td className="border-b border-[#eaeaea] py-3 pr-4 align-baseline text-[14px] leading-[20px] whitespace-nowrap text-[#171717]">
                          {item.vendor_name || 'Unknown'}
                        </td>
                        <td className="border-b border-[#eaeaea] py-3 pr-4 align-baseline text-[14px] leading-[20px] whitespace-nowrap text-[#171717] tabular-nums">
                          <span className="font-medium">{formatMoney(item.invoice_amount)}</span>
                          <span className="mx-1.5 text-[#666666]">/</span>
                          <span className="text-[#4d4d4d]">
                            {item.po_amount !== null ? formatMoney(item.po_amount) : 'No PO'}
                          </span>
                        </td>
                        <td className="border-b border-[#eaeaea] py-3 pr-4 align-baseline text-[13px] leading-[18px] text-[#4d4d4d]">
                          <span className="font-medium text-[#b45309]">
                            {reasonPrefix(item.reason, false)}
                          </span>
                          {item.details ? `: ${item.details}` : ''}
                        </td>
                        <td
                          className="border-b border-[#eaeaea] py-3 align-baseline text-right whitespace-nowrap"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <div className="inline-flex items-center gap-2">
                            <button
                              type="button"
                              disabled={busy}
                              onClick={(e) => {
                                e.currentTarget.blur();
                                void handleApprovalDecision(item, true);
                              }}
                              className="cursor-pointer rounded-[6px] border border-[#171717] bg-[#171717] px-3 py-1.5 text-[13px] leading-[18px] font-medium text-white transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
                            >
                              {resolvingHookToken === item.hook_token ? 'Saving...' : 'Approve'}
                            </button>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={(e) => {
                                e.currentTarget.blur();
                                void handleApprovalDecision(item, false);
                              }}
                              className="cursor-pointer rounded-[6px] border border-[#eaeaea] bg-white px-3 py-1.5 text-[13px] leading-[18px] font-medium text-[#4d4d4d] transition-colors hover:border-[#fecaca] hover:bg-[#fef2f2] hover:text-[#c62828] disabled:cursor-not-allowed disabled:opacity-50"
                            >
                              Reject
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            )}
          </section>
      </main>

      <div ref={obsContainerRef} className="mt-auto">
        <FutureObservabilityDrawer
          open={obsOpen}
          onToggle={() => setObsOpen((prev) => !prev)}
          activeFlight={activeFlight}
          streamEvents={streamEvents}
          selectedPending={selectedPending}
          selectedRun={selectedRun}
        />
      </div>
    </div>
  );
}
