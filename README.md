# Automated Vendor Invoice & Exception Triage (GCP + Vercel)

Reference architecture and live demo showing a phased modernization from a **100% Google Cloud baseline (Part 1)** to a **Vercel-augmented durable AI triage architecture (Part 2)**.

## Repository Structure

- [`gcp-service/`](./gcp-service) — **Part 1 (Current State — 100% GCP):** Single Cloud Run service serving a minimal PDF upload UI (`GET /`), uploading PDFs to Cloud Storage (`POST /upload`), and handling Eventarc `OBJECT_FINALIZE` notifications (`POST /intake`) via short-lived GCS Signed URLs, direct Vertex AI (`gemini-3.5-flash`) calls with hand-rolled retries, and BigQuery reconciliation (`purchase_orders`, `invoice_ledger`, `invoice_exceptions`, `invoice_runs`).
- [`sample-invoices/`](./sample-invoices) — 3 generated test PDFs (`INV-101-clean.pdf`, `INV-102-mismatch.pdf`, `INV-103-over-threshold.pdf`).
- [`part1-implementation-plan.md`](./part1-implementation-plan.md) — Part 1 architecture, GCP resource setup, and baseline telemetry schema.

## Part 1 Measured Baseline (`northstar-invoice-demo-2026`, `us-central1`)

| Sample PDF | Outcome | Total ms | Model Wait ms (% Idle) | Tokens (in / out) | Est. Cost |
|---|---|---:|---:|---:|---:|
| `INV-101-clean.pdf` | `invoice_ledger` (`auto_approved`) | 3,635 | 2,891 (80%) | 677 / 133 | $0.00054 |
| `INV-102-mismatch.pdf` | `invoice_exceptions` (`po_mismatch`) | 3,308 | 2,794 (84%) | 677 / 189 | $0.00068 |
| `INV-103-over-threshold.pdf` | `invoice_exceptions` (`over_threshold`) | 3,740 | 3,149 (84%) | 677 / 133 | $0.00054 |

## Next: Part 2 (Target State on Vercel)

Layering **Next.js (Fluid Compute) + Vercel Workflows + AI SDK + AI Gateway** on top of this GCP backend to replace the `invoice_exceptions` dead-end with durable human-in-the-loop approvals, automatic cross-provider failover, and unified run telemetry—while keeping GCS, BigQuery, Vertex AI (primary), and the Cloud Run PO/Ledger API on Google Cloud.
