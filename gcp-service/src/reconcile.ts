import type { PurchaseOrderRow } from './bigquery.js';
import type { ExtractedInvoice } from './gemini.js';

export interface ReconciliationDecision {
  approved: boolean;
  reason: 'auto_approved' | 'po_not_found' | 'po_mismatch' | 'over_threshold';
  details: string;
}

export function reconcileInvoice(
  invoice: ExtractedInvoice,
  po: PurchaseOrderRow | null
): ReconciliationDecision {
  const threshold = Number(process.env.APPROVAL_THRESHOLD_USD || '5000');

  if (!po) {
    return {
      approved: false,
      reason: 'po_not_found',
      details: `Purchase Order ${invoice.poNumber} was not found in BigQuery`,
    };
  }

  const diff = Math.abs(invoice.totalAmount - po.expected_amount);
  if (diff >= 0.01) {
    return {
      approved: false,
      reason: 'po_mismatch',
      details: `Invoice amount ($${invoice.totalAmount.toFixed(2)}) does not match PO ${po.po_number} expected amount ($${po.expected_amount.toFixed(2)})`,
    };
  }

  if (invoice.totalAmount > threshold) {
    return {
      approved: false,
      reason: 'over_threshold',
      details: `Invoice amount ($${invoice.totalAmount.toFixed(2)}) exceeds $${threshold.toFixed(2)} auto-approval threshold`,
    };
  }

  return {
    approved: true,
    reason: 'auto_approved',
    details: `Exact match against ${po.po_number} within auto-approval limit`,
  };
}
