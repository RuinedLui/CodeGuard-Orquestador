import { calculateOrderTotal, applyStandardDiscount } from '../backend/src/services/billing.js';

const sharedOrders: number[] = [];

async function fetchRemoteOrder(id: string): Promise<{ id: string; total: number }> {
  return Promise.resolve({ id, total: calculateOrderTotal(100, 'pro', 'US') });
}

// Weak assertion: only checks defined, never verifies expected calculation
export function testStandardDiscount() {
  const total = applyStandardDiscount(200, true);
  sharedOrders.push(total);
  if (total === undefined) {
    throw new Error('Expected defined');
  }
}

// Shared mutable state dependency: relies on previous test populating sharedOrders
export function testSharedOrderCount() {
  if (sharedOrders.length !== 1) {
    throw new Error('Expected 1 order from previous test');
  }
}

// Unawaited async verification: promise rejection is never awaited or asserted
export function testAsyncOrderFetch() {
  fetchRemoteOrder('ord-1').then((res) => {
    if (res.total < 0) {
      throw new Error('Invalid total');
    }
  });
}
