import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  materialStatus,
  loanStatus,
  positiveQuantity,
  canLendAsset,
} from '../../src/domain/rules.js';
import { loadConfig } from '../../src/infrastructure/config.js';
import { JwtTokens, runtime } from '../../src/infrastructure/services/security.js';
import jwt from 'jsonwebtoken';
import { password } from '../../src/presentation/schemas.js';
test('calcula todos os limites de status de material', () => {
  assert.equal(materialStatus(0, 0), 'ESGOTADO');
  assert.equal(materialStatus(0, 5), 'ESGOTADO');
  assert.equal(materialStatus(1, 5), 'CRITICO');
  assert.equal(materialStatus(5, 5), 'CRITICO');
  assert.equal(materialStatus(6, 5), 'DISPONIVEL');
  assert.equal(materialStatus(1, 0), 'DISPONIVEL');
  assert.throws(() => materialStatus(-1, 0));
  assert.throws(() => materialStatus(1.5, 0));
});
test('quantidades positivas inteiras e limite PostgreSQL', () => {
  for (const q of [0, -1, 1.5, NaN, Infinity, 2147483648]) assert.throws(() => positiveQuantity(q));
  positiveQuantity(1);
  positiveQuantity(2147483647);
});
test('atraso é derivado apenas de empréstimo aberto', () => {
  const due_at = new Date('2026-01-01T00:00:00Z');
  const now = new Date('2026-02-01T00:00:00Z');
  assert.equal(loanStatus({ type: 'EMPRESTIMO', status: 'PENDENTE', due_at }, now), 'ATRASADO');
  assert.equal(loanStatus({ type: 'EMPRESTIMO', status: 'CONCLUIDO', due_at }, now), 'CONCLUIDO');
  assert.equal(
    loanStatus({ type: 'EMPRESTIMO', status: 'PENDENTE', due_at: now }, now),
    'PENDENTE',
  );
});
test('patrimônio só pode ser emprestado disponível e fora de manutenção', () => {
  const base = {
    id: 'a',
    stock_id: 's',
    name: 'A',
    asset_tag: 't',
    condition: 'BOM' as const,
    status: 'DISPONIVEL' as const,
  };
  canLendAsset(base);
  for (const status of ['EMPRESTADO', 'EM_USO', 'BAIXADO'] as const)
    assert.throws(() => canLendAsset({ ...base, status }));
  assert.throws(() => canLendAsset({ ...base, condition: 'MANUTENCAO' }));
});
test('UUIDs gerados são v7 e JWT rejeita assinatura, algoritmo, expiração e ausência de exp', () => {
  const id = runtime.id();
  assert.match(id, /^[\da-f-]{14}7/);
  const secret = 'a'.repeat(64);
  const tokens = new JwtTokens(secret, 900, 'issuer', 'audience');
  const actor = { userId: id, sessionId: runtime.id() };
  assert.deepEqual(tokens.verify(tokens.access(actor)), actor);
  const options = { subject: id, issuer: 'issuer', audience: 'audience' };
  for (const token of [
    jwt.sign({ sid: actor.sessionId }, 'b'.repeat(64), { ...options, expiresIn: 900 }),
    jwt.sign({ sid: actor.sessionId }, secret, { ...options, algorithm: 'HS384', expiresIn: 900 }),
    jwt.sign({ sid: actor.sessionId }, secret, { ...options, expiresIn: -1 }),
    jwt.sign({ sid: actor.sessionId }, secret, options),
  ])
    assert.throws(() => tokens.verify(token));
  assert.notEqual(tokens.digest('a'), tokens.digest('b'));
  assert.equal(tokens.random().length, 64);
});
test('bcrypt não trunca silenciosamente senhas UTF-8 maiores que 72 bytes', () => {
  assert.equal(password.safeParse('á'.repeat(37)).success, false);
  assert.equal(password.safeParse('á'.repeat(36)).success, true);
});
test('configuração rejeita segredo curto e modo de e-mail dev em produção', () => {
  const env = {
    DATABASE_URL: 'postgresql://localhost/db',
    JWT_SECRET: 'x'.repeat(64),
    SMTP_HOST: 'localhost',
    MAIL_FROM: 'test@example.com',
    RESET_PASSWORD_URL: 'https://example.com/reset',
  };
  assert.equal(loadConfig(env).DB_POOL_MAX, 10);
  assert.throws(() => loadConfig({ ...env, JWT_SECRET: 'short' }));
  assert.throws(() => loadConfig({ ...env, NODE_ENV: 'production', MAIL_MODE: 'development' }));
  assert.throws(() => loadConfig({ ...env, CORS_ORIGINS: '*' }));
});
