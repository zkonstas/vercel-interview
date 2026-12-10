import type {
  ApprovalEvent,
  DashboardSnapshot,
  LedgerEntry,
  PurchaseOrder,
  RunTelemetry,
} from './schemas';

function getGcpConfig(): { baseUrl: string; token: string } {
  const baseUrl = (process.env.GCP_SERVICE_URL || '').replace(/\/+$/, '');
  const token = process.env.GCP_BRIDGE_TOKEN || '';
  if (!baseUrl || !token) {
    throw new Error('GCP_SERVICE_URL and GCP_BRIDGE_TOKEN environment variables are required');
  }
  return { baseUrl, token };
}

async function gcpFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  const { baseUrl, token } = getGcpConfig();
  const res = await fetch(`${baseUrl}${path}`, {
    ...init,
    cache: 'no-store',
    headers: {
      authorization: `Bearer ${token}`,
      ...(init.headers || {}),
    },
  });

  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`GCP Cloud Run ${path} returned HTTP ${res.status}: ${body.slice(0, 300)}`);
  }

  return (await res.json()) as T;
}

export async function lookupPurchaseOrderFromGcp(
  poNumber: string
): Promise<PurchaseOrder | null> {
  const { baseUrl, token } = getGcpConfig();
  const res = await fetch(`${baseUrl}/pos/${encodeURIComponent(poNumber)}`, {
    cache: 'no-store',
    headers: { authorization: `Bearer ${token}` },
  });

  if (res.status === 404) {
    return null;
  }
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`GCP PO lookup failed (HTTP ${res.status}): ${body.slice(0, 200)}`);
  }

  const data = (await res.json()) as { found: boolean; po?: PurchaseOrder };
  return data.found && data.po ? data.po : null;
}

export async function recordLedgerAndRunOnGcp(payload: {
  ledger?: LedgerEntry;
  run: RunTelemetry;
}): Promise<void> {
  await gcpFetch<{ ok: boolean }>('/ledger', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

export async function recordApprovalEventOnGcp(event: ApprovalEvent): Promise<void> {
  await gcpFetch<{ ok: boolean }>('/approvals', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(event),
  });
}

export async function fetchDashboardFromGcp(): Promise<DashboardSnapshot> {
  return gcpFetch<DashboardSnapshot>('/dashboard');
}

export async function resetDemoOnGcp(): Promise<DashboardSnapshot> {
  const res = await gcpFetch<{ ok: boolean; data: DashboardSnapshot }>('/reset', {
    method: 'POST',
  });
  return res.data;
}

export async function uploadPdfToGcpBucket(
  fileBuffer: Buffer,
  filename: string
): Promise<{ bucket: string; name: string; gcsUri: string }> {
  const { baseUrl } = getGcpConfig();
  const form = new FormData();
  const blob = new Blob([new Uint8Array(fileBuffer)], { type: 'application/pdf' });
  form.append('invoice', blob, filename);

  const res = await fetch(`${baseUrl}/upload`, {
    method: 'POST',
    headers: { accept: 'application/json' },
    body: form,
  });

  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`Upload to Cloud Run failed (HTTP ${res.status}): ${body.slice(0, 200)}`);
  }

  return (await res.json()) as { bucket: string; name: string; gcsUri: string };
}
