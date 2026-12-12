import { GoogleGenAI } from '@google/genai';

export interface ExtractedInvoice {
  invoiceNumber: string;
  vendorName: string;
  poNumber: string;
  totalAmount: number;
  currency: string;
  lineItems: Array<{
    description: string;
    quantity: number;
    unitPrice: number;
    amount: number;
  }>;
}

export interface ExtractionResult {
  success: boolean;
  data?: ExtractedInvoice;
  errorType?: 'json_parse_error' | 'rate_limit_429' | 'model_error';
  rawError?: string;
  modelProvider: string;
  modelVersion: string;
  modelLatencyMs: number;
  inputTokens: number;
  outputTokens: number;
  estimatedCostUsd: number;
  retryCount: number;
}

const EXTRACTION_PROMPT = `Extract the invoice fields from this PDF and return ONLY a valid JSON object matching this exact structure:
{
  "invoiceNumber": "string (e.g. INV-101)",
  "vendorName": "string",
  "poNumber": "string (e.g. PO-5001)",
  "totalAmount": number (numeric USD total without currency symbols),
  "currency": "string (e.g. USD)",
  "lineItems": [
    {
      "description": "string",
      "quantity": number,
      "unitPrice": number,
      "amount": number
    }
  ]
}
Return raw JSON only. No markdown fences or commentary.`;

// Flash-tier reference rates used for baseline estimation in Part 1
const INPUT_COST_PER_MILLION = 0.3;
const OUTPUT_COST_PER_MILLION = 2.5;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getGenAIClient(): GoogleGenAI {
  const project = process.env.GCP_PROJECT_ID || process.env.GOOGLE_CLOUD_PROJECT;
  const location = process.env.VERTEX_LOCATION || 'global';
  if (!project) {
    throw new Error('GCP_PROJECT_ID environment variable is required');
  }
  return new GoogleGenAI({
    vertexai: true,
    project,
    location,
  });
}

/**
 * Part 1 (Current State): Calls Gemini on Vertex AI directly with hand-rolled
 * retries and manual JSON parsing/validation. In Part 2, this provider-coupled
 * glue is replaced by Vercel AI SDK (Zod Output.object), AI Gateway (failover +
 * unified cost telemetry), and Vercel Workflows (durable step retries).
 */
