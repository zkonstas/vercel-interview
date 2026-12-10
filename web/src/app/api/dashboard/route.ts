import { fetchDashboardFromGcp } from '@/lib/gcp-client';

export async function GET() {
  try {
    const snapshot = await fetchDashboardFromGcp();
    return Response.json(snapshot);
  } catch (err) {
    console.error('[api/dashboard] Failed to load GCP dashboard snapshot:', err);
    return Response.json({ error: (err as Error).message }, { status: 500 });
  }
}
