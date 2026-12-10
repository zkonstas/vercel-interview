# Part 1 Implementation Plan — Current State (100% GCP Baseline)

> **Purpose:** Build and deploy the **"Before" (Current State)** invoice reconciliation pipeline entirely on Google Cloud—with **no Vercel components and no Vercel-specific APIs yet**. This serves as both a working baseline and the source of truth for pre-migration latency, failure, and cost metrics.

---

## 1. Architecture Summary (Part 1 Only)

```mermaid
flowchart LR
    UI["Built-in HTML Upload UI\n(Served by Cloud Run GET /)"] -- "POST /upload" --> GCS["Cloud Storage (GCS)\nnorthstar-invoices-<project>"]
    GCS -- "Eventarc\n(OBJECT_FINALIZE)" --> INTAKE["Cloud Run: POST /intake\n(Generate Signed URL + Direct Gemini Call +\nManual Retries + BigQuery Recon)"]
    INTAKE <--> VAI["Vertex AI\n(Gemini 3.5 Flash — Direct Call)"]
    INTAKE --> BQ_PO["BigQuery\nfinance_recon.purchase_orders (Read)"]
    INTAKE --> BQ_LEDGER["BigQuery\nfinance_recon.invoice_ledger (Auto-Approved)"]
    INTAKE --> BQ_EXC["BigQuery\nfinance_recon.invoice_exceptions (Manual Review)"]
    INTAKE --> BQ_RUNS["BigQuery\nfinance_recon.invoice_runs (Baseline Telemetry)"]
```

### Design Constraints Locked In
- **Pure GCP baseline:** Designed without Vercel in mind. Do **not** expose `GET /pos/:id` or `POST /ledger` HTTP routes in Part 1—Cloud Run calls BigQuery helper functions directly in-process.
- **Event-driven intake via Eventarc:** `POST /upload` only writes the PDF to GCS; it does **not** invoke processing inline. GCS emits an `OBJECT_FINALIZE` event that **Eventarc** delivers asynchronously to `POST /intake` on the same Cloud Run service.
- **Direct Gemini call + hand-rolled retries:** Cloud Run generates a short-lived GCS Signed URL for the uploaded object, fetches the PDF, and calls Gemini on Vertex AI directly with manual retry logic and raw JSON parsing (intentionally demonstrating current-state friction).
- **Single Cloud Run service (`gcp-invoice-service`):** Keeps deployment and local testing simple with just **3 HTTP routes**.

---

## 2. Project Layout

Create inside `gcp-service/`:

```text
gcp-service/
├── package.json
├── tsconfig.json
├── Dockerfile
├── .env.example
├── src/
│   ├── index.ts          # Express server: GET /, POST /upload, POST /intake
│   ├── gcs.ts            # Upload to GCS + generate short-lived Signed URL + fetch bytes
│   ├── gemini.ts         # Direct Vertex AI Gemini call + hand-rolled retry loop + token usage
│   ├── bigquery.ts       # PO lookup + inserts into invoice_ledger, invoice_exceptions, invoice_runs
│   ├── reconcile.ts      # Deterministic PO comparison & $5,000 threshold rules
│   └── ui.ts             # Minimal HTML page (PDF upload form + live BigQuery tables readout)
└── scripts/
    ├── setup-gcp.sh      # Idempotent GCP resource & IAM provisioning script
    └── generate-pdfs.ts  # Generates 3 sample invoice PDFs for testing
```

*(Runtime: Node.js 22 + TypeScript so Part 1 and Part 2 share one language and toolchain. Uses `@google-cloud/storage`, `@google-cloud/bigquery`, `@google/genai` with Vertex AI mode, `express`, and `multer`.)*

---

## 3. GCP Resource Provisioning (`scripts/setup-gcp.sh`)

Target region: `us-central1` (or `us-east1` — keep GCS, BigQuery, Eventarc, Vertex AI, and Cloud Run in the **same single region**).

### 3.1 Enable Required APIs
```bash
gcloud services enable \
  run.googleapis.com \
  storage.googleapis.com \
  bigquery.googleapis.com \
  aiplatform.googleapis.com \
  eventarc.googleapis.com \
  cloudbuild.googleapis.com \
  artifactregistry.googleapis.com \
  --project="$PROJECT_ID"
```

