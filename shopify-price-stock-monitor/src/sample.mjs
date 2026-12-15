import { diffSnapshots } from './diff.mjs';

// Fictional fixture for CI, documentation and local use. No token, network or filesystem.
const product = (price, available) => ({
  productId: 7, title: 'Linen shirt', storeDomain: 'demo.example', currency: 'USD',
  variants: [{ id: 31, title: 'Olive / M', sku: 'LIN-OLV-M', price, available }],
});
export function demo() {
  const diff = diffSnapshots(
    { products: [product(80, false)], capturedAt: '2026-12-13T09:00:00Z' },
    { products: [product(64, true)], capturedAt: '2026-12-14T09:00:00Z' },
  );
  return {
    note: 'Fictional offline comparison. No Actor run, saved baseline or notifications.',
    ...diff,
    notificationsSent: [],
  };
}
