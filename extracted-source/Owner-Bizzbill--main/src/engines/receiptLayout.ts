/**
 * Shared, presentation-neutral receipt content model.
 *
 * Both the React preview and ESC/POS renderer consume this model so that
 * visibility, wording, calculations and section order are defined once.
 * Physical renderers remain responsible only for typography, columns and
 * printer-specific raster/ESC-POS commands.
 */
import type { Invoice, ReceiptConfig, Tenant, ThermalCharSize, ThermalPaperWidth } from '../types';
import { formatDateDisplay, formatQty } from './financial';


export interface ReceiptColumnWidths {
  total: number;
  item: number;
  qty: number;
  mrp: number;
  rate: number;
  amount: number;
  serial: number;
  separator: number;
}

/** Character-cell geometry shared by the preview and ESC/POS table renderers. */
export function getReceiptColumnWidths(
  paperWidth: ThermalPaperWidth,
  characterSize: ThermalCharSize
): ReceiptColumnWidths {
  const total = paperWidth === '58mm'
    ? characterSize === 'compact' ? 42 : 32
    : characterSize === 'compact' ? 64 : 48;

  if (paperWidth === '58mm') {
    const amount = 10;
    return { total, item: total - amount - 3, serial: 2, qty: 0, mrp: 0, rate: 0, amount, separator: 1 };
  }

  // Six fixed columns (including item number) separated by five vertical rules.
  // Widths plus the five one-character rules exactly fill the 80mm print line.
  const separator = 5;
  const serial = 3;
  const item = characterSize === 'compact' ? 21 : 13;
  const qty = characterSize === 'compact' ? 7 : 5;
  const mrp = characterSize === 'compact' ? 9 : 7;
  const rate = characterSize === 'compact' ? 9 : 7;
  const amount = total - separator - serial - item - qty - mrp - rate;
  return { total, item, serial, qty, mrp, rate, amount, separator };
}

export interface ReceiptLayoutItem {
  id: string;
  name: string;
  quantity: string;
  unit: string;
  mrp: number;
  rate: number;
  amount: number;
  metadata: string[];
}

export interface ReceiptLayoutLine {
  label: string;
  amount: number;
  emphasized?: boolean;
}

export interface ReceiptLayoutModel {
  paperWidth: ThermalPaperWidth;
  header: {
    invoiceTitle: string;
    businessName: string;
    tagline: string;
    address: string;
    phone: string;
    gstin: string;
    promoBanner: string;
    showLogo: boolean;
    logoMode: ReceiptConfig['logoMode'];
    logoDataUrl: string;
    logoMonogramText: string;
    logoPlacement: ReceiptConfig['logoPlacement'];
    logoWidthPx: number;
    logoHeightPx: number;
  };
  invoiceMeta: {
    number: string;
    date: string;
    time: string;
    customerName: string;
    customerPhone: string;
    customerGstin: string;
    cashierName: string;
  };
  barcodeValue: string;
  items: ReceiptLayoutItem[];
  totals: ReceiptLayoutLine[];
  grandTotal: number;
  payments: ReceiptLayoutLine[];
  balanceDue: number;
  savings: number;
  stampLabel: string;
  upi: {
    visible: boolean;
    id: string;
    amount: number;
    merchantName: string;
  };
  signature: {
    visible: boolean;
    label: string;
  };
  note: string;
  footer: {
    thankYou: string;
    terms: string;
    note: string;
  };
  artwork: {
    dataUrl: string;
    placement: ReceiptConfig['extraArtworkPlacement'];
    widthPx: number;
    border: ReceiptConfig['borderArtwork'];
  };
}

const money = (value: number): number => Number.isFinite(value) ? value : 0;

const MEASUREMENT_LABELS: Record<string, string> = {
  manual_weight: 'Manual Wt',
  direct_scale: 'Live Scale',
  barcode_weight_label: 'Scale Barcode (Wt)',
  barcode_price_label: 'Scale Barcode (Price)',
};