### 3.2 Service Account & IAM Roles
Create a dedicated user-managed service account `invoice-service-sa@${PROJECT_ID}.iam.gserviceaccount.com` and grant:
- `roles/storage.objectAdmin` (write uploaded PDFs to bucket + read objects)
- `roles/iam.serviceAccountTokenCreator` (self-sign GCS Signed URLs without static JSON keys)
- `roles/bigquery.dataEditor` + `roles/bigquery.jobUser` (query `purchase_orders`, insert ledger/exceptions/runs)
- `roles/aiplatform.user` (call Gemini on Vertex AI)
- `roles/eventarc.eventReceiver` + `roles/run.invoker` (receive Eventarc GCS triggers)

Also grant the Cloud Storage service agent permission to publish Eventarc events:
```bash
GCS_SA="$(gcloud storage service-agent --project="$PROJECT_ID")"
gcloud projects add-iam-policy-binding "$PROJECT_ID" \
  --member="serviceAccount:${GCS_SA}" \
  --role="roles/pubsub.publisher"
```

### 3.3 Cloud Storage Bucket
```bash
gcloud storage buckets create "gs://northstar-invoices-${PROJECT_ID}" \
  --project="$PROJECT_ID" \
  --location="$REGION" \
  --uniform-bucket-level-access
```

### 3.4 BigQuery Dataset & Tables (`finance_recon`)

Create dataset `finance_recon` in the same region, then create **4 tables**:

1. **`finance_recon.purchase_orders`** *(Seeded reference data)*
   - `po_number STRING`, `vendor_name STRING`, `expected_amount FLOAT64`, `currency STRING`, `created_at TIMESTAMP`
   - **Seed rows:**
     - `PO-5001` | `Acme Freight Logistics` | `1200.00` | `USD` *(Clean match test)*
     - `PO-5002` | `Summit Cold Chain` | `3200.00` | `USD` *(Mismatch test: invoice bills `$3,850`)*
     - `PO-5003` | `Pacific Container Corp` | `6400.00` | `USD` *(Over `$5,000` threshold test)*

2. **`finance_recon.invoice_ledger`** *(Append-only log of auto-approved invoices)*
   - `run_id STRING`, `invoice_id STRING`, `po_number STRING`, `vendor_name STRING`, `invoice_amount FLOAT64`, `po_amount FLOAT64`, `status STRING`, `gcs_uri STRING`, `approved_by STRING`, `processed_at TIMESTAMP`

3. **`finance_recon.invoice_exceptions`** *(Unmatched, over-threshold, or failed invoices awaiting manual Finance review)*
   - `run_id STRING`, `invoice_id STRING`, `po_number STRING`, `vendor_name STRING`, `invoice_amount FLOAT64`, `po_amount FLOAT64`, `exception_reason STRING`, `raw_error STRING`, `gcs_uri STRING`, `created_at TIMESTAMP`

4. **`finance_recon.invoice_runs`** *(Apples-to-apples baseline telemetry shared with Part 2)*
   - `run_id STRING`
   - `invoice_id STRING`
   - `po_number STRING`
   - `gcs_uri STRING`
   - `pipeline_source STRING` *(always `"gcp_direct"` in Part 1; `"vercel_workflow"` in Part 2)*
   - `status STRING` *(`auto_approved` | `exception_manual` | `failed`)*
   - `total_duration_ms INT64`
   - `model_latency_ms INT64`
   - `human_wait_ms INT64` *(always `NULL` in Part 1)*
   - `model_provider STRING` *(`"vertex_ai"`)*
   - `model_version STRING` *(`"gemini-3.5-flash"`)*
   - `fallback_used BOOL` *(always `FALSE` in Part 1)*
   - `input_tokens INT64`
   - `output_tokens INT64`
   - `estimated_cost_usd FLOAT64`
   - `retry_count INT64`
   - `error_type STRING` *(`NULL` | `json_parse_error` | `rate_limit_429` | `po_mismatch` | `over_threshold` | `po_not_found`)*
   - `created_at TIMESTAMP`
   - `completed_at TIMESTAMP`

---

## 4. Cloud Run Service Routes & Logic

### Route 1: `GET /`
- Renders a minimal server-rendered HTML page:
  - File upload form (`POST /upload`, accepts `.pdf`) + quick download/links to the 3 generated test PDFs.
  - Auto-refreshing or button-refreshed summary tables querying the latest 20 rows from `invoice_ledger`, `invoice_exceptions`, and `invoice_runs` (showing duration, model wait ms, tokens, and estimated cost).

### Route 2: `POST /upload`
- Accepts a `multipart/form-data` PDF file.
- Saves it to `gs://northstar-invoices-${PROJECT_ID}/invoices/${timestamp}-${filename}`.
- Returns `200` / redirects back to `/` with a banner showing the GCS URI and noting that Eventarc will trigger processing asynchronously.
- **Important:** Does **not** call `/intake` or Gemini directly.

