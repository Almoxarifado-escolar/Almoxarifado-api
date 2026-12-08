import { ensure, missing } from '../domain/errors.js';
import type {
  Actor,
  AssetFilter,
  AssetStatus,
  Condition,
  MaterialFilter,
  PageQuery,
  Scope,
  Unit,
} from '../domain/models.js';
import { managers, materialStatus, requireRole } from '../domain/rules.js';
import { organizationAccess, stockAccess } from './access.js';
import type { Repositories, Runtime, UnitOfWork } from './ports.js';
export class InventoryUseCases {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly runtime: Runtime,
  ) {}
  stocks(actor: Actor, orgId: string, query: PageQuery) {
    return this.uow.run(async (r) => {
      await organizationAccess(r, actor, orgId, this.runtime);
      return r.inventory.stocks(orgId, query);
    });
  }
  stock(actor: Actor, scope: Scope) {
    return this.uow.run(async (r) => (await stockAccess(r, actor, scope, this.runtime)).stock);
  }
  createStock(actor: Actor, orgId: string, name: string) {
    return this.uow.run(async (r) => {
      const { member } = await organizationAccess(r, actor, orgId, this.runtime);
      requireRole(member.role, ['DIRETOR', 'COORDENADOR']);
      return r.inventory.createStock({ id: this.runtime.id(), organization_id: orgId, name });
    });
  }
  updateStock(actor: Actor, scope: Scope, name: string) {
    return this.uow.run(async (r) => {
      const { member, stock } = await stockAccess(r, actor, scope, this.runtime);
      requireRole(member.role, ['DIRETOR', 'COORDENADOR']);
      return r.inventory.updateStock({ ...stock, name });
    });
  }
  deleteStock(actor: Actor, scope: Scope) {
    return this.uow.run(async (r) => {
      const { member } = await stockAccess(r, actor, scope, this.runtime);
      requireRole(member.role, ['DIRETOR', 'COORDENADOR']);
      await r.inventory.deleteStock(scope.stockId);
    });
  }
  materials(actor: Actor, scope: Scope, query: MaterialFilter) {
    return this.uow.run(async (r) => {
      await stockAccess(r, actor, scope, this.runtime);
      return r.inventory.materials(scope.stockId, query);
    });
  }
  assets(actor: Actor, scope: Scope, query: AssetFilter) {
    return this.uow.run(async (r) => {
      await stockAccess(r, actor, scope, this.runtime);
      return r.inventory.assets(scope.stockId, query);
    });
  }
  getMaterial(actor: Actor, scope: Scope, id: string) {
    return this.uow.run(async (r) => {
      await stockAccess(r, actor, scope, this.runtime);
      const item = await r.inventory.material(scope.stockId, id);
      if (!item) throw missing();
      return item;
    });
  }
  getAsset(actor: Actor, scope: Scope, id: string) {
    return this.uow.run(async (r) => {
      await stockAccess(r, actor, scope, this.runtime);
      const item = await r.inventory.asset(scope.stockId, id);
      if (!item) throw missing();
      return item;
    });
  }
  private entry(
    r: Repositories,
    actor: Actor,
    stockId: string,
    quantity: number,
    materialId: string | null,
    assetId: string | null,
  ) {
    return r.movements.create({
      id: this.runtime.id(),
      stock_id: stockId,
      responsible_user_id: actor.userId,
      material_id: materialId,
      asset_id: assetId,
      type: 'ENTRADA',
      quantity,
      occurred_at: this.runtime.now(),
      due_at: null,
      returned_at: null,
      loan_id: null,
      status: 'CONCLUIDO',
    });
  }
  createMaterial(
    actor: Actor,
    scope: Scope,
    input: { name: string; unit: Unit; minimum_stock: number; initial_quantity: number },
  ) {
    return this.uow.run(async (r) => {
      const { member } = await stockAccess(r, actor, scope, this.runtime);
      requireRole(member.role, managers);
      const item = await r.inventory.createMaterial({
        id: this.runtime.id(),
        stock_id: scope.stockId,
        name: input.name,
        unit: input.unit,
        minimum_stock: input.minimum_stock,
        quantity: input.initial_quantity,
        stock_status: materialStatus(input.initial_quantity, input.minimum_stock),
      });
      if (item.quantity > 0)
        await this.entry(r, actor, scope.stockId, item.quantity, item.id, null);
      return item;
    });
  }
  updateMaterial(
    actor: Actor,
    scope: Scope,
    id: string,
    input: { name?: string; unit?: Unit; minimum_stock?: number },
  ) {
    return this.uow.run(async (r) => {
      const { member } = await stockAccess(r, actor, scope, this.runtime);
      requireRole(member.role, managers);
      const item = await r.inventory.material(scope.stockId, id, true);
      if (!item) throw missing();
      // Explicit assignment protects the use case even when called outside HTTP.
      const next = {
        ...item,
        name: input.name ?? item.name,
        unit: input.unit ?? item.unit,
        minimum_stock: input.minimum_stock ?? item.minimum_stock,
      };
      next.stock_status = materialStatus(next.quantity, next.minimum_stock);
      return r.inventory.updateMaterial(next);
    });
  }
  createAsset(
    actor: Actor,
    scope: Scope,
    input: { name: string; asset_tag: string; condition: Condition },
  ) {
    return this.uow.run(async (r) => {
      const { member } = await stockAccess(r, actor, scope, this.runtime);
      requireRole(member.role, managers);
      const item = await r.inventory.createAsset({
        id: this.runtime.id(),
        stock_id: scope.stockId,
        name: input.name,
        asset_tag: input.asset_tag,
        condition: input.condition,
        status: 'DISPONIVEL',
      });
      await this.entry(r, actor, scope.stockId, 1, null, item.id);
      return item;
    });
  }
  updateAsset(
    actor: Actor,
    scope: Scope,
    id: string,
    input: { name?: string; asset_tag?: string; condition?: Condition; status?: AssetStatus },
  ) {
    return this.uow.run(async (r) => {
      const { member } = await stockAccess(r, actor, scope, this.runtime);
      requireRole(member.role, managers);
      const item = await r.inventory.asset(scope.stockId, id, true);
      if (!item) throw missing();
      if (input.status !== undefined)
        ensure(
          ['DISPONIVEL', 'EM_USO'].includes(item.status) &&
            ['DISPONIVEL', 'EM_USO'].includes(input.status),
          'INVALID_ASSET_TRANSITION',
          'Somente DISPONIVEL ↔ EM_USO pode ser alterado no cadastro.',
          409,
        );
      ensure(
        input.condition === undefined || item.status !== 'EMPRESTADO',
        'OPEN_LOAN',
        'Condição só pode ser alterada após a devolução.',
        409,
      );
      const next = {
        ...item,
        name: input.name ?? item.name,
        asset_tag: input.asset_tag ?? item.asset_tag,
        condition: input.condition ?? item.condition,
        status: input.status ?? item.status,
      };
      ensure(
        next.status !== 'EM_USO' || next.condition !== 'MANUTENCAO',
        'INVALID_ASSET_TRANSITION',
        'Patrimônio em manutenção não pode estar em uso.',
        409,
      );
      return r.inventory.updateAsset(next);
    });
  }
  deleteItem(actor: Actor, scope: Scope, id: string, kind: 'material' | 'asset') {
    return this.uow.run(async (r) => {
      const { member } = await stockAccess(r, actor, scope, this.runtime);
      requireRole(member.role, ['DIRETOR', 'COORDENADOR']);
      const item =
        kind === 'material'
          ? await r.inventory.material(scope.stockId, id)
          : await r.inventory.asset(scope.stockId, id);
      if (!item) throw missing();
      if (kind === 'material') await r.inventory.deleteMaterial(id);
      else await r.inventory.deleteAsset(id);
    });
  }
}
