'use client';

import { useRef, useState } from 'react';
import { AlertTriangle, Download, FileUp, Loader2, Send, Sparkles } from 'lucide-react';
import { CANNED_INVOICES } from '@/lib/canned-invoices';

export interface UploadEventPayload {
  message: string;
  invoiceHint: string;
  objectName: string;
  fileName: string;
  simulateFailover: boolean;
}

interface UploadBarProps {
  onUploaded: (event: UploadEventPayload) => void;
  onError: (message: string) => void;
}

export function UploadBar({ onUploaded, onError }: UploadBarProps) {
  const [simulateFailure, setSimulateFailure] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  async function triggerCanned(sampleId: string, label: string, filename: string) {
    setBusyId(sampleId);
    onError('');
    try {
      const res = await fetch('/api/demo-upload', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          sampleId,
          simulatePrimaryFailure: simulateFailure,
        }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        objectName?: string;
        gcsUri?: string;
        error?: string;
      };
      if (!res.ok || !data.ok) {
        throw new Error(data.error || `HTTP ${res.status}`);
      }
      onUploaded({
        message: `Dropped ${label} into ${data.gcsUri}${simulateFailure ? ' (AI Gateway failover enabled → OpenAI GPT-5 mini)' : ''}. Eventarc → Cloud Run → Vercel Workflow running…`,
        invoiceHint: label.split('—')[0].trim(),
        objectName: data.objectName || '',
        fileName: simulateFailure ? `failover-${filename}` : filename,
        simulateFailover: simulateFailure,
      });
    } catch (err) {
      onError(`Trigger failed: ${(err as Error).message}`);
    } finally {
      setBusyId(null);
    }
  }

  async function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setBusyId('custom');
    onError('');
    try {
      const form = new FormData();
      form.append('invoice', file);
      form.append('simulatePrimaryFailure', String(simulateFailure));

      const res = await fetch('/api/demo-upload', {
        method: 'POST',
        body: form,
      });
      const data = (await res.json()) as {
        ok?: boolean;
        objectName?: string;
        gcsUri?: string;
        error?: string;
      };
      if (!res.ok || !data.ok) {
        throw new Error(data.error || `HTTP ${res.status}`);
      }
      onUploaded({
        message: `Uploaded ${file.name} to ${data.gcsUri}. Eventarc → Cloud Run → Vercel Workflow running…`,
        invoiceHint: file.name.replace(/\.pdf$/i, ''),
        objectName: data.objectName || '',
        fileName: simulateFailure ? `failover-${file.name}` : file.name,
        simulateFailover: simulateFailure,
      });
    } catch (err) {
      onError(`Upload failed: ${(err as Error).message}`);
    } finally {
      setBusyId(null);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  }

  return (
    <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs">
      <div className="border-b border-slate-100 pb-3.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-indigo-600" />
            <h2 className="text-base font-semibold text-slate-900">Invoice Trigger</h2>
          </div>

          {/* Custom PDF Upload */}
          <input
            ref={fileInputRef}
            type="file"
            accept="application/pdf"
            onChange={handleFileChange}
            className="hidden"
          />
          <button
            type="button"
            disabled={busyId !== null}
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {busyId === 'custom' ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <FileUp className="h-3.5 w-3.5" />
            )}
            Upload PDF
          </button>
        </div>

        <p className="mt-1 text-xs text-slate-500">Kickstarts the workflow</p>
      </div>

      {/* One invoice per line with Download + Send to Workflow buttons */}
      <div className="mt-3 divide-y divide-slate-100">
        {CANNED_INVOICES.map((item) => {
          const isBusy = busyId === item.id;
          const pillClass =
            item.badgeColor === 'emerald'
              ? 'bg-emerald-100 text-emerald-800'
              : item.badgeColor === 'amber'
                ? 'bg-amber-100 text-amber-800'
                : 'bg-rose-100 text-rose-800';

          return (
            <div
              key={item.id}
              className="flex flex-col gap-2.5 py-3 first:pt-1 last:pb-1 sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs font-semibold text-slate-900">{item.label}</span>
                  <span
                    className={`rounded-full px-2 py-0.5 font-mono text-[10px] font-semibold ${pillClass}`}
                  >
                    {item.poNumber}
                  </span>
                </div>
                <div className="mt-0.5 font-mono text-[11px] font-medium text-slate-700">
                  {item.amountLabel}
                </div>
                <div className="mt-0.5 text-[11px] text-slate-500">{item.expectedPath}</div>
              </div>

              <div className="flex shrink-0 items-center gap-1.5">
                <a
                  href={`/samples/${item.filename}`}
                  download={item.filename}
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-50"
                  title={`Download ${item.filename}`}
                >
                  <Download className="h-3.5 w-3.5 text-slate-500" />
                  Download
                </a>
                <button
                  type="button"
                  disabled={busyId !== null}
                  onClick={() => triggerCanned(item.id, item.label, item.filename)}
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-indigo-600 px-2.5 py-1.5 text-xs font-semibold text-white transition hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {isBusy ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Send className="h-3.5 w-3.5" />
                  )}
                  Send to Workflow
                </button>
              </div>
            </div>
          );
        })}
      </div>

      {/* AI Gateway Failover Toggle (below the files, half width) */}
      <div className="mt-3 border-t border-slate-100 pt-3">
        <button
          type="button"
          onClick={() => setSimulateFailure((v) => !v)}
          className={`inline-flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs font-semibold transition sm:w-1/2 ${
            simulateFailure
              ? 'border-amber-300 bg-amber-50 text-amber-900 shadow-xs'
              : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
          }`}
        >
          <span className="inline-flex items-center gap-2">
            <AlertTriangle
              className={`h-3.5 w-3.5 ${simulateFailure ? 'text-amber-600' : 'text-slate-400'}`}
            />
            Simulate Gemini Outage
          </span>
          <span
            className={`rounded px-1.5 py-0.5 font-mono text-[11px] ${
              simulateFailure ? 'bg-amber-600 text-white' : 'bg-slate-200 text-slate-600'
            }`}
          >
            {simulateFailure ? 'ON → GPT-5 mini' : 'OFF'}
          </span>
        </button>
      </div>
    </section>
  );
}
