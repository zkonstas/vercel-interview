# Part 2 Implementation Plan — Target State (Vercel Augments GCP)

> **Purpose:** Layer **Vercel** (Next.js Ops Triage UI on Fluid Compute + Vercel Workflows + AI SDK + AI Gateway) on top of the live Part 1 GCP project (`northstar-invoice-demo-2026`). GCP remains the system of record (**GCS**, **BigQuery**, **Vertex AI** primary, and **Cloud Run** as a thin gatekeeper); Vercel replaces brittle retries, single-provider lock-in, and the `invoice_exceptions` dead-end with durable human-in-the-loop approvals, automatic failover, and a polished Ops UI.

---

## 1. Architecture Delta: What Changes from Part 1 → Part 2

```mermaid
flowchart LR
    subgraph GCP["Google Cloud (northstar-invoice-demo-2026 — Same Cloud Run Service)"]
        GCS["Cloud Storage (GCS)\nRaw Invoice PDFs"]
        CR["Cloud Run: gcp-invoice-service\n• POST /intake-vercel (NEW thin trigger)\n• GET /pos/:poNumber (NEW)\n• POST /ledger & /approvals (NEW)\n• GET / & POST /upload (KEPT)"]
        BQ["BigQuery: finance_recon\n• purchase_orders\n• invoice_ledger\n• invoice_runs (shared telemetry)\n• approval_events (NEW append-only)"]
        VAI["Vertex AI\nGemini 3.5 Flash (Primary)"]

        GCS -- "1. Eventarc\n(OBJECT_FINALIZE)" --> CR
        CR <--> BQ
    end

    subgraph VERCEL["Vercel (NEW: web/ Next.js App on Fluid Compute)"]
        WF["Vercel Workflows\n• 'use workflow' + 'use step'\n• createHook() / resumeHook()"]
        SDK["AI SDK v6\n• generateText + Output.object(Zod)\n• lookupPurchaseOrder tool"]
        GW["AI Gateway\n• Primary: google/gemini-3.5-flash\n• Fallback: anthropic/claude-sonnet-4.6"]
        UI["Polished Ops Triage UI\n(Next.js App Router + Tailwind)\n• Upload / Canned Triggers\n• Failover Toggle\n• Paused Approval Cards\n• Before vs. After Telemetry"]

        WF -- "3. Fetch Signed URL &\nExtract + Validate" --> SDK
        SDK --> GW
        WF -- "5. Pause on Exception\n(Zero Compute)" --> UI
        UI -- "6. Approve / Reject\n(resumeHook)" --> WF
    end

    FB["Fallback Provider\n(Anthropic Claude Sonnet 4.6)"]

    CR -- "2. POST /api/intake\n(gcsUri + Signed URL + Auth)" --> WF
    GW -- "Primary" --> VAI
    GW -. "Auto-Failover" .-> FB
    SDK -- "4. GET /pos/:poNumber\n(HTTPS + Auth)" --> CR
    WF -- "7. POST /ledger\n(Decision + Telemetry + Auth)" --> CR
```

---

## 2. Changes to Existing GCP Side (`gcp-service/` + BigQuery + Eventarc)

We keep the **exact same Cloud Run service (`gcp-invoice-service`)** and add thin, authenticated boundary endpoints while keeping `GET /`, `POST /upload`, and legacy `POST /intake` intact.

### 2.1 New BigQuery Table (Append-Only Approval State on GCP)
Add one lightweight append-only table in `northstar-invoice-demo-2026.finance_recon` (avoids streaming-buffer `UPDATE` errors and keeps all business state on GCP):
- **`finance_recon.approval_events`**
  - `run_id STRING NOT NULL`
  - `hook_token STRING NOT NULL`
  - `event_type STRING NOT NULL` *(`"paused"` | `"approved"` | `"rejected"`)*
  - `invoice_id STRING NOT NULL`
  - `po_number STRING`
  - `vendor_name STRING`
  - `invoice_amount FLOAT64`
  - `po_amount FLOAT64`
  - `reason STRING NOT NULL`
  - `details STRING`
  - `gcs_uri STRING NOT NULL`
  - `model_used STRING`
  - `fallback_used BOOL`
  - `cost_usd FLOAT64`
  - `reviewer STRING`
  - `review_note STRING`
  - `created_at TIMESTAMP NOT NULL`

*(Active paused items are queried cleanly with `QUALIFY ROW_NUMBER() OVER (PARTITION BY run_id ORDER BY created_at DESC) = 1` where `event_type = 'paused'`.)*

