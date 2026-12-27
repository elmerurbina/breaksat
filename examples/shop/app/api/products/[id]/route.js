import { query } from "../../../../lib/db.js";

export async function GET(_request, { params }) {
  const { id } = await params;
  const [product] = await query("SELECT * FROM products WHERE id = $1", [id]);
  return product ? Response.json(product) : new Response("Not found", { status: 404 });
}
