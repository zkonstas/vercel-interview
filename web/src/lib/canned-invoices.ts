export interface CannedInvoice {
  id: string;
  filename: string;
  label: string;
  poNumber: string;
  amountLabel: string;
  expectedPath: string;
  badgeColor: 'emerald' | 'amber' | 'rose';
}

export const CANNED_INVOICES: CannedInvoice[] = [
  {
    id: 'inv-104',
    filename: 'INV-104-clean-multi-item.pdf',
    label: 'INV-104 — Clean Match',
    poNumber: 'PO-5004',
    amountLabel: '$1,200 (3 items)',
    expectedPath: 'Auto-approves straight to BigQuery Ledger',
    badgeColor: 'emerald',
  },
  {
    id: 'inv-106',
    filename: 'INV-106-subtle-mismatch.pdf',
    label: 'INV-106 — Price Mismatch',
    poNumber: 'PO-5006',
    amountLabel: '$3,245.50 vs $3,200 PO',
    expectedPath: 'Pauses durably for human Approve / Reject',
    badgeColor: 'amber',
  },
  {
    id: 'inv-107',
    filename: 'INV-107-high-value-multi.pdf',
    label: 'INV-107 — Over $5k Threshold',
    poNumber: 'PO-5007',
    amountLabel: '$6,400 (> $5,000 limit)',
    expectedPath: 'Pauses durably for Finance sign-off',
    badgeColor: 'amber',
  },
  {
    id: 'inv-105',
    filename: 'INV-105-missing-po.pdf',
    label: 'INV-105 — Missing PO',
    poNumber: 'PO-9999',
    amountLabel: '$890 (no PO in BQ)',
    expectedPath: 'Pauses durably with PO-not-found warning',
    badgeColor: 'rose',
  },
];
