import { buildApp } from './app';
import { env } from './config/env';
import { closeDb } from './db/client';
import { JobRunner } from './jobs/runner';

const app = await buildApp();

const runner = new JobRunner(app.log as never);
if (env.JOB_RUNNER_ENABLED) runner.start();

async function shutdown(signal: string) {
  app.log.info({ signal }, 'shutting down');
  await runner.stop();
  await app.close();
  await closeDb();
  process.exit(0);
}

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));

try {
  await app.listen({ port: env.PORT, host: env.HOST });
} catch (err) {
  app.log.error({ err }, 'failed to start');
  process.exit(1);
}
