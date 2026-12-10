import { resetDemoOnGcp } from '@/lib/gcp-client';

export async function POST() {
  try {
    const data = await resetDemoOnGcp();
    return Response.json({ ok: true, data });
  } catch (err) {
    return Response.json({ ok: false, error: (err as Error).message }, { status: 500 });
  }
}
