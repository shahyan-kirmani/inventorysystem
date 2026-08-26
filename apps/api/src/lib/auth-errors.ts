import { ERROR_CODES } from '@inventory/shared';
import { AppError } from './errors';

export class TokenExpiredError extends AppError {
  constructor(message = 'Token is invalid or expired') {
    super(ERROR_CODES.TOKEN_EXPIRED, message);
  }
}
