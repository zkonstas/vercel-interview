import fs from 'node:fs';
import path from 'node:path';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';

interface SampleInvoiceSpec {
  filename: string;
  invoiceNumber: string;
  date: string;
  vendorName: string;
  vendorAddress: string;
  poNumber: string;
  lineItems: Array<{ description: string; qty: number; unitPrice: number }>;
  notes: string;
  headerTitle?: string;
  poLabel?: string;
  totalLabel?: string;
}

const SAMPLES: SampleInvoiceSpec[] = [
  {
    filename: 'INV-101-clean.pdf',
    invoiceNumber: 'INV-101',
    date: '2026-12-09',
    vendorName: 'Acme Freight Logistics',
    vendorAddress: '450 Harbor Blvd, Newark, NJ 07105',
    poNumber: 'PO-5001',
    lineItems: [
      { description: 'Palletized Regional Freight (Newark -> Boston)', qty: 24, unitPrice: 50.0 },
    ],
    notes: 'Net 30. Matches PO-5001 ($1,200.00) and under $5,000 auto-approval limit.',
  },
  {
    filename: 'INV-102-mismatch.pdf',
    invoiceNumber: 'INV-102',
    date: '2026-12-09',
    vendorName: 'Summit Cold Chain',
    vendorAddress: '880 Glacier Way, Columbus, OH 43215',
    poNumber: 'PO-5002',
    lineItems: [
      { description: 'Temperature-Controlled Linehaul (16 Pallets)', qty: 16, unitPrice: 200.0 },
      { description: 'Unscheduled Winter Fuel & Reefer Surcharge', qty: 1, unitPrice: 650.0 },
    ],
    notes: 'Net 30. Total $3,850.00 vs PO-5002 expected $3,200.00 (price mismatch).',
  },
  {
    filename: 'INV-103-over-threshold.pdf',
    invoiceNumber: 'INV-103',
    date: '2026-12-09',
    vendorName: 'Pacific Container Corp',
    vendorAddress: '1200 Portside Dr, Long Beach, CA 90802',
    poNumber: 'PO-5003',
    lineItems: [
      { description: '40ft Intermodal Container Drayage & Chassis Rental', qty: 8, unitPrice: 800.0 },
    ],
    notes: 'Net 30. Matches PO-5003 ($6,400.00) but exceeds $5,000 Finance approval threshold.',
  },
  {
    filename: 'INV-104-clean-multi-item.pdf',
    invoiceNumber: 'INV-104',
    date: '2026-12-09',
    vendorName: 'Acme Freight Logistics',
    vendorAddress: '450 Harbor Blvd, Newark, NJ 07105',
    poNumber: 'PO-5004',
    lineItems: [
      { description: 'Dedicated Box Truck Linehaul (Zone 2)', qty: 1, unitPrice: 750.0 },
      { description: 'Liftgate Delivery & Dock Appointment Fee', qty: 2, unitPrice: 150.0 },
      { description: 'Shrink-Wrap & Pallet Stabilization', qty: 10, unitPrice: 15.0 },
    ],
    notes: 'Net 30. Multi-line invoice totaling $1,200.00 — exact match for PO-5004.',
  },
  {
    filename: 'INV-105-missing-po.pdf',
    invoiceNumber: 'INV-105',
    date: '2026-12-09',
    vendorName: 'Atlas Customs Brokerage',
    vendorAddress: '210 Trade Center Plaza, Savannah, GA 31401',
    poNumber: 'PO-9999',
    lineItems: [
      { description: 'Customs Entry Filing & ISF Bond Clearance', qty: 1, unitPrice: 640.0 },
      { description: 'Port Exam Coordination Fee', qty: 1, unitPrice: 250.0 },
    ],
    notes: 'Net 15. References PO-9999 which does not exist in BigQuery (tests po_not_found).',
  },
  {
    filename: 'INV-106-subtle-mismatch.pdf',
    invoiceNumber: 'INV-106',
    date: '2026-12-09',
    vendorName: 'Summit Cold Chain',
    vendorAddress: '880 Glacier Way, Columbus, OH 43215',
    poNumber: 'PO-5002',
    lineItems: [
      { description: 'Chilled Distribution Run — Midwest Corridor', qty: 16, unitPrice: 200.0 },
      { description: 'Dock Detention Charge (45 mins)', qty: 1, unitPrice: 45.5 },
    ],
    notes: 'Net 30. Subtle $45.50 overage ($3,245.50 vs PO-5002 $3,200.00).',
  },
  {
    filename: 'INV-107-high-value-multi.pdf',
    invoiceNumber: 'INV-107',
    date: '2026-12-09',
    vendorName: 'Pacific Container Corp',
    vendorAddress: '1200 Portside Dr, Long Beach, CA 90802',
    poNumber: 'PO-5003',
    lineItems: [
      { description: 'Ocean Port Drayage (Long Beach -> Inland Depot)', qty: 7, unitPrice: 800.0 },
      { description: 'Tri-Axle Chassis Split & Hazmat Placard Handling', qty: 2, unitPrice: 400.0 },
    ],
    notes: 'Net 30. Multi-line match for PO-5003 ($6,400.00) — exceeds $5,000 approval threshold.',
  },
  {
    filename: 'INV-108-alt-format-discount.pdf',
    invoiceNumber: 'INV-108',
    date: '2026-12-09',
    vendorName: 'Midwest Express Haulage',
    vendorAddress: '95 Freight Terminal Rd, Indianapolis, IN 46241',
    poNumber: 'PO-5001',
    headerTitle: 'FREIGHT BILLING STATEMENT',
    poLabel: 'Customer Order Ref:',
    totalLabel: 'AMOUNT PAYABLE (USD):',
    lineItems: [
      { description: 'Expedited LTL Corridor Shipment (CHI -> IND)', qty: 1, unitPrice: 1300.0 },
      { description: 'Preferred Carrier Volume Rebate (Credit)', qty: 1, unitPrice: -100.0 },
    ],
    notes: 'Non-standard template wording with credit line (-$100.00); net payable $1,200.00 matches PO-5001.',
  },
];