### 2.2 New Routes Added to `gcp-service/src/index.ts`
Protected by a shared bearer token middleware (`Authorization: Bearer <GCP_BRIDGE_TOKEN>`) for the demo *(production path: Vercel OIDC Federation `@vercel/oidc` → GCP Workload Identity Federation)*:

| Route | Auth | Purpose |
|---|---|---|
| `POST /intake-vercel` | Eventarc IAM | **Thin Eventarc forwarder:** parses `OBJECT_FINALIZE` event → generates a 15-min GCS Signed Read URL → `POST`s `{ bucket, objectName, gcsUri, signedUrl }` to `${VERCEL_APP_URL}/api/intake` with `Authorization: Bearer <GCP_BRIDGE_TOKEN>`. Does **not** call Gemini or BigQuery. |
| `GET /pos/:poNumber` | Bearer Token | Exposes existing `lookupPurchaseOrder()` over HTTPS for Vercel's AI SDK tool. Returns `200` with PO JSON or `404`. |
| `POST /ledger` | Bearer Token | Appends final reconciliation outcome (`auto_approved`, `approved_by_human`, or `rejected`) to `invoice_ledger` (when approved) and always logs apples-to-apples telemetry (`pipeline_source = "vercel_workflow"`, `human_wait_ms`, `fallback_used`, `model_provider`, `model_version`, tokens, cost) to `invoice_runs`. |
| `POST /approvals` | Bearer Token | Appends a `paused` / `approved` / `rejected` row to `finance_recon.approval_events` so paused workflows survive browser refreshes and Vercel redeployments. |
| `GET /dashboard` | Bearer Token | Returns JSON `{ purchaseOrders, pendingApprovals, ledger, exceptions, runs, comparison }` from BigQuery to power the Vercel Ops Triage UI. |
| `POST /api/upload` *(or existing `POST /upload`)* | Bearer Token / Form | Allow JSON response option (`Accept: application/json`) on `POST /upload` so the Vercel UI can upload PDFs cleanly into GCS without HTML redirects. |

### 2.3 Cloud Run Env Vars & Eventarc Update
- Add 2 new env vars to `gcp-invoice-service`:
  - `VERCEL_APP_URL=https://<your-vercel-app>.vercel.app`
  - `GCP_BRIDGE_TOKEN=<generated-random-secret>`
- Point the Eventarc trigger (`invoice-gcs-intake`) destination path to `/intake-vercel` (or create a second trigger / update path once Vercel is deployed and verified).

---

## 3. New Vercel Application (`web/`)

### 3.1 Project Layout
Create inside `web/`:

```text
web/
├── package.json
├── next.config.ts                # Wrapped with withWorkflow() from "workflow/next"
├── tsconfig.json
├── .env.example
├── src/
│   ├── app/
│   │   ├── layout.tsx            # App shell + clean typography
│   │   ├── page.tsx              # Server component fetching initial GCP dashboard state
│   │   ├── globals.css           # Tailwind CSS v4 styling
│   │   └── api/
│   │       ├── intake/route.ts           # Receives Cloud Run Eventarc forward -> start(invoiceWorkflow)
│   │       ├── demo-upload/route.ts      # Uploads user PDF or canned sample PDF to Cloud Run POST /upload
│   │       ├── approvals/resume/route.ts # Calls resumeHook(token, { approved, reviewer, note })
│   │       ├── dashboard/route.ts        # Proxies Cloud Run GET /dashboard for live UI refresh
│   │       └── settings/route.ts         # Persists demo failover toggle flag (in-memory/cookie/query)
│   ├── workflows/
│   │   └── invoice-reconciliation.ts     # "use workflow" + "use step" + createHook()
│   ├── lib/
│   │   ├── gcp-client.ts         # Typed HTTPS client to Cloud Run (PO lookup, ledger, approvals, upload)
│   │   ├── schemas.ts            # Zod schema for strict invoice extraction (InvoiceSchema)
│   │   └── canned-invoices.ts    # References to sample invoice PDFs for 1-click demo buttons
│   └── components/
│       ├── TriageDashboard.tsx   # Main interactive Ops Triage UI
│       ├── UploadBar.tsx         # Drag-and-drop PDF upload + 3 canned buttons + Failover toggle
│       ├── ApprovalQueue.tsx     # Paused workflow cards with side-by-side PO diff + Approve/Reject
│       ├── ComparisonStrip.tsx   # Live Part 1 (gcp_direct) vs Part 2 (vercel_workflow) KPIs
│       └── RunTelemetryTable.tsx # Per-run model, failover badge, latency, human wait, cost
```