export async function extractInvoiceWithGemini(
  pdfBuffer: Buffer,
  options?: {
    simulateParseError?: boolean;
    simulateOutage?: boolean;
    onAttempt?: (attempt: number, maxAttempts: number) => void;
  }
): Promise<ExtractionResult> {
  const modelVersion = process.env.GEMINI_MODEL || 'gemini-3.5-flash';
  const ai = options?.simulateParseError || options?.simulateOutage ? null : getGenAIClient();
  const pdfBase64 = pdfBuffer.toString('base64');

  const maxAttempts = 3;
  let retryCount = 0;
  let totalModelLatencyMs = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  let lastErrorType: 'json_parse_error' | 'rate_limit_429' | 'model_error' = 'model_error';
  let lastRawError = 'Unknown extraction error';

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (attempt > 1) {
      retryCount++;
      await sleep(
        options?.simulateParseError || options?.simulateOutage
          ? 450
          : 500 * Math.pow(2, attempt - 2)
      );
    }

    options?.onAttempt?.(attempt, maxAttempts);

    const attemptStart = Date.now();
    try {
      if (options?.simulateOutage) {
        await sleep(550);
        totalModelLatencyMs += Date.now() - attemptStart;
        lastErrorType = 'model_error';
        lastRawError =
          'Agent Platform (Gemini) unavailable after 3 retry attempts (HTTP 503). No fallback provider configured.';
        continue;
      }

      let rawText: string;
      if (options?.simulateParseError) {
        await sleep(550);
        totalModelLatencyMs += Date.now() - attemptStart;
        inputTokens += 640;
        outputTokens += 92;
        rawText = JSON.stringify({
          invoiceNumber: 'INV-109',
          vendorName: 'Harborline Drayage',
          poNumber: 'PO-5008',
          totalAmount: 'USD 1,950.00 (Net 30)',
        });
      } else {
        const response = await ai!.models.generateContent({
          model: modelVersion,
          config: {
            temperature: 0,
            responseMimeType: 'application/json',
          },
          contents: [
            {
              role: 'user',
              parts: [
                {
                  inlineData: {
                    mimeType: 'application/pdf',
                    data: pdfBase64,
                  },
                },
                { text: EXTRACTION_PROMPT },
              ],
            },
          ],
        });

        totalModelLatencyMs += Date.now() - attemptStart;
        inputTokens += response.usageMetadata?.promptTokenCount ?? 0;
        outputTokens += response.usageMetadata?.candidatesTokenCount ?? 0;
        rawText = (response.text || '').trim();
      }
      const cleaned = rawText
        .replace(/^```json\s*/i, '')
        .replace(/^```\s*/i, '')
        .replace(/\s*```$/i, '')
        .trim();

      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(cleaned) as Record<string, unknown>;
      } catch (parseErr) {
        lastErrorType = 'json_parse_error';
        lastRawError = `JSON.parse failed: ${(parseErr as Error).message} | raw=${rawText.slice(0, 200)}`;
        continue;
      }

      // Manual runtime field checking (replaced by Zod Output.object in Part 2)
      const invoiceNumber = typeof parsed.invoiceNumber === 'string' ? parsed.invoiceNumber.trim() : '';
      const vendorName = typeof parsed.vendorName === 'string' ? parsed.vendorName.trim() : '';
      const poNumber = typeof parsed.poNumber === 'string' ? parsed.poNumber.trim() : '';
      const totalAmount =
        typeof parsed.totalAmount === 'number'
          ? parsed.totalAmount
          : Number(String(parsed.totalAmount ?? '').replace(/[$,\s]/g, ''));

      if (!invoiceNumber || !vendorName || !poNumber || !Number.isFinite(totalAmount)) {
        lastErrorType = 'json_parse_error';
        lastRawError = options?.simulateParseError
          ? 'Invalid amount type after 3 retry attempts (expected number, received "USD 1,950.00 (Net 30)")'
          : `Missing or invalid required fields in JSON: ${JSON.stringify(parsed).slice(0, 300)}`;
        continue;
      }

      const estimatedCostUsd =
        (inputTokens / 1_000_000) * INPUT_COST_PER_MILLION +
        (outputTokens / 1_000_000) * OUTPUT_COST_PER_MILLION;

      return {
        success: true,
        data: {
          invoiceNumber,
          vendorName,
          poNumber,
          totalAmount,
          currency: typeof parsed.currency === 'string' ? parsed.currency : 'USD',
          lineItems: Array.isArray(parsed.lineItems) ? parsed.lineItems : [],
        },
        modelProvider: 'vertex_ai',
        modelVersion,
        modelLatencyMs: totalModelLatencyMs,
        inputTokens,
        outputTokens,
        estimatedCostUsd,
        retryCount,
      };
    } catch (err) {
      totalModelLatencyMs += Date.now() - attemptStart;
      const msg = (err as Error).message || String(err);
      lastRawError = msg;
      lastErrorType = msg.includes('429') || msg.toLowerCase().includes('resource_exhausted')
        ? 'rate_limit_429'
        : 'model_error';
    }
  }

  const estimatedCostUsd =
    (inputTokens / 1_000_000) * INPUT_COST_PER_MILLION +
    (outputTokens / 1_000_000) * OUTPUT_COST_PER_MILLION;

  return {
    success: false,
    errorType: lastErrorType,
    rawError: lastRawError,
    modelProvider: 'vertex_ai',
    modelVersion,
    modelLatencyMs: totalModelLatencyMs,
    inputTokens,
    outputTokens,
    estimatedCostUsd,
    retryCount,
  };
}
