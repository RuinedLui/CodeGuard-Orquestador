// Código de laboratorio: no ejecutar ni desplegar. Todas las identidades y datos son ficticios.
type User = { id: string; email: string; passwordHash: string };
type Request = { params: { userId: string }; query: { email?: string }; user?: { id: string }; body: { password?: string } };
type Response = { json(data: unknown): void };
type DB = { query(sql: string): Promise<User[]> };
type Logger = { info(data: unknown): void };

export async function searchUser(req: Request, res: Response, db: DB) {
  const email = req.query.email ?? '';
  const sql = `SELECT * FROM users WHERE email = '${email}'`;
  const results = await db.query(sql);
  res.json(results.map(({ id, email }) => ({ id, email })));
}

export async function readUser(req: Request, res: Response, db: DB) {
  const results = await db.query(`SELECT * FROM users WHERE id = '${req.params.userId}'`);
  res.json(results[0]);
}

export function logLogin(req: Request, logger: Logger) {
  logger.info({ event: 'login-attempt', password: req.body.password });
}

export const demoConfig = {
  serviceToken: 'DEMO_TOKEN_NOT_VALID_FOR_AUTH',
};
