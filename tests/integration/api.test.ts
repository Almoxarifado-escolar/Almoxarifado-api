import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import request from 'supertest';
import SwaggerParser from '@apidevtools/swagger-parser';
import { migrate } from '../../src/infrastructure/database/migrate.js';
import { PgUnitOfWork } from '../../src/infrastructure/database/unit-of-work.js';
import { compose } from '../../src/composition.js';
import { loadConfig } from '../../src/infrastructure/config.js';
import { createApp } from '../../src/presentation/app.js';
import type { Actor } from '../../src/domain/models.js';
import type { UnitOfWork } from '../../src/application/ports.js';
import { MovementUseCases } from '../../src/application/movements.js';
import { OrganizationUseCases } from '../../src/application/organizations.js';
import { runtime } from '../../src/infrastructure/services/security.js';
import * as schemas from '../../src/presentation/schemas.js';
const url = process.env.TEST_DATABASE_URL;
assert.ok(
  url,
  'Defina TEST_DATABASE_URL para um banco exclusivo terminado em _test. Integração não é ignorada silenciosamente.',
);
const parsed = new URL(url);
assert.match(parsed.pathname, /\w+_test$/, 'Banco de testes deve terminar em _test.');
if (process.env.DATABASE_URL)
  assert.notEqual(
    new URL(process.env.DATABASE_URL).pathname,
    parsed.pathname,
    'Não use o banco de desenvolvimento.',
  );
