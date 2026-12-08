import { ensure } from './errors.js';
import type { Asset, MaterialStatus, Movement, MovementStatus, Role } from './models.js';
export function materialStatus(quantity: number, minimum: number): MaterialStatus {
  ensure(
    Number.isInteger(quantity) && quantity >= 0 && Number.isInteger(minimum) && minimum >= 0,
    'INVALID_QUANTITY',
    'Quantidades devem ser inteiros não negativos.',
  );
  return quantity === 0 ? 'ESGOTADO' : quantity <= minimum ? 'CRITICO' : 'DISPONIVEL';
}
export function positiveQuantity(quantity: number): void {
  ensure(
    Number.isInteger(quantity) && quantity > 0 && quantity <= 2147483647,
    'INVALID_QUANTITY',
    'Quantidade deve ser um inteiro positivo.',
  );
}
export function requireRole(role: Role, allowed: readonly Role[]): void {
  ensure(allowed.includes(role), 'FORBIDDEN', 'Seu papel não permite esta operação.', 403);
}
export const managers: readonly Role[] = ['DIRETOR', 'COORDENADOR', 'GERENCIADOR'];
export function loanStatus(
  loan: Pick<Movement, 'type' | 'status' | 'due_at'>,
  now: Date,
): MovementStatus {
  return loan.type === 'EMPRESTIMO' &&
    loan.status !== 'CONCLUIDO' &&
    loan.due_at &&
    loan.due_at < now
    ? 'ATRASADO'
    : loan.status;
}
export function canLendAsset(asset: Asset): void {
  ensure(
    asset.status === 'DISPONIVEL' && asset.condition !== 'MANUTENCAO',
    'ASSET_UNAVAILABLE',
    'Patrimônio deve estar disponível e fora de manutenção.',
    409,
  );
}
