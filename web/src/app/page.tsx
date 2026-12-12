import { TriageDashboard } from '@/components/TriageDashboard';
import { fetchDashboardFromGcp } from '@/lib/gcp-client';
import { getLocalPreviewSnapshot, isLocalPreview } from '@/lib/local-preview';
import type { DashboardSnapshot } from '@/lib/schemas';

export const dynamic = 'force-dynamic';

export default async function HomePage() {
  if (isLocalPreview()) {
    return <TriageDashboard initialData={getLocalPreviewSnapshot()} initialError={null} />;
  }

  let initialData: DashboardSnapshot = {
    purchaseOrders: [],
    pendingApprovals: [],
    ledger: [],
    exceptions: [],
    runs: [],
    comparison: [],
  };
  let initialError: string | null = null;

  try {
    initialData = await fetchDashboardFromGcp();
  } catch (err) {
    initialError = (err as Error).message;
  }

  return <TriageDashboard initialData={initialData} initialError={initialError} />;
}