const schema = `test_${randomBytes(8).toString('hex')}`;
const admin = new pg.Pool({ connectionString: url, max: 1 });
const pool = new pg.Pool({
  connectionString: url,
  max: 15,
  options: `-c search_path=${schema},public`,
  statement_timeout: 15000,
});
const config = loadConfig({
  NODE_ENV: 'test',
  DATABASE_URL: url,
  JWT_SECRET: 'test-only-secret-'.repeat(4),
  BCRYPT_ROUNDS: '10',
  AUTH_RATE_LIMIT: '1000',
  SMTP_HOST: 'localhost',
  MAIL_FROM: 'test@example.com',
  RESET_PASSWORD_URL: 'http://localhost/reset',
  MAIL_MODE: 'development',
});
const mails: { email: string; token: string }[] = [];
let mailFailure = false;
const services = compose(config, pool, {
  mailer: {
    sendPasswordReset: async (email, token) => {
      if (mailFailure) throw new Error('simulated SMTP failure');
      mails.push({ email, token });
    },
  },
});
const { app, openapi } = createApp(services, config);
const api = request(app);
const password = 'SenhaSegura123!';
let counter = 0;
async function user() {
  const email = `user-${++counter}@example.com`;
  const reg = await api
    .post('/api/v1/auth/register')
    .send({ email, name: 'Usuário teste', password })
    .expect(201);
  const login = await api.post('/api/v1/auth/login').send({ email, password }).expect(200);
  return {
    id: reg.body.id as string,
    email,
    access: login.body.access_token as string,
    refresh: login.body.refresh_token as string,
  };
}
type TestUser = Awaited<ReturnType<typeof user>>;
const auth = (u: TestUser) => ({ Authorization: `Bearer ${u.access}` });
async function fixture(quantity = 10) {
  const owner = await user();
  const org = (
    await api.post('/api/v1/organizations').set(auth(owner)).send({ name: 'Escola' }).expect(201)
  ).body;
  const stocks = `/api/v1/organizations/${org.id}/stocks`;
  const stock = (await api.post(stocks).set(auth(owner)).send({ name: 'Principal' }).expect(201))
    .body;
  const base = `${stocks}/${stock.id}`;
  const material = (
    await api
      .post(`${base}/materials`)
      .set(auth(owner))
      .send({ name: 'Papel', unit: 'PACOTE', initial_quantity: quantity, minimum_stock: 3 })
      .expect(201)
  ).body;
  return { owner, org, stock, material, base };
}
async function addMember(
  f: Awaited<ReturnType<typeof fixture>>,
  role: 'PROFESSOR' | 'GERENCIADOR' | 'COORDENADOR' | 'DIRETOR',
) {
  const u = await user();
  await api
    .post(`/api/v1/organizations/${f.org.id}/members`)
    .set(auth(f.owner))
    .send({ email: u.email, role })
    .expect(201);
  return u;
}
const future = () => new Date(Date.now() + 3600000).toISOString();
async function loan(f: Awaited<ReturnType<typeof fixture>>, u = f.owner, quantity = 4) {
  return (
    await api
      .post(`${f.base}/loans`)
      .set(auth(u))
      .send({ material_id: f.material.id, quantity, due_at: future() })
      .expect(201)
  ).body;
}
before(async () => {
  await admin.query(`CREATE SCHEMA ${schema}`);
  await migrate(pool);
  await migrate(pool);
});
after(async () => {
  await pool.end();
  await admin.query(`DROP SCHEMA ${schema} CASCADE`);
  await admin.end();
});
test('cadastro, UUID v7, hash bcrypt, e-mail único e perfil autenticado', async () => {
  const u = await user();
  assert.match(u.id, /^[\da-f-]{14}7/);
  const profile = await api.get('/api/v1/me').set(auth(u)).expect(200);
  schemas.user.parse(profile.body);
  assert.equal(profile.body.password_hash, undefined);
  await api
    .post('/api/v1/auth/register')
    .send({ email: u.email.toUpperCase(), name: 'Duplicado', password })
    .expect(409);
  await api.post('/api/v1/auth/login').send({ email: u.email, password: 'errada' }).expect(401);
  await api.get('/api/v1/me').expect(401);
  const row = (await pool.query('SELECT password_hash FROM users WHERE id=$1', [u.id])).rows[0];
  assert.match(row.password_hash, /^\$2[aby]\$10\$/);
  await api
    .patch('/api/v1/me')
    .set(auth(u))
    .send({ email: 'Changed@Example.com', name: 'Novo nome' })
    .expect(200)
    .expect((r) => assert.equal(r.body.email, 'changed@example.com'));
});
test('rotação, reutilização revoga família e logout invalida JWT imediatamente', async () => {
  const u = await user();
  const rotated = await api
    .post('/api/v1/auth/refresh')
    .send({ refresh_token: u.refresh })
    .expect(200);
  assert.notEqual(rotated.body.refresh_token, u.refresh);
  await api.post('/api/v1/auth/refresh').send({ refresh_token: u.refresh }).expect(401);
  await api
    .post('/api/v1/auth/refresh')
    .send({ refresh_token: rotated.body.refresh_token })
    .expect(401);
  await api
    .get('/api/v1/me')
    .set('Authorization', `Bearer ${rotated.body.access_token}`)
    .expect(401);
  const v = await user();
  await api.post('/api/v1/auth/logout').set(auth(v)).expect(204);
  await api.get('/api/v1/me').set(auth(v)).expect(401);
  await api.post('/api/v1/auth/refresh').send({ refresh_token: v.refresh }).expect(401);
  const hashes = (await pool.query('SELECT token_hash FROM refresh_tokens')).rows;
  assert.ok(hashes.every((r) => /^[a-f0-9]{64}$/.test(r.token_hash)));
  assert.ok(hashes.every((r) => r.token_hash !== u.refresh));
});
test('rotação concorrente permite um vencedor e revoga a família ao detectar replay', async () => {
  const u = await user();
  const results = await Promise.all(
    [1, 2].map(() => api.post('/api/v1/auth/refresh').send({ refresh_token: u.refresh })),
  );
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 401]);
  await api
    .get('/api/v1/me')
    .set('Authorization', `Bearer ${results.find((r) => r.status === 200)!.body.access_token}`)
    .expect(401);
});
test('recuperação genérica, token de uso único e revogação de sessões', async () => {
  const u = await user();
  const known = await api.post('/api/v1/auth/forgot-password').send({ email: u.email }).expect(200);
  const unknown = await api
    .post('/api/v1/auth/forgot-password')
    .send({ email: 'unknown@example.com' })
    .expect(200);
  assert.deepEqual(known.body, unknown.body);
  const token = mails.findLast((m) => m.email === u.email)!.token;
  const stored = (
    await pool.query('SELECT token_hash FROM password_reset_tokens WHERE user_id=$1', [u.id])
  ).rows[0];
  assert.notEqual(stored.token_hash, token);
  await api
    .post('/api/v1/auth/reset-password')
    .send({ token, password: 'NovaSenha12345!' })
    .expect(204);
  await api
    .post('/api/v1/auth/reset-password')
    .send({ token, password: 'NovaSenha12345!' })
    .expect(400);
  await api.get('/api/v1/me').set(auth(u)).expect(401);
  await api
    .post('/api/v1/auth/login')
    .send({ email: u.email, password: 'NovaSenha12345!' })
    .expect(200);
});
test('recuperação concorrente e expiração de tokens', async () => {
  const u = await user();
  await api.post('/api/v1/auth/forgot-password').send({ email: u.email }).expect(200);
  const token = mails.findLast((m) => m.email === u.email)!.token;
  const results = await Promise.all(
    [1, 2].map(() =>
      api.post('/api/v1/auth/reset-password').send({ token, password: 'OutraSenha12345!' }),
    ),
  );
  assert.deepEqual(results.map((r) => r.status).sort(), [204, 400]);
  await api.post('/api/v1/auth/forgot-password').send({ email: u.email }).expect(200);
  const expired = mails.findLast((m) => m.email === u.email)!.token;
  await pool.query(
    "UPDATE password_reset_tokens SET expires_at=now()-interval '1 minute' WHERE user_id=$1",
    [u.id],
  );
  await api.post('/api/v1/auth/reset-password').send({ token: expired, password }).expect(400);
  const v = await user();
  await pool.query(
    "UPDATE refresh_tokens SET expires_at=now()-interval '1 minute' WHERE session_id IN (SELECT id FROM sessions WHERE user_id=$1)",
    [v.id],
  );
  await api.post('/api/v1/auth/refresh').send({ refresh_token: v.refresh }).expect(401);
});
test('falha SMTP retorna 503 e rollback impede token pendente', async () => {
  const u = await user();
  mailFailure = true;
  try {
    await api.post('/api/v1/auth/forgot-password').send({ email: u.email }).expect(503);
  } finally {
    mailFailure = false;
  }
  assert.equal(
    (await pool.query('SELECT count(*) FROM password_reset_tokens WHERE user_id=$1', [u.id]))
      .rows[0].count,
    '0',
  );
});
test('alteração de senha exige senha atual e revoga sessões; usuário inativo bloqueado', async () => {
  const u = await user();
  await api
    .post('/api/v1/me/password')
    .set(auth(u))
    .send({ current_password: 'errada', password: 'NovaSenha12345!' })
    .expect(400);
  await api
    .post('/api/v1/me/password')
    .set(auth(u))
    .send({ current_password: password, password: 'NovaSenha12345!' })
    .expect(204);
  await api.get('/api/v1/me').set(auth(u)).expect(401);
  const v = await user();
  await api.delete('/api/v1/me').set(auth(v)).expect(204);
  await api.get('/api/v1/me').set(auth(v)).expect(401);
  await api.post('/api/v1/auth/login').send({ email: v.email, password }).expect(401);
  await api.post('/api/v1/auth/refresh').send({ refresh_token: v.refresh }).expect(401);
});
test('proprietário DIRETOR protegido e reativação disponível somente ao proprietário', async () => {
  const f = await fixture();
  const orgPath = `/api/v1/organizations/${f.org.id}`;
  const members = await api.get(`${orgPath}/members`).set(auth(f.owner)).expect(200);
  assert.equal(members.body.data[0].role, 'DIRETOR');
  await api.delete(`${orgPath}/members/${f.owner.id}`).set(auth(f.owner)).expect(409);
  await api
    .patch(`${orgPath}/members/${f.owner.id}`)
    .set(auth(f.owner))
    .send({ role: 'PROFESSOR' })
    .expect(409);
  const director = await addMember(f, 'DIRETOR');
  await api.patch(orgPath).set(auth(f.owner)).send({ active: false }).expect(200);
  await api.get(`${f.base}/materials`).set(auth(f.owner)).expect(403);
  await api.patch(orgPath).set(auth(director)).send({ active: true }).expect(403);
  await api.patch(orgPath).set(auth(f.owner)).send({ name: 'Bloqueada' }).expect(400);
  await api.get(orgPath).set(auth(f.owner)).expect(200);
  await api.patch(orgPath).set(auth(f.owner)).send({ active: true }).expect(200);
  await api.get(`${f.base}/materials`).set(auth(f.owner)).expect(200);
});
test('permissões por papel e bloqueio de acesso cruzado e estoque incorreto', async () => {
  const f = await fixture();
  const other = await fixture();
  const professor = await addMember(f, 'PROFESSOR');
  const manager = await addMember(f, 'GERENCIADOR');
  const coordinator = await addMember(f, 'COORDENADOR');
  await api
    .post(`/api/v1/organizations/${f.org.id}/stocks`)
    .set(auth(manager))
    .send({ name: 'Não' })
    .expect(403);
  await api
    .post(`/api/v1/organizations/${f.org.id}/stocks`)
    .set(auth(coordinator))
    .send({ name: 'Sim' })
    .expect(201);
  await api.get(`/api/v1/organizations/${f.org.id}/members`).set(auth(coordinator)).expect(403);
  await api
    .post(`${f.base}/materials`)
    .set(auth(professor))
    .send({ name: 'Não', unit: 'UNIDADE' })
    .expect(403);
  await api
    .post(`${f.base}/entries`)
    .set(auth(professor))
    .send({ material_id: f.material.id, quantity: 1 })
    .expect(403);
  await api.get(`${f.base}/materials`).set(auth(professor)).expect(200);
  await api.get(`${f.base}/materials`).set(auth(other.owner)).expect(404);
  await api
    .post(`${f.base}/exits`)
    .set(auth(f.owner))
    .send({ material_id: other.material.id, quantity: 1 })
    .expect(404);
  await api
    .get(`/api/v1/organizations/${f.org.id}/stocks/${other.stock.id}/materials`)
    .set(auth(f.owner))
    .expect(404);
  const second = await api
    .post(`/api/v1/organizations/${f.org.id}/stocks`)
    .set(auth(f.owner))
    .send({ name: 'Segundo' })
    .expect(201);
  await api
    .post(`/api/v1/organizations/${f.org.id}/stocks/${second.body.id}/loans`)
    .set(auth(f.owner))
    .send({ material_id: f.material.id, quantity: 1, due_at: future() })
    .expect(404);
  await api
    .post(`${f.base}/materials`)
    .set(auth(manager))
    .send({ name: 'Sim', unit: 'UNIDADE' })
    .expect(201);
});
test('entradas, saídas, status automático, estoque mínimo e saldo insuficiente', async () => {
  const f = await fixture(0);
  assert.equal(f.material.stock_status, 'ESGOTADO');
  await api
    .post(`${f.base}/entries`)
    .set(auth(f.owner))
    .send({ material_id: f.material.id, quantity: 5 })
    .expect(201);
  await api
    .get(`${f.base}/materials/${f.material.id}`)
    .set(auth(f.owner))
    .expect(200)
    .expect((r) => assert.equal(r.body.stock_status, 'DISPONIVEL'));
  await api
    .post(`${f.base}/exits`)
    .set(auth(f.owner))
    .send({ material_id: f.material.id, quantity: 2 })
    .expect(201);
  await api
    .get(`${f.base}/materials/${f.material.id}`)
    .set(auth(f.owner))
    .expect(200)
    .expect((r) => assert.equal(r.body.stock_status, 'CRITICO'));
  await api
    .patch(`${f.base}/materials/${f.material.id}`)
    .set(auth(f.owner))
    .send({ minimum_stock: 1 })
    .expect(200)
    .expect((r) => assert.equal(r.body.stock_status, 'DISPONIVEL'));
  await api
    .post(`${f.base}/exits`)
    .set(auth(f.owner))
    .send({ material_id: f.material.id, quantity: 4 })
    .expect(409);
  await api
    .patch(`${f.base}/materials/${f.material.id}`)
    .set(auth(f.owner))
    .send({ quantity: 100 })
    .expect(400);
  await api
    .post(`${f.base}/exits`)
    .set(auth(f.owner))
    .send({ material_id: f.material.id, quantity: 3 })
    .expect(201);
  await api
    .get(`${f.base}/materials/${f.material.id}`)
    .set(auth(f.owner))
    .expect(200)
    .expect((r) => assert.equal(r.body.stock_status, 'ESGOTADO'));
});
test('empréstimo e devolução integral de material: parcial, duplicada, item/responsável forjados rejeitados', async () => {
  const f = await fixture();
  const l = await loan(f);
  assert.equal(l.status, 'PENDENTE');
  await api
    .get(`${f.base}/materials/${f.material.id}`)
    .set(auth(f.owner))
    .expect(200)
    .expect((r) => assert.equal(r.body.quantity, 6));
  const path = `${f.base}/loans/${l.id}/return`;
  await api.post(path).set(auth(f.owner)).send({ quantity: 2 }).expect(400);
  const returned = await api.post(path).set(auth(f.owner)).send({}).expect(201);
  assert.equal(returned.body.quantity, 4);
  assert.equal(returned.body.loan_id, l.id);
  assert.ok(returned.body.returned_at);
  await api.post(path).set(auth(f.owner)).send({}).expect(409);
  await api
    .get(`${f.base}/movements/${l.id}`)
    .set(auth(f.owner))
    .expect(200)
    .expect((r) => {
      assert.equal(r.body.status, 'CONCLUIDO');
      assert.ok(r.body.returned_at);
    });
  await api
    .get(`${f.base}/materials/${f.material.id}`)
    .set(auth(f.owner))
    .expect(200)
    .expect((r) => assert.equal(r.body.quantity, 10));
  await api
    .post(`${f.base}/loans`)
    .set(auth(f.owner))
    .send({
      material_id: f.material.id,
      quantity: 1,
      due_at: future(),
      responsible_user_id: runtime.id(),
    })
    .expect(400);
  await api
    .post(`${f.base}/loans`)
    .set(auth(f.owner))
    .send({ material_id: f.material.id, asset_id: runtime.id(), quantity: 1, due_at: future() })
    .expect(400);
  await api
    .post(`${f.base}/loans`)
    .set(auth(f.owner))
    .send({ material_id: f.material.id, quantity: 1, due_at: '2000-01-01T00:00:00Z' })
    .expect(400);
  await api
    .post(`${f.base}/loans/${returned.body.id}/return`)
    .set(auth(f.owner))
    .send({})
    .expect(409);
});
test('professor vê/devolve apenas os próprios empréstimos; gestor registra devolução de terceiro', async () => {
  const f = await fixture();
  const professor = await addMember(f, 'PROFESSOR');
  const other = await addMember(f, 'PROFESSOR');
  const l = await loan(f, professor);
  await api.post(`${f.base}/loans/${l.id}/return`).set(auth(other)).send({}).expect(403);
  const listing = await api.get(`${f.base}/movements`).set(auth(professor)).expect(200);
  assert.equal(listing.body.total, 1);
  await api
    .get(`${f.base}/movements?responsible_user_id=${other.id}`)
    .set(auth(professor))
    .expect(403);
  await api.get(`${f.base}/movements/${l.id}`).set(auth(other)).expect(403);
  const returned = await api
    .post(`${f.base}/loans/${l.id}/return`)
    .set(auth(f.owner))
    .send({})
    .expect(201);
  assert.equal(returned.body.responsible_user_id, f.owner.id);
  const l2 = await loan(f, professor);
  await api.post(`${f.base}/loans/${l2.id}/return`).set(auth(professor)).send({}).expect(201);
});
test('patrimônio: incorporação única, empréstimo, devolução, EM_USO, manutenção e baixa', async () => {
  const f = await fixture();
  const created = await api
    .post(`${f.base}/assets`)
    .set(auth(f.owner))
    .send({ name: 'Projetor', asset_tag: `TAG-${++counter}`, condition: 'BOM' })
    .expect(201);
  const a = created.body;
  await api
    .post(`${f.base}/entries`)
    .set(auth(f.owner))
    .send({ asset_id: a.id, quantity: 1 })
    .expect(409);
  await api
    .post(`${f.base}/loans`)
    .set(auth(f.owner))
    .send({ asset_id: a.id, quantity: 2, due_at: future() })
    .expect(400);
  const l = await api
    .post(`${f.base}/loans`)
    .set(auth(f.owner))
    .send({ asset_id: a.id, quantity: 1, due_at: future() })
    .expect(201);
  await api
    .post(`${f.base}/loans`)
    .set(auth(f.owner))
    .send({ asset_id: a.id, quantity: 1, due_at: future() })
    .expect(409);
  await api
    .patch(`${f.base}/assets/${a.id}`)
    .set(auth(f.owner))
    .send({ status: 'DISPONIVEL' })
    .expect(409);
  await api
    .patch(`${f.base}/assets/${a.id}`)
    .set(auth(f.owner))
    .send({ condition: 'MANUTENCAO' })
    .expect(409);
  await api
    .post(`${f.base}/exits`)
    .set(auth(f.owner))
    .send({ asset_id: a.id, quantity: 1 })
    .expect(409);
  await api.post(`${f.base}/loans/${l.body.id}/return`).set(auth(f.owner)).send({}).expect(201);
  await api
    .patch(`${f.base}/assets/${a.id}`)
    .set(auth(f.owner))
    .send({ status: 'EM_USO' })
    .expect(200);
  await api
    .post(`${f.base}/loans`)
    .set(auth(f.owner))
    .send({ asset_id: a.id, quantity: 1, due_at: future() })
    .expect(409);
  await api
    .patch(`${f.base}/assets/${a.id}`)
    .set(auth(f.owner))
    .send({ status: 'DISPONIVEL', condition: 'MANUTENCAO' })
    .expect(200);
  await api
    .post(`${f.base}/loans`)
    .set(auth(f.owner))
    .send({ asset_id: a.id, quantity: 1, due_at: future() })
    .expect(409);
  await api
    .post(`${f.base}/exits`)
    .set(auth(f.owner))
    .send({ asset_id: a.id, quantity: 1 })
    .expect(201);
  await api
    .patch(`${f.base}/assets/${a.id}`)
    .set(auth(f.owner))
    .send({ status: 'DISPONIVEL' })
    .expect(409);
  await api
    .get(`${f.base}/assets/${a.id}`)
    .set(auth(f.owner))
    .expect(200)
    .expect((r) => assert.equal(r.body.status, 'BAIXADO'));
});
test('empréstimos atrasados usam os mesmos critérios em filtros, totais e detalhe', async () => {
  const f = await fixture();
  const l = await loan(f);
  await pool.query(
    "UPDATE movements SET occurred_at=now()-interval '2 days',due_at=now()-interval '1 day' WHERE id=$1",
    [l.id],
  );
  await api
    .get(`${f.base}/movements/${l.id}`)
    .set(auth(f.owner))
    .expect(200)
    .expect((r) => assert.equal(r.body.status, 'ATRASADO'));
  await api
    .get(`${f.base}/movements?type=EMPRESTIMO&status=ATRASADO&limit=1`)
    .set(auth(f.owner))
    .expect(200)
    .expect((r) => {
      assert.equal(r.body.total, 1);
      assert.equal(r.body.data[0].status, 'ATRASADO');
    });
  await api
    .get(`${f.base}/movements?status=PENDENTE`)
    .set(auth(f.owner))
    .expect(200)
    .expect((r) => assert.equal(r.body.total, 0));
  await api.post(`${f.base}/loans/${l.id}/return`).set(auth(f.owner)).send({}).expect(201);
});
test('concorrência entre usuários: empréstimos e saídas nunca deixam saldo negativo', async () => {
  for (const endpoint of ['loans', 'exits']) {
    const f = await fixture(5);
    const manager = await addMember(f, 'GERENCIADOR');
    const results = await Promise.all(
      [f.owner, manager].map((u) =>
        api
          .post(`${f.base}/${endpoint}`)
          .set(auth(u))
          .send({
            material_id: f.material.id,
            quantity: 4,
            ...(endpoint === 'loans' ? { due_at: future() } : {}),
          }),
      ),
    );
    assert.deepEqual(results.map((r) => r.status).sort(), [201, 409]);
    await api
      .get(`${f.base}/materials/${f.material.id}`)
      .set(auth(f.owner))
      .expect(200)
      .expect((r) => assert.equal(r.body.quantity, 1));
  }
});
test('concorrência: duas devoluções ou empréstimos do mesmo patrimônio têm um único vencedor', async () => {
  const f = await fixture();
  const manager = await addMember(f, 'GERENCIADOR');
  const l = await loan(f);
  const returned = await Promise.all(
    [f.owner, manager].map((u) => api.post(`${f.base}/loans/${l.id}/return`).set(auth(u)).send({})),
  );
  assert.deepEqual(returned.map((r) => r.status).sort(), [201, 409]);
  await api
    .get(`${f.base}/materials/${f.material.id}`)
    .set(auth(f.owner))
    .expect(200)
    .expect((r) => assert.equal(r.body.quantity, 10));
  const asset = (
    await api
      .post(`${f.base}/assets`)
      .set(auth(f.owner))
      .send({ name: 'Notebook', asset_tag: `CONC-${++counter}`, condition: 'NOVO' })
      .expect(201)
  ).body;
  const results = await Promise.all(
    [f.owner, manager].map((u) =>
      api
        .post(`${f.base}/loans`)
        .set(auth(u))
        .send({ asset_id: asset.id, quantity: 1, due_at: future() }),
    ),
  );
  assert.deepEqual(results.map((r) => r.status).sort(), [201, 409]);
});
test('rollback de saldo, status e conclusão quando falha o histórico; organização/vínculo atômicos', async () => {
  const f = await fixture();
  const actor: Actor = await services.auth.authenticate(f.owner.access);
  const scope = { organizationId: f.org.id as string, stockId: f.stock.id as string };
  const pgUow = new PgUnitOfWork(pool);
  const broken: UnitOfWork = {
    run: (work) =>
      pgUow.run((r) =>
        work({
          ...r,
          movements: new Proxy(r.movements, {
            get(target, key) {
              if (key === 'create')
                return async () => {
                  throw new Error('Injected history failure');
                };
              const value = Reflect.get(target, key);
              return typeof value === 'function' ? value.bind(target) : value;
            },
          }),
        }),
      ),
  };
  const cases = new MovementUseCases(broken, runtime);
  await assert.rejects(
    () => cases.record(actor, scope, 'SAIDA', { material_id: f.material.id, quantity: 2 }),
    /Injected/,
  );
  await api
    .get(`${f.base}/materials/${f.material.id}`)
    .set(auth(f.owner))
    .expect(200)
    .expect((r) => assert.equal(r.body.quantity, 10));
  const l = await loan(f);
  await assert.rejects(() => cases.returnLoan(actor, scope, l.id), /Injected/);
  await api
    .get(`${f.base}/materials/${f.material.id}`)
    .set(auth(f.owner))
    .expect(200)
    .expect((r) => assert.equal(r.body.quantity, 6));
  await api
    .get(`${f.base}/movements/${l.id}`)
    .set(auth(f.owner))
    .expect(200)
    .expect((r) => assert.equal(r.body.status, 'PENDENTE'));
  const brokenOrg: UnitOfWork = {
    run: (work) =>
      pgUow.run((r) =>
        work({
          ...r,
          organizations: new Proxy(r.organizations, {
            get(target, key) {
              if (key === 'addMember')
                return async () => {
                  throw new Error('Injected membership failure');
                };
              const value = Reflect.get(target, key);
              return typeof value === 'function' ? value.bind(target) : value;
            },
          }),
        }),
      ),
  };
  await assert.rejects(
    () => new OrganizationUseCases(brokenOrg, runtime).create(actor, 'Rollback-org'),
    /Injected/,
  );
  assert.equal(
    (await pool.query("SELECT count(*) FROM organizations WHERE name='Rollback-org'")).rows[0]
      .count,
    '0',
  );
});
test('histórico preservado, paginação limitada, consultas parametrizadas e Swagger válido', async () => {
  const f = await fixture();
  await api.delete(`${f.base}/materials/${f.material.id}`).set(auth(f.owner)).expect(409);
  await api.delete(f.base).set(auth(f.owner)).expect(409);
  await api.get(`${f.base}/materials?limit=101`).set(auth(f.owner)).expect(400);
  await api
    .get(`${f.base}/materials`)
    .query({ name: "' OR 1=1; --" })
    .set(auth(f.owner))
    .expect(200)
    .expect((r) => assert.equal(r.body.total, 0));
  await api
    .get(`${f.base}/materials?stock_status=DISPONIVEL&limit=1`)
    .set(auth(f.owner))
    .expect(200)
    .expect((r) => schemas.page(schemas.material).parse(r.body));
  await api.get('/api/v1/health').expect(200);
  await api.get('/docs/').expect(200);
  await api.get('/openapi.json').expect(200);
  await SwaggerParser.validate(JSON.parse(JSON.stringify(openapi)));
});
test('limitação de requisições sensíveis e JSON inválido têm erros consistentes', async () => {
  const limited = request(createApp(services, { ...config, AUTH_RATE_LIMIT: 1 }).app);
  await limited
    .post('/api/v1/auth/login')
    .send({ email: 'a@example.com', password: 'errada' })
    .expect(401);
  await limited
    .post('/api/v1/auth/login')
    .send({ email: 'a@example.com', password: 'errada' })
    .expect(429)
    .expect((r) => assert.equal(r.body.error.code, 'RATE_LIMITED'));
  await api
    .post('/api/v1/auth/login')
    .set('Content-Type', 'application/json')
    .send('{')
    .expect(400)
    .expect((r) => assert.equal(r.body.error.code, 'INVALID_JSON'));
});
