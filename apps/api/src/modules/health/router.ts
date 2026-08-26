import type { FastifyInstance } from 'fastify';
import { sql } from 'drizzle-orm';
import { db } from '../../db/client';

export default async function healthRouter(app: FastifyInstance): Promise<void> {
  app.get('/health', async () => ({ status: 'ok', uptime: process.uptime() }));

  app.get('/health/ready', async (_req, reply) => {
    try {
      await db.execute(sql`SELECT 1`);
      return { status: 'ok', database: 'up' };
    } catch (err) {
      reply.status(503);
      return { status: 'degraded', database: 'down', error: (err as Error).message };
    }
  });
}
