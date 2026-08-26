import './load-env';
import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().default(3001),
  HOST: z.string().default('0.0.0.0'),

  DATABASE_URL: z.string().min(1),
  TEST_DATABASE_URL: z.string().min(1).optional(),

  JWT_ACCESS_SECRET: z.string().min(16),
  JWT_REFRESH_SECRET: z.string().min(16),
  ACCESS_TOKEN_TTL: z.string().default('15m'),
  REFRESH_TOKEN_TTL: z.string().default('30d'),

  JOB_POLL_INTERVAL_MS: z.coerce.number().int().default(5000),
  JOB_RUNNER_ENABLED: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),
  JOB_BATCH_SIZE: z.coerce.number().int().default(5),

  BUSINESS_TIMEZONE: z.string().default('Asia/Karachi'),
  BASE_CURRENCY: z.string().length(3).default('GBP'),

  IDEMPOTENCY_TTL_HOURS: z.coerce.number().int().default(24),
  WEB_ORIGIN: z.string().default('http://localhost:5173'),
  COOKIE_SECRET: z.string().min(16).default('change_me_dev_only_cookie_secret'),
  LOG_LEVEL: z.string().default('info'),
});

export type Env = z.infer<typeof envSchema> & { isTest: boolean; activeDatabaseUrl: string };

function load(): Env {
  const parsed = envSchema.safeParse(process.env);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((i) => `  ${i.path.join('.')}: ${i.message}`)
      .join('\n');
    throw new Error(`Invalid environment:\n${issues}`);
  }
  const isTest = parsed.data.NODE_ENV === 'test' || process.env.VITEST === 'true';
  if (isTest && !parsed.data.TEST_DATABASE_URL) {
    throw new Error('TEST_DATABASE_URL must be set when running tests');
  }
  return {
    ...parsed.data,
    isTest,
    activeDatabaseUrl: isTest ? parsed.data.TEST_DATABASE_URL! : parsed.data.DATABASE_URL,
  };
}

export const env: Env = load();
