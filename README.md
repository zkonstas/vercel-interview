# Automated Vendor Invoice & Exception Triage (GCP + Vercel)

Reference architecture and live demo showing a phased modernization from a **100% Google Cloud baseline (Current State)** to a **Vercel-augmented durable AI triage architecture (Future State)** — keeping GCS, BigQuery, IAM, and internal PO/Ledger APIs on Google Cloud.

- **Future State (Vercel):** https://northstar-invoices.vercel.app
- **Current State (Cloud Run):** https://gcp-invoice-service-47508169859.us-central1.run.app

---

## Architecture Boundary

- **Stays on Google Cloud (`northstar-invoice-demo-2026`, `us-central1`):**
  - **Cloud Storage (GCS):** Private vendor PDF bucket (`OBJECT_FINALIZE` via Eventarc).
  - **BigQuery (`finance_recon`):** Append-only system of record — `purchase_orders` (7 POs: `PO-5001`–`PO-5004`, `PO-5006`–`PO-5008`), `invoice_ledger`, `invoice_exceptions`, `invoice_runs`, and `approval_events`.
  - **Cloud Run (`gcp-invoice-service`):** Serves the Current State baseline UI and acts as the Future State boundary API — generating 15-minute read-only GCS Signed URLs using IAM (`POST /intake-vercel`) and exposing BigQuery PO, Ledger, Approvals, and Dashboard endpoints behind bearer-token auth (demo; GCP IAM + Vercel OIDC Workload Identity Federation in production).
  - **Agent Platform (Vertex AI):** Remains the primary model provider (`google/gemini-3.5-flash`) behind Vercel AI Gateway via BYOK.
- **Added on Vercel (`web/`):**
  - **Vercel Workflows (`"use workflow"`, `"use step"`, `createHook()` / `resumeHook()`, Durable Streams `getWritable()` / `getReadable()`):** Durable orchestration with automatic retries, idempotent start hooks (`gcs:<objectName>`), zero-compute human approval pauses that survive page reloads and deployments, stateless workflow cancellation on reset, and real-time stage streaming.
  - **Vercel AI SDK (`generateText`, `Output.object(InvoiceSchema)`, `tool()`):** Single provider-agnostic Zod schema and `lookupPurchaseOrder` tool calling across the GCP boundary.
  - **Vercel AI Gateway (with Vertex BYOK):** Unified endpoint routing to `google/gemini-3.5-flash` via Google Vertex AI BYOK (preserving existing GCP committed spend at 0% Vercel markup) with automatic cross-provider failover to `openai/gpt-5-mini` and per-run cost/latency attribution.
  - **Next.js 16 on Fluid Compute:** Minimal Geist invoice reconciliation UI with 1-click sample PDFs, simulated Gemini outage toggle, durable **Human approvals required** table, stateless **Reset demo**, and a collapsible bottom **Observability** drawer showing live cross-cloud system activity.

---

## Repository Structure

- [`gcp-service/`](./gcp-service) — Cloud Run service (Current State direct Vertex AI pipeline + Future State Signed URL forwarder and append-only BigQuery boundary API).
- [`web/`](./web) — Next.js 16 Future State UI, Vercel Workflow (`src/workflows/invoice-reconciliation.ts`), AI SDK + AI Gateway integration, and Durable Stream API routes.
- [`sample-invoices/`](./sample-invoices) — Generated vendor invoice PDFs (`INV-101`–`INV-109`).
- [`part1-implementation-plan.md`](./part1-implementation-plan.md) & [`part2-implementation-plan.md`](./part2-implementation-plan.md) — Phased implementation specs for both stages.

---

## Side-by-Side Demo Scenarios (`northstar-invoice-demo-2026`, `us-central1`)

Both Current State and Future State use the exact same 4 vendor invoice PDFs plus the **`Simulate Gemini outage`** toggle:

| Scenario | Sample PDF | Current State (100% GCP Direct) | Future State (Vercel + GCP) |
|---|---|---|---|
| Clean match | `INV-101` (`PO-5001`, `$1,200.00`) | Auto-approved to `invoice_ledger` | Auto-approved via Vertex BYOK (`$0` Vercel markup) |
| Over `$5k` limit | `INV-103` (`PO-5003`, `$6,400.00`) | Unresolved in `invoice_exceptions` | Pauses at 0 CPU via `createHook()`; Approve/Reject resumes immediately |
| Amount mismatch | `INV-102` (`PO-5002`, `$3,850` vs `$3,200`) | Unresolved in `invoice_exceptions` | Highlights `+$650.00` delta; pauses durably for human review |
| Malformed invoice | `INV-109` (`PO-5008`, `USD 1,950.00` prose total) | Manual `JSON.parse()` fails 3 retries (yellow Cloud Run warning) | AI SDK `Output.object(Zod)` enforces numeric `1950`, matches `PO-5008`, and auto-approves |
| Provider outage | Any invoice + **`Simulate Gemini outage`** | Fails after 3 retries (`HTTP 503`, red Agent Platform, no failover) | AI Gateway automatically fails over to `openai/gpt-5-mini` (`fallback_used: true`) |
