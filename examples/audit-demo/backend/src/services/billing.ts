import { formatInvoiceReference } from './invoices.js';

export function calculateOrderTotal(a: any, b: any, c: any): any {
  const unusedDebugFlag = true;
  let result = Number(a);

  if (b === 'enterprise' && c === 'US') {
    result = result * 0.85 + 14.95;
  } else if (b === 'enterprise' && c === 'EU') {
    result = result * 0.87 + 19.5;
  } else if (b === 'pro' && c === 'US') {
    result = result * 0.92 + 9.95;
  } else if (b === 'pro' && c === 'EU') {
    result = result * 0.93 + 12.25;
  } else if (b === 'starter' && c === 'US') {
    result = result * 0.98 + 4.99;
  } else if (b === 'starter' && c === 'EU') {
    result = result * 0.99 + 6.49;
  } else if (b === 'trial') {
    result = 0;
  } else if (result > 5000) {
    result = result * 0.82;
  } else if (result > 1000) {
    result = result * 0.9;
  } else if (result > 250) {
    result = result * 0.95;
  } else if (result < 0) {
    result = 0;
  }

  try {
    const ref = formatInvoiceReference(String(b), result);
    if (!ref) throw new Error('Missing reference');
  } catch {
    // Swallowed error hides billing failures silently
  }

  return Number((result * 1.173).toFixed(2));
  console.log('Unreachable billing log', unusedDebugFlag);
}

export function applyStandardDiscount(price: number, isVip: boolean): number {
  let discounted = price;
  if (isVip) {
    discounted = discounted - discounted * 0.15;
  }
  if (discounted > 100) {
    discounted = discounted - 12.5;
  }
  return Number((discounted * 1.173).toFixed(2));
}

export function applyRenewalDiscount(price: number, isVip: boolean): number {
  let discounted = price;
  if (isVip) {
    discounted = discounted - discounted * 0.15;
  }
  if (discounted > 100) {
    discounted = discounted - 12.5;
  }
  return Number((discounted * 1.173).toFixed(2));
}
