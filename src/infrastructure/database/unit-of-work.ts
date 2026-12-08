import type { Pool } from 'pg';
import type { Repositories, UnitOfWork } from '../../application/ports.js';
import { AppError } from '../../domain/errors.js';
import { PgAuth, PgInventory, PgMovements, PgOrganizations, PgUsers } from './repositories.js';
export function translateDatabaseError(error: unknown): unknown {
  const code =
    typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined;
  if (code === '23505')
    return new AppError('CONFLICT', 'Registro já existe ou operação já realizada.', 409);
  if (code === '23503' || code === '23001')
    return new AppError(
      'RESOURCE_IN_USE',
      'Recurso possui dependências ou histórico que deve ser preservado.',
      409,
    );
  if (code === '23514' || code === '22003')
    return new AppError('INVALID_STATE', 'Operação viola uma regra de integridade.', 409);
  if (code === '40P01' || code === '55P03' || code === '57014')
    return new AppError('TRANSACTION_BUSY', 'Operação concorrente; tente novamente.', 503);
  return error;
}
export class PgUnitOfWork implements UnitOfWork {
  constructor(private readonly pool: Pool) {}
  async run<T>(work: (r: Repositories) => Promise<T>): Promise<T> {
    const db = await this.pool.connect();
    try {
      await db.query('BEGIN');
      const result = await work({
        users: new PgUsers(db),
        auth: new PgAuth(db),
        organizations: new PgOrganizations(db),
        inventory: new PgInventory(db),
        movements: new PgMovements(db),
      });
      await db.query('COMMIT');
      return result;
    } catch (error) {
      await db.query('ROLLBACK');
      throw translateDatabaseError(error);
    } finally {
      db.release();
    }
  }
}
