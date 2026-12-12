export interface CurrentStateSample {
  id: 'inv-101' | 'inv-103' | 'inv-102' | 'inv-109';
  filename: string;
  invoiceNumber: string;
  vendorName: string;
  poNumber: string;
  amountLabel: string;
  scenarioLabel: string;
}

export const CURRENT_STATE_SAMPLES: CurrentStateSample[] = [
  {
    id: 'inv-101',
    filename: 'INV-101-clean.pdf',
    invoiceNumber: 'INV-101',
    vendorName: 'Acme Freight Logistics',
    poNumber: 'PO-5001',
    amountLabel: '$1,200.00',
    scenarioLabel: 'Matches PO',
  },
  {
    id: 'inv-103',
    filename: 'INV-103-over-threshold.pdf',
    invoiceNumber: 'INV-103',
    vendorName: 'Pacific Container Corp',
    poNumber: 'PO-5003',
    amountLabel: '$6,400.00',
    scenarioLabel: 'Over $5k limit',
  },
  {
    id: 'inv-102',
    filename: 'INV-102-mismatch.pdf',
    invoiceNumber: 'INV-102',
    vendorName: 'Summit Cold Chain',
    poNumber: 'PO-5002',
    amountLabel: '$3,850.00',
    scenarioLabel: 'Amount mismatch',
  },
  {
    id: 'inv-109',
    filename: 'INV-109-malformed.pdf',
    invoiceNumber: 'INV-109',
    vendorName: 'Harborline Drayage',
    poNumber: 'PO-5008',
    amountLabel: '$1,950.00',
    scenarioLabel: 'Malformed invoice',
  },
];

