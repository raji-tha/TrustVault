import type { NextFunction, Request, Response } from 'express';
import { forbidden } from '../lib/errors.js';
import { timingSafeEqualHex } from '../lib/crypto.js';

const STATE_CHANGING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * Validates the synchronizer CSRF token bound to the server-side session
 * on all authenticated state-changing requests.
 */
export function requireCsrf(req: Request, _res: Response, next: NextFunction): void {
  if (!STATE_CHANGING_METHODS.has(req.method.toUpperCase())) {
    next();
    return;
  }

  const expected = req.sessionCsrfToken;
  const provided = req.header('x-csrf-token');

  if (!expected || !provided || !timingSafeEqualHex(expected, provided)) {
    next(forbidden('Invalid or missing CSRF token', 'CSRF_INVALID'));
    return;
  }

  next();
}
