import { resumeHook } from 'workflow/api';

/**
 * Resumes a durably paused Vercel Workflow via its hook token when a Finance Ops
 * reviewer clicks Approve or Reject in the Ops Triage UI.
 */
export async function POST(request: Request) {
  try {
    const body = (await request.json()) as {
      hookToken?: string;
      approved?: boolean;
      reviewer?: string;
      note?: string;
    };

    if (!body.hookToken || typeof body.approved !== 'boolean') {
      return Response.json(
        { error: 'hookToken and boolean approved are required' },
        { status: 400 }
      );
    }

    const result = await resumeHook(body.hookToken, {
      approved: body.approved,
      reviewer: (body.reviewer || 'Finance Ops').trim(),
      note: (body.note || '').trim(),
    });

    console.log(
      `[api/approvals/resume] Resumed hookToken=${body.hookToken} approved=${body.approved} runId=${result.runId}`
    );

    return Response.json({ ok: true, runId: result.runId });
  } catch (err) {
    console.error('[api/approvals/resume] Failed to resume hook:', err);
    return Response.json({ error: (err as Error).message }, { status: 400 });
  }
}
