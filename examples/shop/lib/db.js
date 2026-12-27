import pg from "pg";
const pool = (globalThis.__pool ??= new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 10 }));
export const query = async (sql, params) => (await pool.query(sql, params)).rows;
