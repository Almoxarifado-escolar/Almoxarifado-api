import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MovementUseCases } from '../../src/application/movements.js';
import { OrganizationUseCases } from '../../src/application/organizations.js';
import type { Repositories, UnitOfWork } from '../../src/application/ports.js';
import type { Role } from '../../src/domain/models.js';
const actor = { userId: 'user', sessionId: 'session' };
const now = new Date('2026-01-01T00:00:00Z');
const runtime = { now: () => now, id: () => 'new-id' };
function fixture(role: Role = 'PROFESSOR') {
  const calls: unknown[] = [];
  const unimplemented = new Proxy(
    {},
    {
      get: (_t, key) => () => {
        throw new Error(`Unexpected repository call ${String(key)}`);
      },
    },
  );
  const r = {
    users: { ...unimplemented, byId: async () => ({ id: 'user', active: true }) },
    auth: {
      ...unimplemented,
      session: async () => ({
        user_id: 'user',
        revoked_at: null,
        expires_at: new Date('2027-01-01'),
      }),
    },
    organizations: {
      ...unimplemented,
      byId: async () => ({ id: 'org', owner_id: 'user', active: true }),
      member: async () => ({ role }),
      create: async (org: unknown) => {
        calls.push(org);
        return org;
      },
      addMember: async (...args: unknown[]) => {
        calls.push(args);
      },
    },
    inventory: {
      ...unimplemented,
      stock: async () => ({ id: 'stock' }),
      material: async () => ({ id: 'material', quantity: 3, minimum_stock: 2 }),
      updateMaterial: async (item: unknown) => {
        calls.push(item);
      },
    },
    movements: {
      ...unimplemented,
      create: async (m: unknown) => {
        calls.push(m);
        return m;
      },
    },
  } as unknown as Repositories;
  const uow: UnitOfWork = { run: async (work) => work(r) };
  return { r, uow, calls };
}
test('caso de uso impede saída pelo professor sem depender do controller', async () => {
  const { uow, calls } = fixture();
  await assert.rejects(
    () =>
      new MovementUseCases(uow, runtime).record(
        actor,
        { organizationId: 'org', stockId: 'stock' },
        'SAIDA',
        { material_id: 'material', quantity: 1 },
      ),
    { code: 'FORBIDDEN' },
  );
  assert.equal(calls.length, 0);
});
test('caso de uso rejeita saldo insuficiente antes de persistir', async () => {
  const { uow, calls } = fixture('GERENCIADOR');
  await assert.rejects(
    () =>
      new MovementUseCases(uow, runtime).record(
        actor,
        { organizationId: 'org', stockId: 'stock' },
        'SAIDA',
        { material_id: 'material', quantity: 4 },
      ),
    { code: 'INSUFFICIENT_STOCK' },
  );
  assert.equal(calls.length, 0);
});
test('caso de uso calcula saldo e responsável autenticado', async () => {
  const { uow, calls } = fixture('GERENCIADOR');
  const result = await new MovementUseCases(uow, runtime).record(
    actor,
    { organizationId: 'org', stockId: 'stock' },
    'SAIDA',
    { material_id: 'material', quantity: 1 },
  );
  assert.equal(result.responsible_user_id, actor.userId);
  assert.deepEqual(calls[0], {
    id: 'material',
    quantity: 2,
    minimum_stock: 2,
    stock_status: 'CRITICO',
  });
});
test('criação da organização inclui proprietário DIRETOR na unidade de trabalho', async () => {
  const { uow, calls } = fixture();
  await new OrganizationUseCases(uow, runtime).create(actor, 'Escola');
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1], ['new-id', 'user', 'DIRETOR']);
});
