import { query } from "../../../../lib/db.js";

export async function GET() {
  const items = await query("SELECT product_id, quantity, unit_price_cents FROM order_items");
  const products = await query("SELECT id, name FROM products");
  const totals = [];
  for (const item of items) {
    const product = products.find((p) => p.id === item.product_id);
    let row = totals.find((t) => t.id === product.id);
    if (!row) totals.push((row = { id: product.id, name: product.name, revenue: 0 }));
    row.revenue += item.quantity * item.unit_price_cents;
  }
  totals.sort((a, b) => b.revenue - a.revenue || a.id - b.id);
  return Response.json(totals.slice(0, 10));
}
