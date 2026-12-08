import { z } from 'zod';
const bool = z.enum(['true', 'false']).transform((v) => v === 'true');
const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    DATABASE_URL: z
      .string()
      .url()
      .refine((v) => /^postgres(ql)?:/.test(v)),
    DB_POOL_MAX: z.coerce.number().int().min(1).max(100).default(10),
    JWT_SECRET: z.string().min(32),
    JWT_ISSUER: z.string().min(1).default('almoxarifado-api'),
    JWT_AUDIENCE: z.string().min(1).default('almoxarifado-client'),
    ACCESS_TOKEN_SECONDS: z.coerce.number().int().min(60).max(3600).default(900),
    REFRESH_TOKEN_DAYS: z.coerce.number().int().min(1).max(90).default(7),
    RESET_TOKEN_MINUTES: z.coerce.number().int().min(5).max(60).default(15),
    BCRYPT_ROUNDS: z.coerce.number().int().min(10).max(15).default(12),
    CORS_ORIGINS: z.string().default('http://localhost:5173'),
    TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(5).default(0),
    AUTH_RATE_LIMIT: z.coerce.number().int().min(1).max(1000).default(20),
    MAIL_MODE: z.enum(['smtp', 'development']).default('smtp'),
    SMTP_HOST: z.string().min(1),
    SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(587),
    SMTP_SECURE: bool.default(false),
    SMTP_USER: z.string().optional(),
    SMTP_PASSWORD: z.string().optional(),
    MAIL_FROM: z.email(),
    RESET_PASSWORD_URL: z.url(),
  })
  .superRefine((e, ctx) => {
    const add = (path: string, message: string) =>
      ctx.addIssue({ code: 'custom', path: [path], message });
    if (e.NODE_ENV === 'production' && e.MAIL_MODE === 'development')
      add('MAIL_MODE', 'Modo de desenvolvimento proibido em produção');
    if (e.NODE_ENV === 'production' && !e.RESET_PASSWORD_URL.startsWith('https://'))
      add('RESET_PASSWORD_URL', 'HTTPS obrigatório em produção');
    if (!!e.SMTP_USER !== !!e.SMTP_PASSWORD)
      add('SMTP_USER', 'Informe usuário e senha SMTP juntos');
    for (const origin of e.CORS_ORIGINS.split(',')
      .map((x) => x.trim())
      .filter(Boolean)) {
      try {
        if (new URL(origin).origin !== origin)
          add('CORS_ORIGINS', 'Use origens explícitas sem caminhos ou barra final');
      } catch {
        add('CORS_ORIGINS', 'Origem inválida');
      }
    }
  });
export type Config = z.infer<typeof envSchema>;
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const result = envSchema.safeParse(env);
  if (!result.success)
    throw new Error(
      `Configuração inválida: ${result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`,
    );
  return result.data;
}
