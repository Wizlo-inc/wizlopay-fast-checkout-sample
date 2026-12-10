import { Pool } from "pg";

// Lazy pool — created on first use so dotenv has time to populate env vars
let _pool: Pool | null = null;

function getPool(): Pool {
  if (!_pool) {
    if (!process.env.DATABASE_URL) {
      throw new Error("DATABASE_URL is not set. Did you create a .env file?");
    }
    _pool = new Pool({ connectionString: process.env.DATABASE_URL });
    _pool.on("error", (err) => console.error("PostgreSQL pool error:", err));
  }
  return _pool;
}

// Proxy object so existing code (pool.query) keeps working unchanged.
// Methods must be bound to the real pool: pg-pool reassigns its own fields (e.g.
// `this._clients = this._clients.filter(...)` when an idle client times out). Called
// with `this` = the proxy, those writes land on the proxy target, the real pool keeps
// counting closed clients as checked out, and after `max` of them every query hangs.
const pool = new Proxy({} as Pool, {
  get(_target, prop) {
    const real = getPool() as any;
    const value = real[prop];
    return typeof value === "function" ? value.bind(real) : value;
  },
});

export default pool;