### 3.2 Key Packages (`web/package.json`)
- `next`, `react`, `react-dom`, `tailwindcss`
- `ai` *(AI SDK v6 — `generateText`, `Output.object`, `tool`)*
- `workflow` *(Vercel Workflows — `"use workflow"`, `"use step"`, `createHook`, `start`, `resumeHook`, `withWorkflow`)*
- `zod` *(Strict runtime schema validation for extracted invoices)*
- `lucide-react` *(Crisp UI icons)*

---

## 4. Core Workflow & AI Design (`src/workflows/invoice-reconciliation.ts`)

Every I/O call runs inside a `"use step"` function (full Node.js access, automatic durable retries, cached replay), while `"use workflow"` handles pure orchestration and `createHook()` suspension:

1. **Step 1 — `extractInvoiceStep({ signedUrl, simulatePrimaryFailure })` (`"use step"`):**
   - Fetches the PDF bytes from the 15-minute GCS Signed URL.
   - Calls `generateText` via **AI SDK** with:
     - `model`: `'google/gemini-3.5-flash'` *(or when `simulatePrimaryFailure` is toggled on for the demo, targets an unavailable primary slug / forces fallback so **AI Gateway** genuinely executes the failover to `anthropic/claude-sonnet-4.6`!)*
     - `providerOptions: { gateway: { models: ['anthropic/claude-sonnet-4.6'] } }`
     - `output: Output.object({ schema: InvoiceSchema })` *(strict Zod validation — throws `NoObjectGeneratedError` on type/schema violations so Workflows retries cleanly!)*
     - `temperature: 0`
   - Captures `modelLatencyMs`, winning `modelId` / `provider`, `fallbackUsed`, `inputTokens`, `outputTokens`, and exact `costUsd` from AI Gateway response metadata.
2. **Step 2 — `lookupAndReconcileStep({ invoice })` (`"use step"`):**
   - Uses an **AI SDK tool** (`lookupPurchaseOrder`, using `inputSchema`) — or direct typed tool execution — calling Cloud Run `GET /pos/:poNumber` over HTTPS with `Authorization: Bearer <GCP_BRIDGE_TOKEN>`.
   - Applies deterministic reconciliation rules (`po_not_found`, `po_mismatch`, `over_threshold > $5,000`, or `auto_approved`).
3. **Branch A — Clean Match (`auto_approved`):**
   - **Step 3a — `recordOutcomeStep(...)` (`"use step"`):** Calls Cloud Run `POST /ledger` with `status: "auto_approved"`, `pipeline_source: "vercel_workflow"`, and full AI Gateway telemetry. Workflow completes immediately.
4. **Branch B — Exception (`po_mismatch`, `over_threshold`, `po_not_found`, or exhausted schema failure):**
   - Creates a typed hook: `using hook = createHook<{ approved: boolean; reviewer: string; note: string }>()`.
   - **Step 3b — `registerPendingApprovalStep({ runId, hookToken: hook.token, ... })` (`"use step"`):** Calls Cloud Run `POST /approvals` (`event_type: "paused"`) so the item immediately appears in the **Ops Triage UI** (and survives page reloads / deploys).
   - **Durable Pause (`await hook`):** Workflow suspends at **zero compute cost** until a human clicks **Approve** or **Reject** in the Ops Triage UI (which hits `POST /api/approvals/resume` → `resumeHook(hookToken, payload)`).
   - **Step 4 — `recordOutcomeStep(...)` (`"use step"`):** Calculates exact `human_wait_ms`, appends the resolved approval event (`POST /approvals`), and writes the final decision (`approved_by_human` or `rejected`) + telemetry to Cloud Run `POST /ledger` → BigQuery.

---

## 5. Polished Ops Triage UI Design (`web/src/components/`)

Clean, high-contrast operational interface:
1. **Top Header & Architecture Status Pill:** Shows live connection to `northstar-invoice-demo-2026` (`Cloud Run + GCS + BigQuery`) + Refresh button.
2. **Before vs. After KPI Comparison Strip:** Pulls live aggregates from `finance_recon.invoice_runs` comparing **Part 1 (`gcp_direct`)** vs. **Part 2 (`vercel_workflow`)** — Total Runs, Auto-Approved %, Avg Model Wait, Failovers Handled, and Total Model Cost.
3. **Invoice Intake & Demo Controls Panel:**
   - Drag-and-drop PDF upload box (writes to real GCS via Cloud Run `POST /upload`).
   - **3 one-click canned demo buttons** (drop real sample PDFs into GCS):
     1. `INV-104` — Clean Match (`PO-5004`, `$1,200`) → Auto-approves end-to-end.
     2. `INV-106` — Subtle Mismatch (`PO-5002`, `$3,245.50` vs `$3,200`) → Pauses for human approval.
     3. `INV-107` — Over Threshold (`PO-5003`, `$6,400` > `$5,000`) → Pauses for human approval.
   - **Simulated Primary Failover Toggle:** When enabled, triggers **AI Gateway** failover from `google/gemini-3.5-flash` to `anthropic/claude-sonnet-4.6` and highlights the winning fallback model + cost in the UI.