export function createReceiptLayoutModel(
  invoice: Invoice,
  tenant: Tenant,
  config: ReceiptConfig,
  paperWidth: ThermalPaperWidth
): ReceiptLayoutModel {
  const savings = invoice.items.reduce(
    (sum, item) => sum + Math.max(0, (money(item.mrp) - money(item.unitPrice)) * money(item.baseQty)),
    0
  );
  const totalDiscount = money(invoice.itemDiscountTotal) + money(invoice.billDiscount);
  const usesUpi = invoice.paymentMethod === 'upi' ||
    (invoice.paymentSplits || []).some((split) => split.method === 'upi' && split.amount > 0);
  const qrAmount = money(invoice.balanceDue) > 0 ? money(invoice.balanceDue) : money(invoice.grandTotal);
  const configuredStamp = config.stampPreset === 'none'
    ? ''
    : config.stampPreset === 'CUSTOM'
      ? config.customStampText
      : config.stampPreset;
  // A PAID stamp is valid only when the invoice is fully settled.
  const stampLabel = configuredStamp === 'PAID' &&
    (invoice.status !== 'paid' || money(invoice.balanceDue) > 0)
      ? ''
      : configuredStamp;

  const totals: ReceiptLayoutLine[] = [
    { label: `Subtotal (${invoice.items.length} items)`, amount: money(invoice.subtotal) },
  ];
  if (totalDiscount > 0) {
    totals.push({ label: 'Total Discount', amount: -totalDiscount });
  }
  if (config.showGstBreakup && money(invoice.taxTotal) > 0) {
    totals.push({ label: 'Taxable Value', amount: money(invoice.taxableTotal) });
    if (invoice.isInterState) {
      totals.push({ label: 'IGST', amount: money(invoice.igstTotal) });
    } else {
      totals.push(
        { label: 'CGST', amount: money(invoice.cgstTotal) },
        { label: 'SGST', amount: money(invoice.sgstTotal) }
      );
    }
  }

  const payments: ReceiptLayoutLine[] = [
    {
      label: `Paid (${invoice.paymentMethod.replace(/_/g, ' ').toUpperCase()})`,
      amount: money(invoice.amountPaid),
    },
  ];
  if (invoice.paymentSplits && invoice.paymentSplits.length > 1) {
    for (const split of invoice.paymentSplits) {
      payments.push({
        label: `  - ${split.method.replace(/_/g, ' ').toUpperCase()}`,
        amount: money(split.amount),
      });
    }
  }
  if (money(invoice.balanceDue) > 0) {
    payments.push({ label: 'Balance Due', amount: money(invoice.balanceDue), emphasized: true });
  }

  return {
    paperWidth,
    header: {
      invoiceTitle: config.invoiceTitle || '',
      businessName: config.showShopName === false ? '' : tenant.businessName || '',
      tagline: config.businessTagline || '',
      address: tenant.address || '',
      phone: tenant.phone || '',
      gstin: config.showGstin ? tenant.gstin || '' : '',
      promoBanner: config.promoBannerText || '',
      showLogo: config.showLogo,
      logoMode: config.logoMode,
      logoDataUrl: config.logoDataUrl || '',
      logoMonogramText: config.logoMonogramText || '',
      logoPlacement: config.logoPlacement,
      logoWidthPx: config.logoWidthPx,
      logoHeightPx: config.logoHeightPx,
    },
    invoiceMeta: {
      number: invoice.invoiceNumber || '',
      date: formatDateDisplay(invoice.date, tenant.regionalConfig?.dateFormat),
      time: (() => {
        const createdAt = new Date(invoice.createdAt);
        return Number.isNaN(createdAt.getTime()) ? '' : createdAt.toLocaleTimeString('en-IN', {
          timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: true,
        });
      })(),
      customerName: config.showCustomerDetails ? invoice.customerName || 'Walk-in Customer' : '',
      customerPhone: config.showCustomerDetails ? invoice.customerPhone || '' : '',
      customerGstin: config.showCustomerDetails ? invoice.customerGstin || '' : '',
      cashierName: config.showCashierName ? invoice.cashierName || '' : '',
    },
    barcodeValue: invoice.invoiceNumber || '',
    items: invoice.items.map((item) => ({
      id: item.id,
      name: item.productName || '',
      quantity: formatQty(item.enteredQty, item.enteredUnit),
      unit: item.baseUnit.toUpperCase(),
      mrp: money(item.mrp),
      rate: money(item.unitPrice),
      amount: money(item.lineTotal),
      metadata: [
        ...(config.showHsn && item.hsn ? [`HSN:${item.hsn}`] : []),
        ...(item.gstRate > 0 ? [`GST ${item.gstRate}%`] : []),
        ...(item.discountAmount > 0 ? [`Disc -${money(item.discountAmount).toFixed(2)}`] : []),
        ...(config.showWeightMethodTag && item.measurementMethod !== 'standard'
          ? [MEASUREMENT_LABELS[item.measurementMethod] || item.measurementMethod]
          : []),
      ],
    })),
    totals,
    grandTotal: money(invoice.grandTotal),
    payments,
    balanceDue: money(invoice.balanceDue),
    savings: config.showSavingsSummary && savings > 0.5 ? savings : 0,
    stampLabel,
    upi: {
      visible: config.showUpiQr && Boolean(tenant.upiId) && qrAmount > 0 && (usesUpi || money(invoice.balanceDue) > 0),
      id: tenant.upiId || '',
      amount: qrAmount,
      merchantName: tenant.upiMerchantName || tenant.businessName,
    },
    signature: {
      visible: config.showSignatureBox,
      label: config.signatureLabel || 'Authorized Signatory',
    },
    note: invoice.notes?.trim() || '',
    footer: {
      thankYou: config.thankYouMessage || '',
      terms: config.termsText || '',
      note: config.footerNote || '',
    },
    artwork: {
      dataUrl: config.extraArtworkDataUrl || '',
      placement: config.extraArtworkPlacement,
      widthPx: config.extraArtworkWidthPx || 56,
      border: config.borderArtwork,
    },
  };
}
