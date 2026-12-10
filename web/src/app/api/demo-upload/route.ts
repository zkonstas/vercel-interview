import fs from 'node:fs/promises';
import path from 'node:path';
import { CANNED_INVOICES } from '@/lib/canned-invoices';
import { uploadPdfToGcpBucket } from '@/lib/gcp-client';

/**
 * Accepts either:
 * 1) JSON `{ sampleId }` — reads a real sample PDF from public/samples/
 * 2) multipart/form-data (`invoice`) — uploads a user-dropped PDF
 *
 * Uploads the PDF to Cloud Run POST /upload -> GCS bucket ->
 * Eventarc OBJECT_FINALIZE -> Cloud Run POST /intake-vercel -> Vercel Workflow.
 */
export async function POST(request: Request) {
  try {
    const contentType = request.headers.get('content-type') || '';

    let buffer: Buffer;
    let filename: string;

    if (contentType.includes('application/json')) {
      const body = (await request.json()) as { sampleId?: string };
      const sample = CANNED_INVOICES.find((c) => c.id === body.sampleId);
      if (!sample) {
        return Response.json({ error: 'Unknown sampleId' }, { status: 400 });
      }
      const pdfPath = path.join(process.cwd(), 'public', 'samples', sample.filename);
      buffer = await fs.readFile(pdfPath);
      filename = sample.filename;
    } else {
      const formData = await request.formData();
      const file = formData.get('invoice');

      if (!(file instanceof File)) {
        return Response.json({ error: 'Please select a PDF file' }, { status: 400 });
      }
      const arrayBuffer = await file.arrayBuffer();
      buffer = Buffer.from(arrayBuffer);
      filename = file.name.endsWith('.pdf') ? file.name : `${file.name}.pdf`;
    }

    const uploaded = await uploadPdfToGcpBucket(buffer, filename);
    console.log(`[api/demo-upload] Dropped ${uploaded.gcsUri} into GCS`);

    return Response.json({
      ok: true,
      ...uploaded,
      objectName: uploaded.name,
    });
  } catch (err) {
    console.error('[api/demo-upload] Upload failed:', err);
    return Response.json({ error: (err as Error).message }, { status: 500 });
  }
}