4. **Pending Human Approvals Queue (Hero Section):**
   - Side-by-side comparison cards: Extracted Invoice (`vendor`, `invoice #`, `PO #`, `billed amount`) vs. BigQuery PO (`expected amount`, exact `$` delta, exception reason badge).
   - Displays `workflow runId`, model used, cost, and a note *"Paused durably at zero compute — try refreshing the page!"*
   - Reviewer note input + **Approve & Write to Ledger** / **Reject** buttons (`resumeHook`).
5. **Reconciled Ledger & Unified Run Telemetry Tables:**
   - Tabs switching cleanly between **Approved Ledger (`invoice_ledger`)** and **Run Telemetry (`invoice_runs`)** with color-coded badges for `gcp_direct` vs. `vercel_workflow` and `Failover` runs.
6. **Full-Width Live Stage Tracker (Vercel Workflow Durable Streams):**
   - Spans the full width above the 2-column (**Controls | Observability**) workspace, showing all 5 stages across the GCP/Vercel boundary (`GCS Bucket` → `Eventarc / Cloud Run` → `AI SDK + AI Gateway` → `Rules & Human Hook` → `BigQuery Commit`).
   - **How live events arrive from Vercel (note):** Rather than outbound webhooks, Vercel Workflows uses native **Durable Streams** (`getWritable()` inside `"use step"` functions, backed by Redis stream storage on Vercel, consumed via `getRun(runId).getReadable()` in `GET /api/runs/[runId]/stream`).
   - `POST /api/intake` registers an atomic idempotency start hook (`start(..., { hook: { token: "gcs:<objectName>", minRetention: "1h" } })`) so duplicate Eventarc deliveries never spawn duplicate runs and `GET /api/runs/resolve` can immediately map the uploaded GCS object to its `runId`.
   - `vercel.json` sets `supportsCancellation: true` on `src/app/api/runs/[runId]/stream/route.ts` so disconnected browser tabs release the function immediately while the workflow and its durable stream continue independently.

---

## 6. Deployment & Environment Variables

### Vercel Project (`web/` root directory)
- Deploy via Vercel CLI (`vercel --prod`) or GitHub integration pointing to `github.com/zkonstas/invoice-reconciliation` (Root Directory: `web`).
- **Environment variables on Vercel:**
  - `GCP_SERVICE_URL=https://gcp-invoice-service-47508169859.us-central1.run.app`
  - `GCP_BRIDGE_TOKEN=<same shared secret as Cloud Run>`
  - `AI_GATEWAY_API_KEY=<optional for local dev; on Vercel, VERCEL_OIDC_TOKEN authenticates AI Gateway automatically>`
  - `APPROVAL_THRESHOLD_USD=5000`
- **Fluid Compute:** Enabled by default on new Vercel projects (Node.js runtime, no `runtime = 'edge'`).

---

## 7. End-to-End Verification Checklist (Definition of Done for Part 2)

1. **Clean Match (`INV-104`):** Click canned button (or upload PDF) → lands in GCS → Eventarc hits Cloud Run `/intake-vercel` → triggers Vercel Workflow → extracts via AI Gateway (`google/gemini-3.5-flash`) → calls Cloud Run `GET /pos/PO-5004` → auto-approves → writes to BigQuery `invoice_ledger` + `invoice_runs` (`pipeline_source = "vercel_workflow"`).
2. **Durable Human-in-the-Loop Pause (`INV-106` or `INV-107`):** Trigger invoice → Workflow pauses and card appears in **Pending Approvals** → **hard-refresh browser** (proves state survives) → click **Approve** → Workflow resumes (`resumeHook`), records `human_wait_ms`, and appends `approved_by_human` to BigQuery `invoice_ledger`.
3. **Real AI Gateway Failover:** Toggle **Simulate Primary Failure** ON → submit `INV-104` → AI Gateway automatically falls back to `anthropic/claude-sonnet-4.6` → run succeeds with `fallback_used = true`, winning model, latency, and cost displayed in the UI and BigQuery.
4. **Before vs. After Query:** Confirm the KPI strip displays real measured rows side-by-side for `gcp_direct` (Part 1) and `vercel_workflow` (Part 2).
5. **Git History:** Commit Part 2 cleanly (`feat(part2): add Vercel Workflows, AI SDK, AI Gateway, and Ops Triage UI`) and push to `github.com/zkonstas/invoice-reconciliation`.
