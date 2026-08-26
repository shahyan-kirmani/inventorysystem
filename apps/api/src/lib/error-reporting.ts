import type { FastifyInstance } from 'fastify';
import { env } from '../config/env';
import { AppError } from './errors';

/**
 * Error reporting.
 *
 * Sentry is optional: without SENTRY_DSN this is a no-op, so a developer clone
 * needs no account and CI needs no secret. The @sentry/node package is loaded
 * dynamically for the same reason — it is not a hard dependency of running the
 * app.
 *
 * Expected domain errors (a 404, a 422 for insufficient stock) are NOT reported.
 * Alerting on them would bury the unexpected ones, which are the only kind worth
 * waking somebody for.
 */

interface SentryLike {
  init: (options: Record<string, unknown>) => void;
  captureException: (error: unknown, context?: Record<string, unknown>) => void;
}

let sentry: SentryLike | null = null;

export async function initErrorReporting(app: FastifyInstance): Promise<void> {
  const dsn = process.env.SENTRY_DSN;

  if (!dsn) {
    app.log.info('SENTRY_DSN is not set; error reporting is local only');
    return;
  }

  try {
    // The specifier is built at runtime so TypeScript does not require the
    // package to be installed for the project to typecheck or build.
    const moduleName = '@sentry/node';
    const imported = (await import(moduleName)) as unknown as SentryLike;
    imported.init({
      dsn,
      environment: env.NODE_ENV,
      release: process.env.APP_RELEASE,
      tracesSampleRate: Number(process.env.SENTRY_TRACES_SAMPLE_RATE ?? '0'),
    });
    sentry = imported;
    app.log.info('Sentry error reporting enabled');
  } catch {
    // Not installed: carry on rather than refusing to boot over telemetry.
    app.log.warn('SENTRY_DSN is set but @sentry/node is not installed; skipping');
  }
}

export function reportError(
  error: unknown,
  context: { requestId?: string; userId?: number | null; route?: string },
): void {
  // A handled domain error is an outcome, not an incident.
  if (error instanceof AppError && error.status < 500) return;
  sentry?.captureException(error, { extra: context });
}
