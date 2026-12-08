import pg from 'pg';
import { AuthUseCases } from './application/auth.js';
import { OrganizationUseCases } from './application/organizations.js';
import { InventoryUseCases } from './application/inventory.js';
import { MovementUseCases } from './application/movements.js';
import type { Mailer, Runtime, UnitOfWork } from './application/ports.js';
import type { Config } from './infrastructure/config.js';
import { PgUnitOfWork } from './infrastructure/database/unit-of-work.js';
import { BcryptHasher, JwtTokens, runtime } from './infrastructure/services/security.js';
import { SmtpMailer } from './infrastructure/services/mailer.js';
export function createPool(config: Config) {
  const pool = new pg.Pool({
    connectionString: config.DATABASE_URL,
    max: config.DB_POOL_MAX,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 5000,
    statement_timeout: 15000,
    lock_timeout: 10000,
    idle_in_transaction_session_timeout: 30000,
    application_name: 'almoxarifado-api',
  });
  pool.on('error', () => console.error(JSON.stringify({ event: 'database_pool_error' })));
  return pool;
}
export function compose(
  config: Config,
  pool: pg.Pool,
  overrides: { mailer?: Mailer; runtime?: Runtime; uow?: UnitOfWork } = {},
) {
  const uow = overrides.uow ?? new PgUnitOfWork(pool);
  const clock = overrides.runtime ?? runtime;
  return {
    auth: new AuthUseCases(
      uow,
      new BcryptHasher(config.BCRYPT_ROUNDS),
      new JwtTokens(
        config.JWT_SECRET,
        config.ACCESS_TOKEN_SECONDS,
        config.JWT_ISSUER,
        config.JWT_AUDIENCE,
      ),
      overrides.mailer ?? new SmtpMailer(config),
      clock,
      config.REFRESH_TOKEN_DAYS,
      config.RESET_TOKEN_MINUTES,
    ),
    organizations: new OrganizationUseCases(uow, clock),
    inventory: new InventoryUseCases(uow, clock),
    movements: new MovementUseCases(uow, clock),
    health: async () => {
      await pool.query('SELECT 1');
      return { status: 'ok' as const };
    },
  };
}
export type Services = ReturnType<typeof compose>;
