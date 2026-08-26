import { ERROR_CODES, ERROR_STATUS, type ErrorCode } from '@inventory/shared';

/**
 * Every domain error extends AppError and carries a code. The Fastify error
 * handler maps the code to an HTTP status — never throw raw strings.
 */
export class AppError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  readonly details?: unknown;
  readonly expose: boolean;

  constructor(code: ErrorCode, message: string, details?: unknown) {
    super(message);
    this.name = new.target.name;
    this.code = code;
    this.status = ERROR_STATUS[code];
    this.details = details;
    this.expose = this.status < 500;
    Error.captureStackTrace?.(this, new.target);
  }
}

export class ValidationError extends AppError {
  constructor(message = 'Validation failed', details?: unknown) {
    super(ERROR_CODES.VALIDATION_FAILED, message, details);
  }
}

export class UnauthenticatedError extends AppError {
  constructor(message = 'Authentication required') {
    super(ERROR_CODES.UNAUTHENTICATED, message);
  }
}

export class InvalidCredentialsError extends AppError {
  constructor(message = 'Invalid email or password') {
    super(ERROR_CODES.INVALID_CREDENTIALS, message);
  }
}

export class ForbiddenError extends AppError {
  constructor(message = 'You do not have permission to do that', details?: unknown) {
    super(ERROR_CODES.FORBIDDEN, message, details);
  }
}

export class NotFoundError extends AppError {
  constructor(entity = 'Resource', id?: string | number) {
    super(ERROR_CODES.NOT_FOUND, id === undefined ? `${entity} not found` : `${entity} ${id} not found`);
  }
}

export class ConflictError extends AppError {
  constructor(message = 'Conflict', details?: unknown) {
    super(ERROR_CODES.CONFLICT, message, details);
  }
}

/**
 * Raised when a movement would break a domain invariant:
 *   on_hand >= 0, reserved >= 0, reserved <= on_hand.
 * Carries the offending numbers so the caller can show what was actually available.
 */
export class InsufficientStockError extends AppError {
  constructor(
    message: string,
    details: {
      variantId: number;
      warehouseId: number;
      requested: number;
      available?: number;
      onHand?: number;
      reserved?: number;
    },
  ) {
    super(ERROR_CODES.INSUFFICIENT_STOCK, message, details);
  }
}

export class InvalidStateTransitionError extends AppError {
  constructor(from: string, to: string, entity = 'Entity') {
    super(
      ERROR_CODES.INVALID_STATE_TRANSITION,
      `${entity} cannot move from ${from} to ${to}`,
      { from, to },
    );
  }
}
