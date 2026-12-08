import { ensure, missing } from '../domain/errors.js';
import type { Actor, Movement, MovementFilter, Scope } from '../domain/models.js';
import {
  canLendAsset,
  managers,
  materialStatus,
  positiveQuantity,
  requireRole,
} from '../domain/rules.js';
import { stockAccess } from './access.js';
import type { Repositories, Runtime, UnitOfWork } from './ports.js';
export interface MovementInput {
  material_id?: string;
  asset_id?: string;
  quantity: number;
  due_at?: string;
}
export class MovementUseCases {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly runtime: Runtime,
  ) {}
  list(actor: Actor, scope: Scope, filter: MovementFilter) {
    return this.uow.run(async (r) => {
      const { member } = await stockAccess(r, actor, scope, this.runtime);
      if (member.role === 'PROFESSOR') {
        ensure(
          !filter.type || filter.type === 'EMPRESTIMO',
          'FORBIDDEN',
          'Professor consulta somente seus empréstimos.',
          403,
        );
        ensure(
          !filter.responsible_user_id || filter.responsible_user_id === actor.userId,
          'FORBIDDEN',
          'Professor consulta somente seus empréstimos.',
          403,
        );
        filter = { ...filter, type: 'EMPRESTIMO', responsible_user_id: actor.userId };
      }
      return r.movements.list(scope.stockId, filter);
    });
  }
  get(actor: Actor, scope: Scope, id: string) {
    return this.uow.run(async (r) => {
      const { member } = await stockAccess(r, actor, scope, this.runtime);
      const movement = await r.movements.byId(scope.stockId, id);
      if (!movement) throw missing();
      ensure(
        member.role !== 'PROFESSOR' ||
          (movement.type === 'EMPRESTIMO' && movement.responsible_user_id === actor.userId),
        'FORBIDDEN',
        'Professor consulta somente seus empréstimos.',
        403,
      );
      return movement;
    });
  }
  async record(
    actor: Actor,
    scope: Scope,
    type: 'ENTRADA' | 'SAIDA' | 'EMPRESTIMO',
    input: MovementInput,
  ) {
    positiveQuantity(input.quantity);
    ensure(
      Boolean(input.material_id) !== Boolean(input.asset_id),
      'INVALID_ITEM',
      'Informe exatamente um material ou patrimônio.',
    );
    return this.uow.run(async (r) => {
      const { member } = await stockAccess(r, actor, scope, this.runtime);
      if (type !== 'EMPRESTIMO') requireRole(member.role, managers);
      const now = this.runtime.now();
      const due = input.due_at ? new Date(input.due_at) : null;
      if (type === 'EMPRESTIMO')
        ensure(
          due && Number.isFinite(due.getTime()) && due > now,
          'INVALID_DUE_DATE',
          'Empréstimo exige prazo futuro.',
        );
      else ensure(!input.due_at, 'INVALID_DUE_DATE', 'Prazo é permitido somente para empréstimos.');
      if (input.material_id) {
        const item = await r.inventory.material(scope.stockId, input.material_id, true);
        if (!item) throw missing();
        const quantity = item.quantity + (type === 'ENTRADA' ? input.quantity : -input.quantity);
        ensure(quantity >= 0, 'INSUFFICIENT_STOCK', 'Saldo insuficiente.', 409);
        ensure(
          quantity <= 2147483647,
          'QUANTITY_OVERFLOW',
          'Saldo excede o limite suportado.',
          409,
        );
        await r.inventory.updateMaterial({
          ...item,
          quantity,
          stock_status: materialStatus(quantity, item.minimum_stock),
        });
      } else {
        ensure(
          input.quantity === 1,
          'INVALID_QUANTITY',
          'Patrimônio deve ter quantidade igual a 1.',
        );
        const item = await r.inventory.asset(scope.stockId, input.asset_id!, true);
        if (!item) throw missing();
        ensure(
          type !== 'ENTRADA',
          'ASSET_ALREADY_INCORPORATED',
          'A entrada do patrimônio é registrada no cadastro.',
          409,
        );
        if (type === 'EMPRESTIMO') canLendAsset(item);
        else
          ensure(
            ['DISPONIVEL', 'EM_USO'].includes(item.status),
            'ASSET_UNAVAILABLE',
            'Patrimônio emprestado ou baixado não pode ter saída definitiva.',
            409,
          );
        await r.inventory.updateAsset({
          ...item,
          status: type === 'EMPRESTIMO' ? 'EMPRESTADO' : 'BAIXADO',
        });
      }
      return r.movements.create({
        id: this.runtime.id(),
        stock_id: scope.stockId,
        responsible_user_id: actor.userId,
        material_id: input.material_id ?? null,
        asset_id: input.asset_id ?? null,
        type,
        quantity: input.quantity,
        occurred_at: now,
        due_at: due,
        returned_at: null,
        loan_id: null,
        status: type === 'EMPRESTIMO' ? 'PENDENTE' : 'CONCLUIDO',
      });
    });
  }
  returnLoan(actor: Actor, scope: Scope, loanId: string) {
    return this.uow.run(async (r) => {
      const { member } = await stockAccess(r, actor, scope, this.runtime);
      const loan = await r.movements.byId(scope.stockId, loanId, true);
      if (!loan) throw missing();
      ensure(
        loan.type === 'EMPRESTIMO' && loan.status !== 'CONCLUIDO' && !loan.returned_at,
        'LOAN_NOT_OPEN',
        'Empréstimo inválido ou já devolvido.',
        409,
      );
      ensure(
        member.role !== 'PROFESSOR' || loan.responsible_user_id === actor.userId,
        'FORBIDDEN',
        'Professor só pode devolver seu próprio empréstimo.',
        403,
      );
      await this.restore(r, loan);
      const now = this.runtime.now();
      await r.movements.completeLoan(loan.id, now);
      return r.movements.create({
        id: this.runtime.id(),
        stock_id: loan.stock_id,
        responsible_user_id: actor.userId,
        material_id: loan.material_id,
        asset_id: loan.asset_id,
        quantity: loan.quantity,
        type: 'DEVOLUCAO',
        occurred_at: now,
        due_at: null,
        returned_at: now,
        loan_id: loan.id,
        status: 'CONCLUIDO',
      });
    });
  }
  private async restore(r: Repositories, loan: Movement) {
    if (loan.material_id) {
      const item = await r.inventory.material(loan.stock_id, loan.material_id, true);
      if (!item) throw missing();
      const quantity = item.quantity + loan.quantity;
      ensure(quantity <= 2147483647, 'QUANTITY_OVERFLOW', 'Saldo excede o limite suportado.', 409);
      await r.inventory.updateMaterial({
        ...item,
        quantity,
        stock_status: materialStatus(quantity, item.minimum_stock),
      });
    } else {
      const item = await r.inventory.asset(loan.stock_id, loan.asset_id!, true);
      if (!item) throw missing();
      ensure(
        item.status === 'EMPRESTADO',
        'INVALID_ASSET_STATE',
        'Patrimônio não está emprestado.',
        409,
      );
      await r.inventory.updateAsset({ ...item, status: 'DISPONIVEL' });
    }
  }
}
