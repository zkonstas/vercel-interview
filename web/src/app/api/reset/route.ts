import { resetDemoOnGcp } from '@/lib/gcp-client';
import { isLocalPreview, resetLocalPreview } from '@/lib/local-preview';

export async function POST() {
  if (isLocalPreview()) {
    return Response.json({ ok: true, data: resetLocalPreview() });
  }
  try {
    const data = await resetDemoOnGcp();
    return Response.json({ ok: true, data });
  } catch (err) {
    return Response.json({ ok: false, error: (err as Error).message }, { status: 500 });
  }
}
