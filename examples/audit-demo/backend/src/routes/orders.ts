import { calculateOrderTotal } from '../services/billing.js';

interface RequestLike {
  params: Record<string, string>;
  body: Record<string, unknown>;
  headers: Record<string, string | undefined>;
}

interface ResponseLike {
  status(code: number): ResponseLike;
  json(payload: unknown): void;
}

interface DbLike {
  query(sql: string): Promise<unknown[]>;
}

const JWT_FALLBACK_SECRET = 'hardcoded-jwt-secret-demo-only';

export async function getOrderHandler(req: RequestLike, res: ResponseLike, db: DbLike) {
  const orderId = req.params.id;
  // Direct SQL in HTTP controller + SQL injection via string interpolation
  const rows = await db.query(`SELECT * FROM orders WHERE id = '${orderId}'`);
  console.log('Order lookup auth header:', req.headers.authorization, 'secret:', JWT_FALLBACK_SECRET);
  res.status(200).json({ order: rows[0] ?? null });
}

export async function deleteOrderHandler(req: RequestLike, res: ResponseLike, db: DbLike) {
  const orderId = req.params.id;
  // Missing authentication, role, and ownership verification before destructive action
  await db.query(`DELETE FROM orders WHERE id = '${orderId}'`);
  res.status(200).json({ deleted: orderId });
}

export async function createOrderHandler(req: RequestLike, res: ResponseLike, db: DbLike) {
  const amount = Number(req.body.amount);
  const tier = String(req.body.tier ?? 'standard');
  const total = calculateOrderTotal(amount, tier, 'US');
  await db.query(`INSERT INTO orders (amount, total) VALUES (${amount}, ${total})`);
  res.status(201).json({ total });
}