### Route 3: `POST /intake` *(Eventarc CloudEvent Handler)*
1. Parses the incoming Eventarc GCS `OBJECT_FINALIZE` payload (`bucket`, `name`) and ignores non-PDF objects.
2. Starts timers (`runStart`) and generates a `run_id` (UUID).
3. Calls GCS API (`file.getSignedUrl({ action: 'read', expires: Date.now() + 15 * 60 * 1000 })`) using the attached service account.
4. Downloads the PDF bytes from the Signed URL.
5. Calls **Vertex AI Gemini (`gemini-3.5-flash`)** directly with a hand-rolled retry loop (up to 3 attempts with backoff), timing `model_latency_ms`, capturing `usageMetadata` (`promptTokenCount`, `candidatesTokenCount`), computing `estimated_cost_usd`, and parsing JSON into `{ invoiceNumber, vendorName, poNumber, totalAmount }`.
6. Queries BigQuery `finance_recon.purchase_orders` for `poNumber`.
7. Applies reconciliation rules:
   - **Auto-approve** if PO exists, `Math.abs(invoiceAmount - poAmount) < 0.01`, and `invoiceAmount <= 5000` → insert into `invoice_ledger` (`status = "auto_approved"`).
   - **Exception** if PO not found, amount mismatch, `invoiceAmount > 5000`, or extraction failed after retries → insert into `invoice_exceptions` with exact `exception_reason`.
8. Always inserts the run telemetry record into `finance_recon.invoice_runs` with `pipeline_source = "gcp_direct"`.
9. Returns HTTP `200` to acknowledge the Eventarc event cleanly (preventing infinite redelivery loops on business exceptions).

---

## 5. Deployment & Eventarc Wiring

1. **Deploy Cloud Run service:**
   ```bash
   gcloud run deploy gcp-invoice-service \
     --source ./gcp-service \
     --region "$REGION" \
     --service-account "invoice-service-sa@${PROJECT_ID}.iam.gserviceaccount.com" \
     --set-env-vars "GCP_PROJECT_ID=${PROJECT_ID},GCP_REGION=${REGION},GCS_BUCKET=northstar-invoices-${PROJECT_ID},BQ_DATASET=finance_recon,GEMINI_MODEL=gemini-3.5-flash" \
     --allow-unauthenticated
   ```
   *(Note: `--allow-unauthenticated` is used for the demo upload UI; in production the UI doesn't exist on Cloud Run and `/intake` requires authenticated Eventarc IAM invocation.)*

2. **Create Eventarc trigger (GCS → Cloud Run `/intake`):**
   ```bash
   gcloud eventarc triggers create invoice-gcs-intake \
     --location="$REGION" \
     --destination-run-service=gcp-invoice-service \
     --destination-run-region="$REGION" \
     --destination-run-path=/intake \
     --event-filters="type=google.cloud.storage.object.v1.finalized" \
     --event-filters="bucket=northstar-invoices-${PROJECT_ID}" \
     --service-account="invoice-service-sa@${PROJECT_ID}.iam.gserviceaccount.com"
   ```

---

## 6. Verification Checklist (Definition of Done for Part 1)

1. Generate the 3 sample PDFs (`INV-101-clean.pdf`, `INV-102-mismatch.pdf`, `INV-103-over-threshold.pdf`).
2. Upload each PDF through the Cloud Run UI at `GET /`.
3. Verify all 3 PDFs appear in `gs://northstar-invoices-${PROJECT_ID}/invoices/`.
4. Verify Eventarc invokes `POST /intake` automatically for each upload (check Cloud Run logs).
5. Verify BigQuery outcomes:
   - `INV-101` (`$1,200` matching `PO-5001`) → lands in `invoice_ledger` (`auto_approved`).
   - `INV-102` (`$3,850` vs. `PO-5002` `$3,200`) → lands in `invoice_exceptions` (`po_mismatch`).
   - `INV-103` (`$6,400` matching `PO-5003`, > `$5,000`) → lands in `invoice_exceptions` (`over_threshold`).
   - All 3 runs appear in `invoice_runs` with `pipeline_source = "gcp_direct"`, `total_duration_ms`, `model_latency_ms`, `input_tokens`, `output_tokens`, and `estimated_cost_usd` populated.
6. Run the baseline summary query in BigQuery to capture pre-Vercel metrics.
