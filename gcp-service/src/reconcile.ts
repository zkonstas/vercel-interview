import type { PurchaseOrderRow } from './bigquery.js';
import type { ExtractedInvoice } from './gemini.js';

export interface ReconciliationDecision {
  approved: boolean;
  reason: 'auto_approved' | 'po_not_found' | 'po_mismatch' | 'over_threshold';
  details: string;
}

function fmtMoney(amount: number): string {
  return `$${amount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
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
      details: `Purchase Order ${invoice.poNumber} was not found`,
    };
  }

  const diff = Math.abs(invoice.totalAmount - po.expected_amount);
  if (diff >= 0.01) {
    return {
      approved: false,
      reason: 'po_mismatch',
      details: `Invoice amount (${fmtMoney(invoice.totalAmount)}) does not match PO ${po.po_number} expected amount (${fmtMoney(po.expected_amount)})`,
    };
  }

  if (invoice.totalAmount > threshold) {
    return {
      approved: false,
      reason: 'over_threshold',
      details: `Invoice amount (${fmtMoney(invoice.totalAmount)}) exceeds ${fmtMoney(threshold)} auto-approval threshold`,
    };
  }

  return {
    approved: true,
    reason: 'auto_approved',
    details: `Exact match against ${po.po_number} within auto-approval limit`,
  };
}
