export interface CannedInvoice {
  id: string;
  filename: string;
  invoiceNumber: string;
  vendorName: string;
  label: string;
  poNumber: string;
  amountLabel: string;
  scenarioLabel: string;
  expectedPath: string;
  badgeColor: 'emerald' | 'amber' | 'rose';
}

export const CANNED_INVOICES: CannedInvoice[] = [
  {
    id: 'inv-101',
    filename: 'INV-101-clean.pdf',
    invoiceNumber: 'INV-101',
    vendorName: 'Acme Freight Logistics',
    label: 'INV-101 — Clean Match',
    poNumber: 'PO-5001',
    amountLabel: '$1,200.00',
    scenarioLabel: 'Matches PO',
    expectedPath: 'Auto-approves straight to BigQuery Ledger',
    badgeColor: 'emerald',
  },
  {
    id: 'inv-103',
    filename: 'INV-103-over-threshold.pdf',
    invoiceNumber: 'INV-103',
    vendorName: 'Pacific Container Corp',
    label: 'INV-103 — Over $5k Threshold',
    poNumber: 'PO-5003',
    amountLabel: '$6,400.00',
    scenarioLabel: 'Over $5k limit',
    expectedPath: 'Pauses durably for Finance sign-off',
    badgeColor: 'amber',
  },
  {
    id: 'inv-102',
    filename: 'INV-102-mismatch.pdf',
    invoiceNumber: 'INV-102',
    vendorName: 'Summit Cold Chain',
    label: 'INV-102 — Amount Mismatch',
    poNumber: 'PO-5002',
    amountLabel: '$3,850.00',
    scenarioLabel: 'Amount mismatch',
    expectedPath: 'Pauses durably for human Approve / Reject',
    badgeColor: 'amber',
  },
  {
    id: 'inv-109',
    filename: 'INV-109-malformed.pdf',
    invoiceNumber: 'INV-109',
    vendorName: 'Harborline Drayage',
    label: 'INV-109 — Malformed Invoice',
    poNumber: 'PO-5008',
    amountLabel: '$1,950.00',
    scenarioLabel: 'Malformed invoice',
    expectedPath: 'Typed via AI SDK Zod schema and auto-approved against PO-5008',
    badgeColor: 'emerald',
  },
];
