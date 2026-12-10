import type {
  ExceptionRow,
  LedgerRow,
  PurchaseOrderRow,
  RunTelemetryRow,
} from './bigquery.js';

function esc(value: unknown): string {
  return String(value ?? '—')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function money(val: number | null | undefined): string {
  if (val === null || val === undefined || Number.isNaN(Number(val))) return '—';
  return `$${Number(val).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function renderHomePage(params: {
  bucket: string;
  model: string;
  message?: string;
  error?: string;
  purchaseOrders: PurchaseOrderRow[];
  ledger: LedgerRow[];
  exceptions: ExceptionRow[];
  runs: RunTelemetryRow[];
}): string {
  const { bucket, model, message, error, purchaseOrders, ledger, exceptions, runs } = params;

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Northstar Invoice Intake — Part 1 (Current State: 100% GCP)</title>
  <style>
    :root { --bg: #f7f8fa; --card: #ffffff; --border: #e2e6ee; --text: #141820; --muted: #5c667a; --accent: #1a73e8; --ok: #0d7a3e; --warn: #b45309; --err: #b91c1c; }
    * { box-sizing: border-box; }
    body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: var(--bg); color: var(--text); line-height: 1.5; }
    .wrap { max-width: 1120px; margin: 0 auto; padding: 28px 20px 60px; }
    header { display: flex; justify-content: space-between; align-items: flex-start; gap: 16px; flex-wrap: wrap; margin-bottom: 24px; }
    h1 { margin: 0; font-size: 22px; }
    .sub { color: var(--muted); font-size: 14px; margin-top: 4px; }
    .badge { display: inline-block; padding: 3px 10px; border-radius: 999px; font-size: 12px; font-weight: 600; background: #e8f0fe; color: #174ea6; }
    .card { background: var(--card); border: 1px solid var(--border); border-radius: 10px; padding: 20px; margin-bottom: 20px; }
    h2 { margin: 0 0 12px; font-size: 16px; display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    form.upload { display: flex; gap: 12px; align-items: center; flex-wrap: wrap; }
    input[type=file] { border: 1px dashed #b9c2d3; padding: 10px 14px; border-radius: 8px; background: #fafbfd; flex: 1; min-width: 240px; }
    button, .btn { background: var(--accent); color: #fff; border: 0; padding: 10px 18px; border-radius: 8px; font-weight: 600; font-size: 14px; cursor: pointer; text-decoration: none; }
    .btn-ghost { background: #fff; color: var(--text); border: 1px solid var(--border); padding: 6px 12px; font-size: 13px; }
    .banner { padding: 12px 16px; border-radius: 8px; margin-bottom: 18px; font-size: 14px; }
    .banner.ok { background: #ecfdf5; border: 1px solid #a7f3d0; color: #065f46; }
    .banner.err { background: #fef2f2; border: 1px solid #fecaca; color: #991b1b; }
    table { width: 100%; border-collapse: collapse; font-size: 13px; }
    th, td { text-align: left; padding: 9px 10px; border-bottom: 1px solid var(--border); vertical-align: top; }
    th { font-size: 11px; text-transform: uppercase; letter-spacing: 0.04em; color: var(--muted); background: #fafbfd; }
    .pill { display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 11px; font-weight: 600; }
    .pill.ok { background: #dcfce7; color: var(--ok); }
    .pill.warn { background: #fef3c7; color: var(--warn); }
    .pill.err { background: #fee2e2; color: var(--err); }
    code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; background: #f1f5f9; padding: 2px 5px; border-radius: 4px; }
    .empty { color: var(--muted); font-size: 13px; padding: 8px 0; }
  </style>
</head>
<body>
  <div class="wrap">
    <header>
      <div>
        <h1>Northstar Freight — Invoice Reconciliation <span class="badge">Part 1: Current State (100% GCP)</span></h1>
        <div class="sub">Upload PDF → <code>gs://${esc(bucket)}</code> → Eventarc → Cloud Run <code>/intake</code> → Vertex AI (<code>${esc(model)}</code>) → BigQuery</div>
      </div>
      <a href="/" class="btn btn-ghost">↻ Refresh BigQuery Tables</a>
    </header>

    ${message ? `<div class="banner ok">${esc(message)}</div>` : ''}
    ${error ? `<div class="banner err">${esc(error)}</div>` : ''}

    <section class="card">
      <h2>1. Drop Vendor Invoice PDF into GCS</h2>
      <form class="upload" action="/upload" method="POST" enctype="multipart/form-data">
        <input type="file" name="invoice" accept="application/pdf" required />
        <button type="submit">Upload PDF to GCS</button>
      </form>
      <p class="sub" style="margin-bottom:0">
        Uploading saves the raw PDF to GCS. <strong>Eventarc</strong> asynchronously fires <code>OBJECT_FINALIZE</code> to <code>POST /intake</code>—refresh after ~5–10 seconds to inspect the BigQuery result.
      </p>
    </section>

    <section class="card">
      <h2>2. Seeded Purchase Orders <code>finance_recon.purchase_orders</code></h2>
      <table>
        <thead><tr><th>PO Number</th><th>Vendor</th><th>Expected Amount</th><th>Currency</th></tr></thead>
        <tbody>
          ${purchaseOrders.map((p) => `<tr><td><code>${esc(p.po_number)}</code></td><td>${esc(p.vendor_name)}</td><td>${money(p.expected_amount)}</td><td>${esc(p.currency)}</td></tr>`).join('')}
        </tbody>
      </table>
    </section>

    <section class="card">
      <h2>3. Auto-Approved Ledger <code>finance_recon.invoice_ledger</code></h2>
      ${ledger.length === 0 ? '<div class="empty">No auto-approved invoices yet.</div>' : `
      <table>
        <thead><tr><th>Invoice</th><th>PO</th><th>Vendor</th><th>Invoice Amt</th><th>PO Amt</th><th>Status</th><th>Processed At</th></tr></thead>
        <tbody>
          ${ledger.map((r) => `<tr><td><code>${esc(r.invoice_id)}</code></td><td><code>${esc(r.po_number)}</code></td><td>${esc(r.vendor_name)}</td><td>${money(r.invoice_amount)}</td><td>${money(r.po_amount)}</td><td><span class="pill ok">${esc(r.status)}</span></td><td>${esc(r.processed_at)}</td></tr>`).join('')}
        </tbody>
      </table>`}
    </section>

    <section class="card">
      <h2>4. Manual Exceptions Queue <code>finance_recon.invoice_exceptions</code> <span class="sub" style="margin:0;font-weight:400">— Current State Dead-End</span></h2>
      ${exceptions.length === 0 ? '<div class="empty">No exceptions logged yet.</div>' : `
      <table>
        <thead><tr><th>Invoice</th><th>PO</th><th>Vendor</th><th>Invoice Amt</th><th>PO Amt</th><th>Reason</th><th>Details</th></tr></thead>
        <tbody>
          ${exceptions.map((e) => `<tr><td><code>${esc(e.invoice_id)}</code></td><td><code>${esc(e.po_number)}</code></td><td>${esc(e.vendor_name)}</td><td>${money(e.invoice_amount)}</td><td>${money(e.po_amount)}</td><td><span class="pill warn">${esc(e.exception_reason)}</span></td><td>${esc(e.raw_error)}</td></tr>`).join('')}
        </tbody>
      </table>`}
    </section>

    <section class="card">
      <h2>5. Baseline Run Telemetry <code>finance_recon.invoice_runs</code></h2>
      ${runs.length === 0 ? '<div class="empty">No runs logged yet.</div>' : `
      <table>
        <thead><tr><th>Source</th><th>Invoice</th><th>Status</th><th>Total ms</th><th>Model Wait ms</th><th>Model</th><th>Tokens (in/out)</th><th>Est. Cost</th><th>Retries</th><th>Error</th></tr></thead>
        <tbody>
          ${runs.map((r) => `<tr>
            <td><code>${esc(r.pipeline_source)}</code></td>
            <td><code>${esc(r.invoice_id)}</code></td>
            <td><span class="pill ${r.status === 'auto_approved' ? 'ok' : r.status === 'failed' ? 'err' : 'warn'}">${esc(r.status)}</span></td>
            <td>${esc(r.total_duration_ms)}</td>
            <td>${esc(r.model_latency_ms)}</td>
            <td><code>${esc(r.model_version)}</code></td>
            <td>${esc(r.input_tokens)} / ${esc(r.output_tokens)}</td>
            <td>$${Number(r.estimated_cost_usd || 0).toFixed(5)}</td>
            <td>${esc(r.retry_count)}</td>
            <td>${esc(r.error_type)}</td>
          </tr>`).join('')}
        </tbody>
      </table>`}
    </section>
  </div>
</body>
</html>`;
}