async function buildInvoicePdf(spec: SampleInvoiceSpec, outDir: string): Promise<string> {
  const pdfDoc = await PDFDocument.create();
  const page = pdfDoc.addPage([612, 792]);
  const font = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const bold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);

  let y = 735;
  page.drawText(spec.headerTitle ?? 'VENDOR INVOICE', { x: 50, y, size: 20, font: bold, color: rgb(0.1, 0.2, 0.45) });
  page.drawText(`Invoice #: ${spec.invoiceNumber}`, { x: 400, y: y + 4, size: 12, font: bold });
  y -= 20;
  page.drawText(`Date: ${spec.date}`, { x: 400, y, size: 11, font });
  y -= 18;
  page.drawText(`${spec.poLabel ?? 'PO Reference:'} ${spec.poNumber}`, { x: 400, y, size: 11, font: bold });

  y = 680;
  page.drawText('FROM:', { x: 50, y, size: 10, font: bold, color: rgb(0.4, 0.4, 0.4) });
  y -= 16;
  page.drawText(spec.vendorName, { x: 50, y, size: 13, font: bold });
  y -= 15;
  page.drawText(spec.vendorAddress, { x: 50, y, size: 10, font });

  y -= 30;
  page.drawText('BILL TO:', { x: 50, y, size: 10, font: bold, color: rgb(0.4, 0.4, 0.4) });
  y -= 16;
  page.drawText('Northstar Freight & Supply — Accounts Payable', { x: 50, y, size: 11, font: bold });
  y -= 15;
  page.drawText('700 Distribution Pkwy, Chicago, IL 60607', { x: 50, y, size: 10, font });

  y -= 40;
  page.drawLine({ start: { x: 50, y }, end: { x: 562, y }, thickness: 1, color: rgb(0.8, 0.8, 0.8) });
  y -= 18;
  page.drawText('Description', { x: 50, y, size: 10, font: bold });
  page.drawText('Qty', { x: 350, y, size: 10, font: bold });
  page.drawText('Unit Price', { x: 410, y, size: 10, font: bold });
  page.drawText('Amount', { x: 495, y, size: 10, font: bold });
  y -= 8;
  page.drawLine({ start: { x: 50, y }, end: { x: 562, y }, thickness: 0.5, color: rgb(0.8, 0.8, 0.8) });

  let total = 0;
  for (const item of spec.lineItems) {
    const amount = item.qty * item.unitPrice;
    total += amount;
    y -= 22;
    page.drawText(item.description, { x: 50, y, size: 10, font });
    page.drawText(String(item.qty), { x: 350, y, size: 10, font });
    page.drawText(`$${item.unitPrice.toFixed(2)}`, { x: 410, y, size: 10, font });
    page.drawText(`$${amount.toFixed(2)}`, { x: 495, y, size: 10, font });
  }

  y -= 28;
  page.drawLine({ start: { x: 340, y }, end: { x: 562, y }, thickness: 1, color: rgb(0.2, 0.2, 0.2) });
  y -= 22;
  page.drawText(spec.totalLabel ?? 'TOTAL DUE (USD):', { x: 340, y, size: 11, font: bold });
  page.drawText(`$${total.toFixed(2)}`, { x: 495, y, size: 13, font: bold, color: rgb(0.1, 0.2, 0.45) });

  y -= 50;
  page.drawText('Notes:', { x: 50, y, size: 10, font: bold });
  y -= 15;
  page.drawText(spec.notes, { x: 50, y, size: 9, font, color: rgb(0.35, 0.35, 0.35) });

  const pdfBytes = await pdfDoc.save();
  fs.mkdirSync(outDir, { recursive: true });
  const outPath = path.join(outDir, spec.filename);
  fs.writeFileSync(outPath, pdfBytes);
  return outPath;
}

async function main() {
  const outDir = path.resolve(process.cwd(), '../sample-invoices');
  for (const spec of SAMPLES) {
    const file = await buildInvoicePdf(spec, outDir);
    console.log(`Generated ${file}`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
