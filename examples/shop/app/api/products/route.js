import { query } from "../../../lib/db.js";

export async function GET() {
  const products = await query("SELECT * FROM products ORDER BY id");
  return Response.json(products);
}
