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
    id: 'inv-104',
    filename: 'INV-104-clean-multi-item.pdf',
    invoiceNumber: 'INV-104',
    vendorName: 'Acme Freight Logistics',
    label: 'INV-104 — Clean Match',
    poNumber: 'PO-5004',
    amountLabel: '$1,200.00',
    scenarioLabel: 'Matches PO',
    expectedPath: 'Auto-approves straight to BigQuery Ledger',
    badgeColor: 'emerald',
  },
  {
    id: 'inv-107',
    filename: 'INV-107-high-value-multi.pdf',
    invoiceNumber: 'INV-107',
    vendorName: 'Pacific Container Corp',
    label: 'INV-107 — Over $5k Threshold',
    poNumber: 'PO-5007',
    amountLabel: '$6,400.00',
    scenarioLabel: 'Over $5k limit',
    expectedPath: 'Pauses durably for Finance sign-off',
    badgeColor: 'amber',
  },
  {
    id: 'inv-106',
    filename: 'INV-106-subtle-mismatch.pdf',
    invoiceNumber: 'INV-106',
    vendorName: 'Summit Cold Chain',
    label: 'INV-106 — Price Mismatch',
    poNumber: 'PO-5006',
    amountLabel: '$3,245.50',
    scenarioLabel: 'Amount mismatch',
    expectedPath: 'Pauses durably for human Approve / Reject',
    badgeColor: 'amber',
  },
  {
    id: 'inv-105',
    filename: 'INV-105-missing-po.pdf',
    invoiceNumber: 'INV-105',
    vendorName: 'Atlas Customs Brokerage',
    label: 'INV-105 — Missing PO',
    poNumber: 'PO-9999',
    amountLabel: '$890.00',
    scenarioLabel: 'Missing PO',
    expectedPath: 'Pauses durably with PO-not-found warning',
    badgeColor: 'rose',
  },
];
