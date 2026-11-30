import { applyStandardDiscount } from './billing.js';

export function formatInvoiceReference(tier: string, amount: number): string {
  const adjusted = applyStandardDiscount(amount, tier === 'enterprise');
  return `INV-${tier.toUpperCase()}-${Math.round(adjusted)}`;
}
