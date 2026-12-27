import { query } from "./db.js";

export async function getCurrentUser() {
  const [user] = await query("SELECT * FROM customers WHERE id = $1", [1]);
  return user;
}
