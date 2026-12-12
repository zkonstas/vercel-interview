import { fetchDashboardFromGcp } from '@/lib/gcp-client';
import { getLocalPreviewSnapshot, isLocalPreview } from '@/lib/local-preview';

export async function GET() {
  if (isLocalPreview()) {
    return Response.json(getLocalPreviewSnapshot());
  }
  try {
    const snapshot = await fetchDashboardFromGcp();
    return Response.json(snapshot);
  } catch (err) {
    console.error('[api/dashboard] Failed to load GCP dashboard snapshot:', err);
    return Response.json({ error: (err as Error).message }, { status: 500 });
  }
}
