// Operator-only local inspection. Never include the invoice, contact or payment credentials.
import { ProcessedStore } from './lib/processedStore.js';
const store = new ProcessedStore();
for (const [id, record] of store.invoices) {
  if (record.deliveryExpired)
    console.log(
      JSON.stringify({
        id,
        createdAt: record.createdAt,
        paid: !!record.paidAt,
        pending: store.actions.get(id)?.state,
      })
    );
}