function esc(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function renderHomePage(): string {
  const optionsHtml = CURRENT_STATE_SAMPLES.map((sample, index) => {
    const selected = index === 0;
    return `
      <div
        class="option${selected ? ' is-selected' : ''}"
        role="radio"
        aria-checked="${selected ? 'true' : 'false'}"
        tabindex="${selected ? '0' : '-1'}"
        data-sample-id="${esc(sample.id)}"
      >
        <div class="option-top">
          <span class="radio-dot" aria-hidden="true"></span>
          <span class="mono option-id">${esc(sample.invoiceNumber)}</span>
          <span class="option-amount">${esc(sample.amountLabel)}</span>
        </div>
        <div class="option-vendor">${esc(sample.vendorName)}</div>
        <div class="option-scenario">${esc(sample.scenarioLabel)}</div>
        <div class="option-bottom">
          <span class="mono option-po">${esc(sample.poNumber)}</span>
          <a
            class="download-link"
            href="/samples/${encodeURIComponent(sample.filename)}"
            download="${esc(sample.filename)}"
            onclick="event.stopPropagation()"
          >Download PDF</a>
        </div>
      </div>`;
  }).join('');

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Northstar Freight · Current State</title>
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=Geist:wght@400;500;600&family=Geist+Mono:wght@400;500&display=swap" rel="stylesheet" />
  <style>
    :root {
      --bg: #ffffff;
      --surface-subtle: #fafafa;
      --text-primary: #171717;
      --text-secondary: #4d4d4d;
      --text-muted: #666666;
      --border: #eaeaea;
      --border-strong: #171717;
      --green: #0a7b3e;
      --green-bg: #f0fdf4;
      --red: #c62828;
      --red-bg: #fef2f2;
      --amber: #b45309;
      --amber-bg: #fffbeb;
      --radius-control: 6px;
      --radius-surface: 8px;
    }

    * { box-sizing: border-box; }

    html, body {
      margin: 0;
      padding: 0;
      background: var(--bg);
      color: var(--text-primary);
      font-family: "Geist", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      font-size: 15px;
      line-height: 1.5;
      -webkit-font-smoothing: antialiased;
    }

    body {
      min-height: 100vh;
      display: flex;
      flex-direction: column;
    }

    .page {
      width: 100%;
      max-width: 960px;
      margin: 0 auto;
      padding: 48px 24px 48px;
      flex: 1;
    }

    header {
      margin-bottom: 32px;
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 16px;
      flex-wrap: wrap;
    }

    h1 {
      margin: 0 0 8px;
      font-size: 28px;
      line-height: 36px;
      font-weight: 500;
      letter-spacing: -0.03em;
      color: var(--text-primary);
    }

    .title-sep {
      color: #a3a3a3;
      font-weight: 400;
    }

    .title-state {
      color: var(--text-muted);
    }

    .btn-secondary {
      appearance: none;
      border: 1px solid var(--border);
      background: var(--bg);
      color: var(--text-secondary);
      font-family: inherit;
      font-size: 13px;
      line-height: 18px;
      font-weight: 500;
      padding: 6px 12px;
      border-radius: var(--radius-control);
      cursor: pointer;
      transition: border-color 120ms ease, color 120ms ease;
    }

    .btn-secondary:hover:not(:disabled) {
      border-color: #bdbdbd;
      color: var(--text-primary);
    }

    .btn-secondary:focus-visible {
      outline: 2px solid var(--text-primary);
      outline-offset: 2px;
    }

    .btn-secondary:disabled {
      opacity: 0.5;
      cursor: not-allowed;
    }

    .lede {
      margin: 0;
      font-size: 15px;
      line-height: 24px;
      color: var(--text-secondary);
      max-width: 64ch;
    }

    .selector-label {
      margin: 0 0 12px;
      font-size: 13px;
      line-height: 18px;
      font-weight: 500;
      color: var(--text-secondary);
    }

    .options-grid {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 12px;
    }

    @media (max-width: 860px) {
      .options-grid {
        grid-template-columns: repeat(2, minmax(0, 1fr));
      }
    }

    .option {
      display: flex;
      flex-direction: column;
      gap: 8px;
      padding: 16px;
      border: 1px solid var(--border);
      border-radius: var(--radius-surface);
      background: var(--bg);
      cursor: pointer;
      transition: border-color 120ms ease, background-color 120ms ease;
      min-width: 0;
    }

    .option:hover {
      border-color: #bdbdbd;
    }

    .option:focus-visible {
      outline: 2px solid var(--text-primary);
      outline-offset: 2px;
    }

    .option.is-selected {
      border-color: var(--border-strong);
      background: var(--surface-subtle);
    }

    .option-top {
      display: flex;
      align-items: center;
      gap: 8px;
    }

    .radio-dot {
      width: 14px;
      height: 14px;
      border-radius: 50%;
      border: 1.5px solid #a3a3a3;
      flex-shrink: 0;
      position: relative;
    }

    .option.is-selected .radio-dot {
      border-color: var(--text-primary);
    }

    .option.is-selected .radio-dot::after {
      content: "";
      position: absolute;
      inset: 3px;
      border-radius: 50%;
      background: var(--text-primary);
    }

    .mono {
      font-family: "Geist Mono", ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 13px;
    }

    .option-id {
      font-weight: 500;
      color: var(--text-primary);
    }

    .option-amount {
      margin-left: auto;
      font-size: 14px;
      font-weight: 500;
      font-variant-numeric: tabular-nums;
      color: var(--text-primary);
    }

    .option-vendor {
      font-size: 14px;
      line-height: 20px;
      color: var(--text-primary);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .option-bottom {
      display: flex;
      align-items: baseline;
      justify-content: space-between;
      gap: 8px;
      margin-top: 4px;
      padding-top: 10px;
      border-top: 1px solid var(--border);
    }

    .option-scenario {
      font-size: 13px;
      line-height: 18px;
      color: var(--text-muted);
    }

    .option-po {
      font-size: 12px;
      line-height: 18px;
      color: var(--text-muted);
    }

    .download-link {
      font-size: 13px;
      line-height: 18px;
      font-weight: 500;
      color: var(--text-secondary);
      text-decoration: underline;
      text-underline-offset: 3px;
      text-decoration-color: #d4d4d4;
      white-space: nowrap;
    }

    .download-link:hover {
      color: var(--text-primary);
      text-decoration-color: var(--text-primary);
    }

    .actions {
      display: flex;
      align-items: center;
      gap: 16px;
      margin-top: 20px;
      flex-wrap: wrap;
    }

    .btn-primary {
      appearance: none;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 8px;
      border: 1px solid var(--text-primary);
      background: var(--text-primary);
      color: #ffffff;
      font-family: inherit;
      font-size: 14px;
      line-height: 20px;
      font-weight: 500;
      padding: 10px 20px;
      border-radius: var(--radius-control);
      cursor: pointer;
      transition: opacity 120ms ease;
    }

    .btn-primary:hover:not(:disabled) {
      opacity: 0.88;
    }

    .btn-primary:focus-visible {
      outline: 2px solid var(--text-primary);
      outline-offset: 2px;
    }

    .btn-primary:disabled {
      opacity: 0.78;
      cursor: wait;
    }

    .spinner {
      width: 14px;
      height: 14px;
      border-radius: 50%;
      border: 1.75px solid rgba(255, 255, 255, 0.3);
      border-top-color: #ffffff;
      animation: spin 0.7s linear infinite;
      flex-shrink: 0;
    }

    .spinner[hidden] {
      display: none;
    }

    @keyframes spin {
      to {
        transform: rotate(360deg);
      }
    }

    @media (prefers-reduced-motion: reduce) {
      .spinner {
        animation: none;
      }
    }

    .run-status {
      font-size: 14px;
      line-height: 20px;
      color: var(--text-secondary);
    }

    .outage-toggle {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      padding: 8px 12px;
      border: 1px solid var(--border);
      border-radius: var(--radius-control);
      background: var(--bg);
      font-size: 13px;
      line-height: 18px;
      font-weight: 500;
      color: var(--text-secondary);
      cursor: pointer;
      user-select: none;
      transition: border-color 120ms ease, color 120ms ease;
    }

    .outage-toggle:hover {
      border-color: #bdbdbd;
      color: var(--text-primary);
    }

    .outage-toggle input[type="checkbox"] {
      width: 14px;
      height: 14px;
      margin: 0;
      accent-color: var(--text-primary);
      cursor: pointer;
    }

    .outage-toggle input[type="checkbox"]:disabled {
      cursor: wait;
    }

    .outage-pill {
      padding: 2px 6px;
      border-radius: 4px;
      background: var(--red-bg);
      color: var(--red);
      font-size: 11px;
      line-height: 14px;
      font-weight: 500;
    }

    .outage-pill[hidden] {
      display: none;
    }

    .run-status.is-error {
      color: var(--red);
    }

    .result-section {
      margin-top: 40px;
      padding-top: 32px;
      border-top: 1px solid var(--border);
      transition: opacity 150ms ease;
    }

    .result-section.is-loading {
      opacity: 0.45;
    }

    .verdict {
      display: flex;
      align-items: center;
      gap: 10px;
      flex-wrap: wrap;
      min-height: 24px;
      margin-bottom: 24px;
    }

    .verdict-placeholder {
      font-size: 15px;
      line-height: 22px;
      color: var(--text-muted);
    }

    .verdict-badge {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font-size: 15px;
      line-height: 22px;
      font-weight: 600;
      flex-shrink: 0;
    }

    .verdict-badge svg {
      display: block;
      flex-shrink: 0;
    }

    .verdict-badge.is-matched {
      color: var(--green);
    }

    .verdict-badge.is-mismatch {
      color: var(--red);
    }

    .verdict-reason {
      font-size: 15px;
      line-height: 22px;
      color: var(--text-secondary);
    }

    .table-wrap {
      width: 100%;
      overflow-x: auto;
    }

    table {
      width: 100%;
      border-collapse: collapse;
      table-layout: fixed;
    }

    th, td {
      text-align: left;
      padding: 12px 16px 12px 0;
      border-bottom: 1px solid var(--border);
      vertical-align: baseline;
    }

    th:last-child, td:last-child {
      padding-right: 0;
    }

    thead th {
      font-size: 13px;
      line-height: 18px;
      font-weight: 500;
      color: var(--text-secondary);
      border-bottom: 1px solid #d4d4d4;
      padding-top: 0;
      padding-bottom: 10px;
    }

    tbody th {
      font-size: 14px;
      line-height: 20px;
      font-weight: 400;
      color: var(--text-secondary);
      width: 24%;
    }

    tbody td {
      font-size: 15px;
      line-height: 22px;
      color: var(--text-primary);
      width: 38%;
    }

    .num {
      font-variant-numeric: tabular-nums;
      font-weight: 500;
    }

    .diff-cell {
      display: inline-flex;
      align-items: baseline;
      gap: 8px;
      flex-wrap: wrap;
      padding: 2px 8px;
      margin: -2px -8px;
      border-radius: 4px;
    }

    .diff-cell.is-mismatch {
      background: var(--red-bg);
      color: var(--red);
    }

    .diff-cell.is-threshold {
      background: var(--amber-bg);
      color: var(--amber);
    }

    .diff-note {
      font-size: 13px;
      font-weight: 500;
    }

    .muted-val {
      color: var(--text-muted);
    }

    .placeholder-dash {
      color: #a3a3a3;
    }

    .outcome-slot {
      margin-top: 20px;
      min-height: 38px;
    }

    .outcome-message {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      padding: 8px 14px;
      border: 1px solid var(--border);
      border-radius: var(--radius-control);
      background: var(--surface-subtle);
      font-size: 14px;
      line-height: 20px;
      font-weight: 500;
      color: var(--text-primary);
    }

    .outcome-message.is-idle {
      font-weight: 400;
      color: var(--text-muted);
    }

    .outcome-message.is-matched {
      background: var(--green-bg);
      border-color: #bbf7d0;
      color: var(--green);
    }

    .outcome-message.is-mismatch {
      background: var(--red-bg);
      border-color: #fecaca;
      color: var(--red);
    }

    .outcome-message.is-threshold {
      background: var(--amber-bg);
      border-color: #fde68a;
      color: var(--amber);
    }

    /* Bottom Observability Drawer (In-Flow, Non-Overlapping) */
    .obs-drawer {
      width: min(912px, calc(100% - 32px));
      margin: auto auto 0;
      background: var(--bg);
      border: 1px solid #171717;
      border-bottom: 0;
      border-radius: var(--radius-surface) var(--radius-surface) 0 0;
      overflow: hidden;
    }

    .obs-toggle {
      appearance: none;
      display: block;
      width: 100%;
      background: #171717;
      color: #ededed;
      border: 0;
      padding: 0;
      cursor: pointer;
      font-family: inherit;
      text-align: left;
      transition: background-color 120ms ease;
    }

    .obs-toggle:hover {
      background: #262626;
    }

    .obs-toggle:focus-visible {
      outline: 2px solid #171717;
      outline-offset: 2px;
    }

    .obs-toggle-inner {
      padding: 13px 20px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 16px;
    }

    .obs-toggle-left {
      display: inline-flex;
      align-items: center;
      gap: 10px;
      min-width: 0;
    }

    .obs-chevron {
      display: block;
      color: #ededed;
      transition: transform 150ms ease;
      flex-shrink: 0;
    }

    .obs-drawer.is-open .obs-chevron {
      transform: rotate(180deg);
    }

    .obs-title {
      font-size: 13px;
      line-height: 18px;
      font-weight: 500;
      color: #ededed;
    }

    .obs-invoice-row {
      display: flex;
      align-items: center;
      gap: 8px;
      padding-bottom: 12px;
      margin-bottom: 16px;
      border-bottom: 1px solid var(--border);
      font-size: 13px;
      line-height: 18px;
    }

    .obs-invoice-label {
      color: var(--text-secondary);
    }

    .obs-invoice-value {
      font-family: "Geist Mono", ui-monospace, SFMono-Regular, Menlo, monospace;
      font-weight: 500;
      color: var(--text-primary);
    }

    .obs-toggle-action {
      font-size: 13px;
      line-height: 18px;
      font-weight: 500;
      color: #ededed;
      flex-shrink: 0;
    }

    .obs-body {
      border-top: 1px solid var(--border);
      background: var(--bg);
    }

    .obs-body[hidden] {
      display: none;
    }

    .obs-body-inner {
      padding: 22px 24px 96px;
    }

    .obs-kpis {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 16px;
      padding-bottom: 20px;
      border-bottom: 1px solid var(--border);
    }

    .obs-kpi {
      min-width: 0;
      padding-right: 16px;
      border-right: 1px solid var(--border);
    }

    .obs-kpi:last-child {
      padding-right: 0;
      border-right: 0;
    }

    .obs-kpi-label {
      font-size: 13px;
      line-height: 18px;
      color: var(--text-secondary);
      margin-bottom: 4px;
    }

    .obs-kpi-value {
      font-size: 20px;
      line-height: 26px;
      font-weight: 500;
      letter-spacing: -0.02em;
      font-variant-numeric: tabular-nums;
      color: var(--text-primary);
    }

    .obs-pipeline-header {
      display: flex;
      align-items: baseline;
      justify-content: space-between;
      gap: 12px;
      margin: 16px 0 12px;
    }

    .obs-pipeline-label {
      font-size: 13px;
      line-height: 18px;
      font-weight: 500;
      color: var(--text-secondary);
    }

    .obs-pipeline-hint {
      font-size: 13px;
      line-height: 18px;
      color: var(--text-muted);
    }

    .obs-flow {
      display: grid;
      grid-template-columns: minmax(0, 1fr) 84px minmax(0, 1fr) 84px minmax(0, 1fr);
      align-items: center;
      row-gap: 6px;
      column-gap: 4px;
    }

    .obs-node-gcs { grid-column: 1; grid-row: 1; }
    .obs-conn-eventarc { grid-column: 2; grid-row: 1; }
    .obs-node-run { grid-column: 3; grid-row: 1; }
    .obs-conn-bq { grid-column: 4; grid-row: 1; }
    .obs-node-bq { grid-column: 5; grid-row: 1; }
    .obs-conn-agent { grid-column: 3; grid-row: 2; }
    .obs-node-agent { grid-column: 3; grid-row: 3; }

    .obs-hconn {
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 3px;
      color: #bdbdbd;
      transition: color 140ms ease;
    }

    .obs-hconn[data-status="active"] {
      color: var(--text-primary);
    }

    .obs-hconn[data-status="done"] {
      color: var(--green);
    }

    .obs-hconn[data-status="warning"] {
      color: var(--amber);
    }

    .obs-hconn[data-status="exception"] {
      color: var(--red);
    }

    .obs-conn-label {
      font-size: 11px;
      line-height: 14px;
      font-weight: 500;
      color: var(--text-muted);
      white-space: nowrap;
    }

    .obs-hconn[data-status="active"] .obs-conn-label,
    .obs-vconn[data-status="active"] .obs-conn-label {
      color: var(--text-primary);
    }

    .obs-hconn[data-status="done"] .obs-conn-label,
    .obs-vconn[data-status="done"] .obs-conn-label {
      color: var(--green);
    }

    .obs-hconn[data-status="warning"] .obs-conn-label,
    .obs-vconn[data-status="warning"] .obs-conn-label {
      color: var(--amber);
    }

    .obs-hconn[data-status="exception"] .obs-conn-label,
    .obs-vconn[data-status="exception"] .obs-conn-label {
      color: var(--red);
    }

    .obs-vconn {
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 8px;
      padding: 2px 0;
      color: #bdbdbd;
      transition: color 140ms ease;
    }

    .obs-vconn[data-status="active"] {
      color: var(--text-primary);
    }

    .obs-vconn[data-status="done"] {
      color: var(--green);
    }

    .obs-vconn[data-status="warning"] {
      color: var(--amber);
    }

    .obs-vconn[data-status="exception"] {
      color: var(--red);
    }

    .obs-node {
      display: flex;
      flex-direction: column;
      gap: 4px;
      padding: 10px 12px;
      border: 1px solid var(--border);
      border-radius: var(--radius-control);
      background: var(--bg);
      min-width: 0;
      transition: border-color 140ms ease, background-color 140ms ease;
    }

    .obs-node[data-status="active"] {
      border-color: var(--border-strong);
      background: var(--surface-subtle);
    }

    .obs-node[data-status="done"] {
      border-color: #bbf7d0;
      background: var(--green-bg);
    }

    .obs-node[data-status="warning"] {
      border-color: #fde68a;
      background: var(--amber-bg);
    }

    .obs-node[data-status="exception"] {
      border-color: #fecaca;
      background: var(--red-bg);
    }

    .obs-node-top {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
    }

    .obs-node-name {
      font-size: 13px;
      line-height: 18px;
      font-weight: 500;
      color: var(--text-primary);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .obs-node-icon {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 14px;
      height: 14px;
      flex-shrink: 0;
      color: var(--text-muted);
    }

    .obs-node[data-status="done"] .obs-node-icon {
      color: var(--green);
    }

    .obs-node[data-status="warning"] .obs-node-icon {
      color: var(--amber);
    }

    .obs-node[data-status="exception"] .obs-node-icon {
      color: var(--red);
    }

    .obs-node-detail {
      font-size: 12px;
      line-height: 16px;
      color: var(--text-muted);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .obs-node[data-status="active"] .obs-node-detail {
      color: var(--text-primary);
      font-weight: 500;
    }

    .obs-node[data-status="done"] .obs-node-detail {
      color: var(--green);
    }

    .obs-node[data-status="warning"] .obs-node-detail {
      color: var(--amber);
      font-weight: 500;
    }

    .obs-node[data-status="exception"] .obs-node-detail {
      color: var(--red);
    }

    .node-spinner {
      width: 12px;
      height: 12px;
      border-radius: 50%;
      border: 1.5px solid #d4d4d4;
      border-top-color: var(--text-primary);
      animation: spin 0.7s linear infinite;
    }

    @media (prefers-reduced-motion: reduce) {
      .node-spinner {
        animation: none;
      }
    }

    @media (max-width: 720px) {
      .obs-kpis {
        grid-template-columns: repeat(2, minmax(0, 1fr));
      }

      .obs-kpi {
        border-right: 0;
        padding-right: 0;
      }

      .obs-flow {
        grid-template-columns: 1fr;
        gap: 8px;
      }

      .obs-node-gcs,
      .obs-node-run,
      .obs-node-agent,
      .obs-node-bq {
        grid-column: 1;
        grid-row: auto;
      }

      .obs-hconn,
      .obs-vconn {
        display: none;
      }
    }

    @media (max-width: 720px) {
      .page {
        padding: 32px 16px 48px;
      }

      .options-grid {
        grid-template-columns: 1fr;
      }

      table {
        table-layout: auto;
      }

      tbody th, tbody td {
        width: auto;
      }
    }
  </style>
</head>
<body>
  <main class="page">
    <header>
      <div>
        <h1>Northstar Freight <span class="title-sep">·</span> <span class="title-state">Current State</span></h1>
        <p class="lede">Select a vendor invoice to reconcile against purchase orders.</p>
      </div>
      <button id="reset-btn" type="button" class="btn-secondary">Reset demo</button>
    </header>

    <section aria-labelledby="selector-heading">
      <p id="selector-heading" class="selector-label">Vendor invoices</p>
      <div class="options-grid" role="radiogroup" aria-labelledby="selector-heading">
        ${optionsHtml}
      </div>

      <div class="actions">
        <button id="reconcile-btn" type="button" class="btn-primary">
          <span id="btn-spinner" class="spinner" aria-hidden="true" hidden></span>
          <span id="btn-label">Reconcile</span>
        </button>
        <label class="outage-toggle">
          <input id="simulate-outage" type="checkbox" />
          <span>Simulate Gemini outage</span>
          <span id="outage-pill" class="outage-pill" hidden>No failover</span>
        </label>
        <span id="run-status" class="run-status" role="status" aria-live="polite"></span>
      </div>
    </section>

    <section id="result-section" class="result-section" aria-live="polite">
      <div id="verdict" class="verdict">
        <span class="verdict-placeholder">Select a vendor invoice above and press Reconcile to view extracted fields against the purchase order.</span>
      </div>

      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th scope="col">Field</th>
              <th scope="col">Extracted invoice</th>
              <th scope="col">Purchase order</th>
            </tr>
          </thead>
          <tbody id="comparison-body">
            <tr><th scope="row">Document ID</th><td><span class="placeholder-dash">-</span></td><td><span class="placeholder-dash">-</span></td></tr>
            <tr><th scope="row">PO reference</th><td><span class="placeholder-dash">-</span></td><td><span class="placeholder-dash">-</span></td></tr>
            <tr><th scope="row">Vendor</th><td><span class="placeholder-dash">-</span></td><td><span class="placeholder-dash">-</span></td></tr>
            <tr><th scope="row">Amount</th><td><span class="placeholder-dash">-</span></td><td><span class="placeholder-dash">-</span></td></tr>
            <tr><th scope="row">Currency</th><td><span class="placeholder-dash">-</span></td><td><span class="placeholder-dash">-</span></td></tr>
          </tbody>
        </table>
      </div>

      <div class="outcome-slot">
        <div id="outcome-message" class="outcome-message is-idle">Awaiting reconciliation.</div>
      </div>
    </section>
  </main>

  <aside id="obs-drawer" class="obs-drawer" aria-label="Observability panel">
    <button
      id="obs-toggle"
      type="button"
      class="obs-toggle"
      aria-expanded="false"
      aria-controls="obs-body"
    >
      <span class="obs-toggle-inner">
        <span class="obs-toggle-left">
          <svg class="obs-chevron" width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <path d="M4 10L8 6L12 10" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
          <span class="obs-title">Observability</span>
        </span>
        <span id="obs-toggle-action" class="obs-toggle-action">Open</span>
      </span>
    </button>

    <div id="obs-body" class="obs-body" hidden>
      <div class="obs-body-inner">
        <div class="obs-invoice-row">
          <span class="obs-invoice-label">Invoice:</span>
          <span id="obs-invoice-id" class="obs-invoice-value">None</span>
        </div>

        <div class="obs-kpis">
          <div class="obs-kpi">
            <div class="obs-kpi-label">Reconciliation Cost</div>
            <div class="obs-kpi-value">$20,000 / mo</div>
          </div>
          <div class="obs-kpi">
            <div class="obs-kpi-label">Reconciliation Time</div>
            <div class="obs-kpi-value">330 hrs / mo</div>
          </div>
          <div class="obs-kpi">
            <div class="obs-kpi-label">Approval Cycle</div>
            <div class="obs-kpi-value">11 days</div>
          </div>
          <div class="obs-kpi">
            <div class="obs-kpi-label">Eng Maintenance Time</div>
            <div class="obs-kpi-value">35 hrs / mo</div>
          </div>
        </div>

        <div class="obs-pipeline-header">
          <span class="obs-pipeline-label">Active systems</span>
          <span id="obs-pipeline-hint" class="obs-pipeline-hint">Select an invoice and press Reconcile to trace execution</span>
        </div>

        <div class="obs-flow" role="list" aria-label="Reconciliation system architecture">
          <div class="obs-node obs-node-gcs" role="listitem" data-stage="gcs" data-status="idle">
            <div class="obs-node-top">
              <span class="obs-node-name">Cloud Storage</span>
              <span class="obs-node-icon" aria-hidden="true"></span>
            </div>
            <span class="obs-node-detail">Idle</span>
          </div>

          <div class="obs-hconn obs-conn-eventarc" data-conn="eventarc" data-status="idle" aria-hidden="true">
            <span class="obs-conn-label">Eventarc</span>
            <svg width="64" height="12" viewBox="0 0 64 12" fill="none">
              <path d="M2 6H58" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>
              <path d="M55 2.5L61 6L55 9.5Z" fill="currentColor"/>
            </svg>
          </div>

          <div class="obs-node obs-node-run" role="listitem" data-stage="cloud_run" data-status="idle">
            <div class="obs-node-top">
              <span class="obs-node-name">Cloud Run</span>
              <span class="obs-node-icon" aria-hidden="true"></span>
            </div>
            <span class="obs-node-detail">Idle</span>
          </div>

          <div class="obs-hconn obs-conn-bq" data-conn="bigquery" data-status="idle" aria-hidden="true">
            <span class="obs-conn-label">PO &amp; Save</span>
            <svg width="64" height="12" viewBox="0 0 64 12" fill="none">
              <path d="M9 2.5L3 6L9 9.5Z" fill="currentColor"/>
              <path d="M9 6H55" stroke="currentColor" stroke-width="1.4"/>
              <path d="M55 2.5L61 6L55 9.5Z" fill="currentColor"/>
            </svg>
          </div>

          <div class="obs-node obs-node-bq" role="listitem" data-stage="bigquery" data-status="idle">
            <div class="obs-node-top">
              <span class="obs-node-name">BigQuery</span>
              <span class="obs-node-icon" aria-hidden="true"></span>
            </div>
            <span class="obs-node-detail">Idle</span>
          </div>

          <div class="obs-vconn obs-conn-agent" data-conn="agent_platform" data-status="idle" aria-hidden="true">
            <svg width="12" height="28" viewBox="0 0 12 28" fill="none">
              <path d="M2.5 7L6 1.5L9.5 7Z" fill="currentColor"/>
              <path d="M6 7V21" stroke="currentColor" stroke-width="1.4"/>
              <path d="M2.5 21L6 26.5L9.5 21Z" fill="currentColor"/>
            </svg>
            <span class="obs-conn-label">Direct call · No failover</span>
          </div>

          <div class="obs-node obs-node-agent" role="listitem" data-stage="agent_platform" data-status="idle">
            <div class="obs-node-top">
              <span class="obs-node-name">Agent Platform</span>
              <span class="obs-node-icon" aria-hidden="true"></span>
            </div>
            <span class="obs-node-detail">Gemini Flash</span>
          </div>
        </div>
      </div>
    </div>
  </aside>

  <script>
    (function () {
      var options = Array.prototype.slice.call(document.querySelectorAll('.option'));
      var resetBtn = document.getElementById('reset-btn');
      var reconcileBtn = document.getElementById('reconcile-btn');
      var simulateOutageEl = document.getElementById('simulate-outage');
      var outagePillEl = document.getElementById('outage-pill');
      var btnSpinner = document.getElementById('btn-spinner');
      var btnLabel = document.getElementById('btn-label');
      var runStatus = document.getElementById('run-status');
      var resultSection = document.getElementById('result-section');
      var verdictEl = document.getElementById('verdict');
      var comparisonBody = document.getElementById('comparison-body');
      var outcomeMessage = document.getElementById('outcome-message');
      var obsDrawer = document.getElementById('obs-drawer');
      var obsToggle = document.getElementById('obs-toggle');
      var obsBody = document.getElementById('obs-body');
      var obsToggleAction = document.getElementById('obs-toggle-action');
      var obsInvoiceId = document.getElementById('obs-invoice-id');
      var obsPipelineHint = document.getElementById('obs-pipeline-hint');
      var sampleInvoiceIds = {
        'inv-101': 'INV-101',
        'inv-103': 'INV-103',
        'inv-102': 'INV-102',
        'inv-109': 'INV-109',
      };
      var stageNodes = {
        gcs: document.querySelector('[data-stage="gcs"]'),
        cloud_run: document.querySelector('[data-stage="cloud_run"]'),
        agent_platform: document.querySelector('[data-stage="agent_platform"]'),
        bigquery: document.querySelector('[data-stage="bigquery"]'),
      };
      var connNodes = {
        eventarc: document.querySelector('[data-conn="eventarc"]'),
        agent_platform: document.querySelector('[data-conn="agent_platform"]'),
        bigquery: document.querySelector('[data-conn="bigquery"]'),
      };
      var stageLabels = {
        gcs: 'Cloud Storage',
        eventarc: 'Eventarc',
        cloud_run: 'Cloud Run',
        agent_platform: 'Agent Platform',
        bigquery: 'BigQuery',
      };

      obsToggle.addEventListener('click', function () {
        var open = !obsDrawer.classList.contains('is-open');
        obsDrawer.classList.toggle('is-open', open);
        obsBody.hidden = !open;
        obsToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
        obsToggleAction.textContent = open ? 'Close' : 'Open';
        if (open) {
          requestAnimationFrame(function () {
            window.scrollTo({
              top: document.documentElement.scrollHeight,
              behavior: 'smooth',
            });
          });
        }
      });

      function stageIconHtml(status) {
        if (status === 'active') {
          return '<span class="node-spinner"></span>';
        }
        if (status === 'done') {
          return '<svg width="13" height="13" viewBox="0 0 16 16" fill="none"><path d="M3.5 8.5L6.5 11.5L12.5 4.5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';
        }
        if (status === 'warning') {
          return '<svg width="13" height="13" viewBox="0 0 16 16" fill="none"><path d="M8 2.2L14.2 13H1.8L8 2.2Z" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/><path d="M8 6.3V9.3" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/><circle cx="8" cy="11.3" r="0.8" fill="currentColor"/></svg>';
        }
        if (status === 'exception') {
          return '<svg width="13" height="13" viewBox="0 0 16 16" fill="none"><path d="M4.5 4.5L11.5 11.5M11.5 4.5L4.5 11.5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';
        }
        return '<svg width="8" height="8" viewBox="0 0 8 8" fill="none"><circle cx="4" cy="4" r="2.5" fill="#d4d4d4"/></svg>';
      }

      function renderStages(stages) {
        if (!Array.isArray(stages)) return;
        var activeStage = null;
        var hasWarningOrError = false;
        var allDone = true;

        stages.forEach(function (st) {
          var el = stageNodes[st.id];
          if (el) {
            el.setAttribute('data-status', st.status);
            var iconEl = el.querySelector('.obs-node-icon');
            var detailEl = el.querySelector('.obs-node-detail');
            if (iconEl) iconEl.innerHTML = stageIconHtml(st.status);
            if (detailEl) detailEl.textContent = st.detail || 'Idle';
          }
          var connEl = connNodes[st.id];
          if (connEl) {
            connEl.setAttribute('data-status', st.status);
          }
          if (st.status === 'active') activeStage = st;
          if (st.status === 'warning' || st.status === 'exception') hasWarningOrError = true;
          if (st.status !== 'done' && st.status !== 'warning' && st.status !== 'exception') allDone = false;
        });

        if (activeStage) {
          var label = stageLabels[activeStage.id] || activeStage.id;
          obsPipelineHint.textContent = label + ' is active';
        } else if (hasWarningOrError) {
          var cloudRunWarn = stages.some(function (s) { return s.id === 'cloud_run' && s.status === 'warning'; });
          var agentFailed = stages.some(function (s) { return s.id === 'agent_platform' && s.status === 'exception'; });
          obsPipelineHint.textContent = cloudRunWarn
            ? 'Cloud Run failed JSON parsing after 3 retries'
            : (agentFailed
                ? 'Agent Platform failed with no failover'
                : 'Held for manual review');
        } else if (allDone && stages.length > 0) {
          obsPipelineHint.textContent = 'All systems completed';
        }
      }

      function resetStagesToUploading() {
        renderStages([
          { id: 'gcs', status: 'active', detail: 'Uploading PDF...' },
          { id: 'eventarc', status: 'idle', detail: 'Eventarc' },
          { id: 'cloud_run', status: 'idle', detail: 'Waiting' },
          { id: 'agent_platform', status: 'idle', detail: 'Gemini Flash' },
          { id: 'bigquery', status: 'idle', detail: 'Waiting' },
        ]);
      }

      function resetStagesToIdle() {
        obsInvoiceId.textContent = 'None';
        obsPipelineHint.textContent = 'Select an invoice and press Reconcile to trace execution';
        renderStages([
          { id: 'gcs', status: 'idle', detail: 'Idle' },
          { id: 'eventarc', status: 'idle', detail: 'Eventarc' },
          { id: 'cloud_run', status: 'idle', detail: 'Idle' },
          { id: 'agent_platform', status: 'idle', detail: 'Gemini Flash' },
          { id: 'bigquery', status: 'idle', detail: 'Idle' },
        ]);
      }

      function resetComparisonToIdle() {
        verdictEl.innerHTML =
          '<span class="verdict-placeholder">Select a vendor invoice above and press Reconcile to view extracted fields against the purchase order.</span>';
        comparisonBody.innerHTML =
          '<tr><th scope="row">Document ID</th><td><span class="placeholder-dash">-</span></td><td><span class="placeholder-dash">-</span></td></tr>' +
          '<tr><th scope="row">PO reference</th><td><span class="placeholder-dash">-</span></td><td><span class="placeholder-dash">-</span></td></tr>' +
          '<tr><th scope="row">Vendor</th><td><span class="placeholder-dash">-</span></td><td><span class="placeholder-dash">-</span></td></tr>' +
          '<tr><th scope="row">Amount</th><td><span class="placeholder-dash">-</span></td><td><span class="placeholder-dash">-</span></td></tr>' +
          '<tr><th scope="row">Currency</th><td><span class="placeholder-dash">-</span></td><td><span class="placeholder-dash">-</span></td></tr>';
        outcomeMessage.className = 'outcome-message is-idle';
        outcomeMessage.textContent = 'Awaiting reconciliation.';
      }

      resetStagesToIdle();

      var selectedId = 'inv-101';
      var isRunning = false;
      var isResetting = false;

      if (resetBtn) {
        resetBtn.addEventListener('click', async function () {
          if (isRunning || isResetting) return;
          isResetting = true;
          resetBtn.disabled = true;
          resetBtn.textContent = 'Resetting...';
          reconcileBtn.disabled = true;
          runStatus.classList.remove('is-error');
          runStatus.textContent = '';
          try {
            var res = await fetch('/reset-demo', {
              method: 'POST',
              headers: { 'Accept': 'application/json' },
            });
            if (!res.ok) {
              var errBody = await res.json().catch(function () { return {}; });
              throw new Error(errBody.error || 'Reset failed.');
            }
            if (simulateOutageEl) {
              simulateOutageEl.checked = false;
              if (outagePillEl) outagePillEl.hidden = true;
            }
            selectOption('inv-101', false);
            resetComparisonToIdle();
            resetStagesToIdle();
          } catch (err) {
            runStatus.classList.add('is-error');
            runStatus.textContent = err && err.message ? err.message : 'Reset failed.';
          } finally {
            isResetting = false;
            resetBtn.disabled = false;
            resetBtn.textContent = 'Reset demo';
            reconcileBtn.disabled = false;
          }
        });
      }

      if (simulateOutageEl && outagePillEl) {
        simulateOutageEl.addEventListener('change', function () {
          outagePillEl.hidden = !simulateOutageEl.checked;
        });
      }

      function selectOption(id, focusEl) {
        selectedId = id;
        options.forEach(function (el) {
          var active = el.getAttribute('data-sample-id') === id;
          el.classList.toggle('is-selected', active);
          el.setAttribute('aria-checked', active ? 'true' : 'false');
          el.setAttribute('tabindex', active ? '0' : '-1');
          if (active && focusEl) {
            el.focus();
          }
        });
      }

      options.forEach(function (el, idx) {
        el.addEventListener('click', function () {
          if (isRunning) return;
          selectOption(el.getAttribute('data-sample-id'), false);
        });
        el.addEventListener('keydown', function (e) {
          if (isRunning) return;
          if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
            e.preventDefault();
            var next = options[(idx + 1) % options.length];
            selectOption(next.getAttribute('data-sample-id'), true);
          } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
            e.preventDefault();
            var prev = options[(idx - 1 + options.length) % options.length];
            selectOption(prev.getAttribute('data-sample-id'), true);
          } else if (e.key === ' ' || e.key === 'Enter') {
            e.preventDefault();
            selectOption(el.getAttribute('data-sample-id'), false);
          }
        });
      });

      function escapeHtml(value) {
        return String(value == null ? '' : value)
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;')
          .replace(/"/g, '&quot;');
      }

      function formatMoney(value) {
        if (value == null || isNaN(Number(value))) return 'Not found';
        return '$' + Number(value).toLocaleString('en-US', {
          minimumFractionDigits: 2,
          maximumFractionDigits: 2,
        });
      }

      function iconSvg(matched) {
        if (matched) {
          return '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><circle cx="8" cy="8" r="7" stroke="currentColor" stroke-width="1.5"/><path d="M5 8.2L7 10.2L11.2 6" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';
        }
        return '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><circle cx="8" cy="8" r="7" stroke="currentColor" stroke-width="1.5"/><path d="M5.6 5.6L10.4 10.4M10.4 5.6L5.6 10.4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>';
      }

      function reasonPrefix(status, matched) {
        if (matched) return 'Matched';
        if (status === 'provider_outage') return 'Provider outage';
        if (status === 'over_threshold') return 'Over threshold';
        if (status === 'po_mismatch') return 'Amount mismatch';
        if (status === 'po_not_found') return 'PO not found';
        return 'Extraction failed';
      }

      function renderResult(result) {
        var inv = result.invoice || {};
        var po = result.purchaseOrder;
        var parseIssues = result.parseIssues || {};
        var isMatched = Boolean(result.matched);
        var isOutage = result.status === 'provider_outage';
        var isFailed = result.status === 'failed';
        var isExtractionError = isOutage || isFailed;
        var isThreshold = result.status === 'over_threshold';
        var isAmountMismatch = result.status === 'po_mismatch';
        var isMissingPo = !isExtractionError && (result.status === 'po_not_found' || !po);

        var badgeClass = isMatched ? 'is-matched' : 'is-mismatch';
        var statusText = isMatched ? 'Reconciled' : 'Not reconciled';
        var reasonLabel = reasonPrefix(result.status, isMatched);
        var reasonDetail = result.reason ? (reasonLabel + ': ' + result.reason) : reasonLabel;

        verdictEl.innerHTML =
          '<span class="verdict-badge ' + badgeClass + '">' + iconSvg(isMatched) + '<span>' + escapeHtml(statusText) + '</span></span>' +
          '<span class="verdict-reason">' + escapeHtml(reasonDetail) + '</span>';

        var notLookedUpHtml = '<span class="muted-val">Not looked up</span>';
        var unavailableHtml = '<span class="diff-cell is-mismatch">Unavailable (503)</span>';

        var amountLeftHtml = '<span class="num">' + escapeHtml(formatMoney(inv.totalAmount)) + '</span>';
        var amountRightHtml = isExtractionError
          ? notLookedUpHtml
          : (po ? '<span class="num">' + escapeHtml(formatMoney(po.expectedAmount)) + '</span>' : '<span class="muted-val">Not found</span>');

        if (isOutage) {
          amountLeftHtml = unavailableHtml;
        } else if (isFailed) {
          amountLeftHtml =
            '<span class="diff-cell is-mismatch">' +
            escapeHtml(parseIssues.amount || 'Unparseable amount') +
            '</span>';
        } else if (isAmountMismatch && inv.totalAmount != null && po) {
          var diff = Number(inv.totalAmount) - Number(po.expectedAmount);
          var sign = diff >= 0 ? '+' : '-';
          var deltaLabel = sign + formatMoney(Math.abs(diff));
          amountLeftHtml =
            '<span class="diff-cell is-mismatch"><span class="num">' + escapeHtml(formatMoney(inv.totalAmount)) + '</span>' +
            '<span class="diff-note">(' + escapeHtml(deltaLabel) + ')</span></span>';
          amountRightHtml =
            '<span class="diff-cell is-mismatch"><span class="num">' + escapeHtml(formatMoney(po.expectedAmount)) + '</span></span>';
        } else if (isThreshold && inv.totalAmount != null) {
          var limitLabel = 'Exceeds $' + Number(result.thresholdUsd || 5000).toLocaleString('en-US') + ' limit';
          amountLeftHtml =
            '<span class="diff-cell is-threshold"><span class="num">' + escapeHtml(formatMoney(inv.totalAmount)) + '</span>' +
            '<span class="diff-note">' + escapeHtml(limitLabel) + '</span></span>';
        }

        var poRefLeftHtml = isOutage
          ? unavailableHtml
          : (isFailed && parseIssues.poRef
              ? '<span class="diff-cell is-mismatch">' + escapeHtml(parseIssues.poRef) + '</span>'
              : '<span class="mono">' + escapeHtml(inv.poNumber || 'Not found') + '</span>');
        var poRefRightHtml = isExtractionError
          ? notLookedUpHtml
          : (po ? '<span class="mono">' + escapeHtml(po.poNumber) + '</span>' : '<span class="diff-cell is-mismatch">No matching PO record</span>');
        if (isMissingPo) {
          poRefLeftHtml = '<span class="diff-cell is-mismatch"><span class="mono">' + escapeHtml(inv.poNumber || 'Missing') + '</span></span>';
        }

        var vendorMismatch = Boolean(
          po && inv.vendorName && po.vendorName &&
          inv.vendorName.trim().toLowerCase() !== po.vendorName.trim().toLowerCase()
        );
        var vendorLeftHtml = isOutage
          ? unavailableHtml
          : (vendorMismatch
              ? '<span class="diff-cell is-mismatch">' + escapeHtml(inv.vendorName) + '</span>'
              : escapeHtml(inv.vendorName || 'Not found'));
        var vendorRightHtml = isExtractionError
          ? notLookedUpHtml
          : (po
              ? (vendorMismatch ? '<span class="diff-cell is-mismatch">' + escapeHtml(po.vendorName) + '</span>' : escapeHtml(po.vendorName))
              : '<span class="muted-val">Not found</span>');

        var rows = [
          {
            field: 'Document ID',
            left: '<span class="mono">' + escapeHtml(inv.invoiceNumber || 'Not found') + '</span>',
            right: isExtractionError
              ? notLookedUpHtml
              : (po ? '<span class="mono">' + escapeHtml(po.poNumber) + '</span>' : '<span class="muted-val">Not found</span>'),
          },
          {
            field: 'PO reference',
            left: poRefLeftHtml,
            right: poRefRightHtml,
          },
          {
            field: 'Vendor',
            left: vendorLeftHtml,
            right: vendorRightHtml,
          },
          {
            field: 'Amount',
            left: amountLeftHtml,
            right: amountRightHtml,
          },
          {
            field: 'Currency',
            left: isOutage
              ? '<span class="muted-val">Not extracted</span>'
              : escapeHtml(inv.currency || 'USD'),
            right: isExtractionError
              ? notLookedUpHtml
              : (po ? escapeHtml(po.currency || 'USD') : '<span class="muted-val">Not found</span>'),
          },
        ];

        comparisonBody.innerHTML = rows.map(function (row) {
          return '<tr><th scope="row">' + escapeHtml(row.field) + '</th><td>' + row.left + '</td><td>' + row.right + '</td></tr>';
        }).join('');

        outcomeMessage.className =
          'outcome-message ' + (isMatched ? 'is-matched' : (isThreshold ? 'is-threshold' : 'is-mismatch'));
        outcomeMessage.textContent = isMatched
          ? 'Invoice sent for payment.'
          : 'Invoice has been held for manual review.';
      }

      async function pollForResult(gcsUri) {
        var deadline = Date.now() + 45000;
        while (Date.now() < deadline) {
          var res = await fetch('/reconcile-result?gcsUri=' + encodeURIComponent(gcsUri), {
            headers: { 'Accept': 'application/json' },
          });
          if (res.ok) {
            var payload = await res.json();
            if (payload && Array.isArray(payload.stages)) {
              renderStages(payload.stages);
            }
            if (payload && payload.ready && payload.result) {
              return payload.result;
            }
          }
          await new Promise(function (resolve) { setTimeout(resolve, 300); });
        }
        throw new Error('Timed out waiting for reconciliation to complete.');
      }

      reconcileBtn.addEventListener('click', async function () {
        if (isRunning || isResetting) return;
        isRunning = true;
        reconcileBtn.disabled = true;
        if (resetBtn) resetBtn.disabled = true;
        if (simulateOutageEl) simulateOutageEl.disabled = true;
        btnSpinner.hidden = false;
        btnLabel.textContent = 'Reconciling...';
        resultSection.classList.add('is-loading');
        runStatus.classList.remove('is-error');
        runStatus.textContent = 'Uploading invoice...';
        obsInvoiceId.textContent = sampleInvoiceIds[selectedId] || 'None';
        resetStagesToUploading();

        try {
          var triggerRes = await fetch('/reconcile-sample', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
            body: JSON.stringify({
              sampleId: selectedId,
              simulateOutage: Boolean(simulateOutageEl && simulateOutageEl.checked),
            }),
          });
          var triggerData = await triggerRes.json();
          if (!triggerRes.ok || !triggerData.gcsUri) {
            throw new Error(triggerData.error || 'Failed to upload invoice PDF.');
          }
          if (Array.isArray(triggerData.stages)) {
            renderStages(triggerData.stages);
          }

          runStatus.textContent = 'Reconciling invoice...';
          var result = await pollForResult(triggerData.gcsUri);
          renderResult(result);
          runStatus.textContent = '';
        } catch (err) {
          runStatus.classList.add('is-error');
          runStatus.textContent = err && err.message ? err.message : 'Reconciliation failed.';
        } finally {
          isRunning = false;
          reconcileBtn.disabled = false;
          if (resetBtn) resetBtn.disabled = false;
          if (simulateOutageEl) simulateOutageEl.disabled = false;
          btnSpinner.hidden = true;
          btnLabel.textContent = 'Reconcile';
          resultSection.classList.remove('is-loading');
        }
      });
    })();
  </script>
</body>
</html>`;
}
