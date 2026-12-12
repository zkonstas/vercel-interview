# Automated Vendor Invoice & Exception Triage (GCP + Vercel)

Reference architecture and live demo showing a phased modernization from a **100% Google Cloud baseline (Part 1)** to a **Vercel-augmented durable AI triage architecture (Part 2)** — keeping GCS, BigQuery, IAM, and internal PO/Ledger APIs on Google Cloud.

**Live Demo:** https://northstar-invoices.vercel.app

---

## Architecture Boundary

- **Stays on Google Cloud (`northstar-invoice-demo-2026`, `us-central1`):**
  - **Cloud Storage (GCS):** Private vendor PDF bucket (`OBJECT_FINALIZE` via Eventarc).
  - **BigQuery (`finance_recon`):** System of record — `purchase_orders` (6 POs; `PO-9999` intentionally missing), `invoice_ledger`, `invoice_exceptions`, `invoice_runs`, and `approval_events`.
  - **Cloud Run (`gcp-invoice-service`):** Headless gatekeeper that generates 15-minute read-only GCS Signed URLs using IAM (`POST /intake-vercel`) and exposes BigQuery PO/Ledger/Approvals/Dashboard/Reset APIs behind bearer-token auth (demo; GCP IAM + Vercel OIDC Workload Identity Federation in production).
  - **Vertex AI:** Remains the primary model provider behind Vercel AI Gateway.
- **Added on Vercel (`web/`):**
  - **Vercel Workflows (`"use workflow"`, `"use step"`, `createHook()` / `resumeHook()`, Durable Streams `getWritable()` / `getReadable()`):** Durable orchestration with automatic retries, idempotent start hooks (`gcs:<objectName>`), zero-compute human approval pauses that survive page reloads and deployments, and real-time stage streaming.
  - **Vercel AI SDK (`generateText`, `Output.object(InvoiceSchema)`, `tool()`):** Single provider-agnostic Zod schema and `lookupPurchaseOrder` tool calling across the GCP boundary.
  - **Vercel AI Gateway (with Vertex BYOK):** Unified endpoint routing to `google/gemini-3.5-flash` via Google Vertex AI BYOK (preserving existing GCP committed spend at 0% Vercel markup) with automatic cross-provider failover to `openai/gpt-5-mini` and per-run cost/latency attribution.
  - **Next.js 16 on Fluid Compute:** Minimal Geist invoice reconciliation UI with 1-click sample PDFs, simulated Gemini outage toggle, durable **Human approvals required** table, one-click **Reset demo**, and a collapsible bottom **Observability** drawer showing live cross-cloud system activity.

---

## Repository Structure

- [`gcp-service/`](./gcp-service) — Cloud Run service (evolved from Part 1 direct Vertex AI runner into the Part 2 headless Signed URL forwarder + BigQuery boundary API).
- [`web/`](./web) — Next.js 16 Ops Triage UI, Vercel Workflow (`src/workflows/invoice-reconciliation.ts`), AI SDK + AI Gateway integration, and Durable Stream API routes.
- [`sample-invoices/`](./sample-invoices) — Generated vendor invoice PDFs (`INV-101`–`INV-108`).
- [`part1-implementation-plan.md`](./part1-implementation-plan.md) & [`part2-implementation-plan.md`](./part2-implementation-plan.md) — Phased implementation specs for both stages.

---

## Measured Results (`northstar-invoice-demo-2026`, `us-central1`)

### Part 1 Baseline (100% GCP Direct — Vertex AI `gemini-3.5-flash`)

| Sample PDF | Outcome | Total ms | Model Wait ms (% Idle) | Tokens (in / out) | Est. Cost |
|---|---|---:|---:|---:|---:|
| `INV-101-clean.pdf` | `invoice_ledger` (`auto_approved`) | 3,635 | 2,891 (80%) | 677 / 133 | $0.00054 |
| `INV-102-mismatch.pdf` | `invoice_exceptions` (`po_mismatch`, unresolved) | 3,308 | 2,794 (84%) | 677 / 189 | $0.00068 |
| `INV-103-over-threshold.pdf` | `invoice_exceptions` (`over_threshold`, unresolved) | 3,740 | 3,149 (84%) | 677 / 133 | $0.00054 |

### Part 2 Verified Flows (Vercel Augments GCP)

| Flow | Sample | Model / Provider | Outcome | Notes |
|---|---|---|---|---|
| Clean match | `INV-104` (`PO-5004`, `$1,200`) | `google/gemini-3.5-flash` (`vertex` BYOK) | `auto_approved` | AI SDK `lookupPurchaseOrder` → Cloud Run → BigQuery (`$0` Vercel BYOK) |
| Cross-provider failover | `INV-104` (Gemini Outage ON) | `openai/gpt-5-mini` (`azure`) | `auto_approved` | Automatic AI Gateway failover (`fallback_used: true`, `$0.00110`) |
| Durable human approval | `INV-106` (`PO-5006`, `$3,245.50` vs `$3,200`) | `google/gemini-3.5-flash` (`vertex` BYOK) | `approved_by_human` | Paused at zero compute via `createHook()`, resumed via `resumeHook()` |
| Over-threshold sign-off | `INV-107` (`PO-5007`, `$6,400` > `$5k`) | `google/gemini-3.5-flash` (`vertex` BYOK) | `approved_by_human` | Paused durably across reloads, written to `invoice_ledger` on approval |
| Missing PO | `INV-105` (`PO-9999`, `$890`) | `google/gemini-3.5-flash` (`vertex` BYOK) | `rejected` | Paused with missing-PO warning; rejected cleanly in audit log |
