import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { ZodError } from 'zod';
import { ERROR_CODES, ERROR_STATUS, type ApiErrorBody } from '@inventory/shared';
import { AppError } from './errors';
import { reportError } from './error-reporting';

function zodDetails(err: ZodError) {
  return err.issues.map((i) => ({ path: i.path.join('.'), message: i.message, code: i.code }));
}

export function registerErrorHandler(app: FastifyInstance): void {
  app.setNotFoundHandler((req: FastifyRequest, reply: FastifyReply) => {
    const body: ApiErrorBody = {
      error: {
        code: ERROR_CODES.NOT_FOUND,
        message: `Route ${req.method} ${req.url} not found`,
        requestId: req.id,
      },
    };
    reply.status(404).send(body);
  });

  app.setErrorHandler((err: FastifyError | Error, req: FastifyRequest, reply: FastifyReply) => {
    if (err instanceof AppError) {
      req.log[err.status >= 500 ? 'error' : 'warn'](
        { err, code: err.code, details: err.details },
        err.message,
      );
      const body: ApiErrorBody = {
        error: { code: err.code, message: err.message, details: err.details, requestId: req.id },
      };
      return reply.status(err.status).send(body);
    }

    if (err instanceof ZodError) {
      req.log.warn({ issues: err.issues }, 'request validation failed');
      const body: ApiErrorBody = {
        error: {
          code: ERROR_CODES.VALIDATION_FAILED,
          message: 'Validation failed',
          details: zodDetails(err),
          requestId: req.id,
        },
      };
      return reply.status(ERROR_STATUS.VALIDATION_FAILED).send(body);
    }

    const fastifyErr = err as FastifyError;

    if (fastifyErr.statusCode === 429) {
      const body: ApiErrorBody = {
        error: { code: ERROR_CODES.RATE_LIMITED, message: err.message, requestId: req.id },
      };
      return reply.status(429).send(body);
    }

    if (fastifyErr.statusCode && fastifyErr.statusCode < 500) {
      const body: ApiErrorBody = {
        error: {
          code: ERROR_CODES.VALIDATION_FAILED,
          message: err.message,
          requestId: req.id,
        },
      };
      return reply.status(fastifyErr.statusCode).send(body);
    }

    req.log.error({ err }, 'unhandled error');
    reportError(err, {
      requestId: req.id,
      userId: req.user?.id ?? null,
      route: `${req.method} ${req.routeOptions?.url ?? req.url}`,
    });
    const body: ApiErrorBody = {
      error: {
        code: ERROR_CODES.INTERNAL_ERROR,
        message: 'Internal server error',
        requestId: req.id,
      },
    };
    return reply.status(500).send(body);
  });
}
