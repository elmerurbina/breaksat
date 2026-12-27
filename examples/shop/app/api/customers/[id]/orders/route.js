import { query } from "../../../../../lib/db.js";

export async function GET(_request, { params }) {
  const { id } = await params;
  const orders = await query(
    "SELECT id, status, total_cents FROM orders WHERE customer_id = $1 ORDER BY id DESC LIMIT 20",
    [id],
  );
  return Response.json(orders);
}
