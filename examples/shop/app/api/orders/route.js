import { query } from "../../../lib/db.js";

export async function GET() {
  const orders = await query("SELECT * FROM orders ORDER BY id DESC LIMIT 50");
  for (const order of orders) {
    [order.customer] = await query("SELECT id, name FROM customers WHERE id = $1", [order.customer_id]);
    order.items = await query("SELECT * FROM order_items WHERE order_id = $1 ORDER BY id", [order.id]);
  }
  return Response.json(orders);
}
