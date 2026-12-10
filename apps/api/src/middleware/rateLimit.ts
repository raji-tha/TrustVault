import rateLimit from 'express-rate-limit';

const isTest = () => process.env.NODE_ENV === 'test';

export const authRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 25,
  standardHeaders: true,
  legacyHeaders: false,
  skip: () => isTest() && process.env.ENABLE_RATE_LIMIT_IN_TEST !== 'true',
  message: {
    error: {
      code: 'RATE_LIMITED',
      message: 'Too many authentication attempts. Please try again later.',
    },
  },
});

export const uploadRateLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  skip: () => isTest(),
  message: {
    error: {
      code: 'RATE_LIMITED',
      message: 'Upload rate limit exceeded. Please wait a moment.',
    },
  },
});

export const shareRateLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  max: 100,
  standardHeaders: true,
  legacyHeaders: false,
  skip: () => isTest(),
  message: {
    error: {
      code: 'RATE_LIMITED',
      message: 'Too many share requests. Please try again later.',
    },
  },
});

export const userSearchRateLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  skip: () => isTest(),
  message: {
    error: {
      code: 'RATE_LIMITED',
      message: 'Too many user lookup requests. Please wait a minute.',
    },
  },
});

export const paymentRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  skip: () => isTest(),
  message: {
    error: {
      code: 'RATE_LIMITED',
      message: 'Too many payment requests. Please try again later.',
    },
  },
});
