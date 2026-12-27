import { query } from "../../lib/db.js";
import { getCurrentUser } from "../../lib/user.js";

export const dynamic = "force-dynamic";

async function Header() {
  const user = await getCurrentUser();
  return <header>{user.name}</header>;
}

async function Greeting() {
  const user = await getCurrentUser();
  return <h1>Welcome back, {user.name}</h1>;
}

export default async function Dashboard() {
  const user = await getCurrentUser();
  const [orders] = await query("SELECT count(*)::int AS n FROM orders");
  const [revenue] = await query("SELECT sum(total_cents)::bigint AS cents FROM orders WHERE status <> 'pending'");
  const [customers] = await query("SELECT count(*)::int AS n FROM customers WHERE country = $1", [user.country]);
  return (
    <main>
      <Header />
      <Greeting />
      <p>{orders.n} orders, {String(revenue.cents)} cents, {customers.n} customers in {user.country}</p>
    </main>
  );
}
