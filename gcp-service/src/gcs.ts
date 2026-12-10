import { Storage } from '@google-cloud/storage';

const storage = new Storage();

export function getBucketName(): string {
  const bucket = process.env.GCS_BUCKET;
  if (!bucket) {
    throw new Error('GCS_BUCKET environment variable is required');
  }
  return bucket;
}

export async function uploadInvoicePdf(
  buffer: Buffer,
  originalName: string
): Promise<{ bucket: string; name: string; gcsUri: string }> {
  const bucketName = getBucketName();
  const safeName = originalName.replace(/[^a-zA-Z0-9._-]/g, '_');
  const objectName = `invoices/${Date.now()}-${safeName}`;

  const file = storage.bucket(bucketName).file(objectName);
  await file.save(buffer, {
    contentType: 'application/pdf',
    resumable: false,
  });

  return {
    bucket: bucketName,
    name: objectName,
    gcsUri: `gs://${bucketName}/${objectName}`,
  };
}

/**
 * Generates a short-lived (15-minute) read-only Signed URL using Cloud Run's
 * attached GCP service account (requires roles/iam.serviceAccountTokenCreator;
 * no static JSON key files needed).
 */
export async function getSignedReadUrl(
  bucketName: string,
  objectName: string
): Promise<string> {
  const [url] = await storage
    .bucket(bucketName)
    .file(objectName)
    .getSignedUrl({
      version: 'v4',
      action: 'read',
      expires: Date.now() + 15 * 60 * 1000,
    });

  return url;
}

export async function downloadPdfFromSignedUrl(signedUrl: string): Promise<Buffer> {
  const res = await fetch(signedUrl);
  if (!res.ok) {
    throw new Error(`Failed to fetch PDF from signed URL: HTTP ${res.status}`);
  }
  const arrayBuffer = await res.arrayBuffer();
  return Buffer.from(arrayBuffer);
}
