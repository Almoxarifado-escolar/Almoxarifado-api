import { randomUUID } from 'node:crypto';
import express, { type ErrorRequestHandler, type RequestHandler } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';
import swaggerUi from 'swagger-ui-express';
import { z, ZodError } from 'zod';
import type { Actor, Scope } from '../domain/models.js';
import { roles } from '../domain/models.js';
import { AppError, unauthorized } from '../domain/errors.js';
import type { Config } from '../infrastructure/config.js';
import type { Services } from '../composition.js';
import * as s from './schemas.js';
interface Context<B, Q> {
  actor: Actor;
  body: B;
  query: Q;
  params: Record<string, string>;
  scope: Scope;
}
interface Endpoint<B extends z.ZodType, Q extends z.ZodType> {
  method: 'get' | 'post' | 'patch' | 'delete';
  path: string;
  summary: string;
  description: string;
  tag: string;
  body?: B;
  query?: Q;
  response?: z.ZodType;
  status?: number;
  public?: boolean;
  sensitive?: boolean;
  handler(ctx: Context<z.output<B>, z.output<Q>>): Promise<unknown>;
}
function jsonSchema(schema: z.ZodType) {
  const { $schema: _, ...json } = z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' });
  return json;
}
export function createApp(services: Services, config: Config) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', config.TRUST_PROXY_HOPS);
  app.use(helmet());
  app.use(
    cors({
      origin: config.CORS_ORIGINS.split(',')
        .map((v) => v.trim())
        .filter(Boolean),
      credentials: false,
    }),
  );
  app.use((req, res, next) => {
    res.locals.requestId = randomUUID();
    res.setHeader('X-Request-Id', res.locals.requestId as string);
    const start = Date.now();
    res.on('finish', () => {
      if (config.NODE_ENV !== 'test')
        console.info(
          JSON.stringify({
            event: 'http',
            request_id: res.locals.requestId,
            method: req.method,
            route: req.route?.path ?? 'unmatched',
            status: res.statusCode,
            duration_ms: Date.now() - start,
          }),
        );
    });
    next();
  });
  app.use(express.json({ limit: '32kb', strict: true }));
  const sensitive = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: config.AUTH_RATE_LIMIT,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    handler: (_req, res) =>
      res.status(429).json({
        error: {
          code: 'RATE_LIMITED',
          message: 'Muitas tentativas. Tente novamente mais tarde.',
        },
      }),
  });
  const authenticated: RequestHandler = async (req, res, next) => {
    const match = /^Bearer ([^\s]+)$/.exec(req.headers.authorization ?? '');
    if (!match?.[1]) throw unauthorized();
    res.locals.actor = await services.auth.authenticate(match[1]);
    next();
  };
  const paths: Record<string, Record<string, unknown>> = {};
  const openapi = {
    openapi: '3.1.0',
    info: {
      title: 'Almoxarifado API',
      version: '1.0.0',
      description:
        'Gestão de materiais e patrimônios escolares. IDs UUID v7. Empréstimos exigem prazo futuro; devoluções são integrais, sem quantidade no corpo. Atrasos são derivados em tempo de consulta. Cadastros de patrimônio registram sua entrada automaticamente.',
    },
    servers: [{ url: '/api/v1' }],
    paths,
    components: {
      securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } },
      schemas: {
        Error: jsonSchema(s.error),
        User: jsonSchema(s.user),
        Organization: jsonSchema(s.org),
        Member: jsonSchema(s.member),
        Stock: jsonSchema(s.stock),
        Material: jsonSchema(s.material),
        Asset: jsonSchema(s.asset),
        Movement: jsonSchema(s.movement),
      },
    },
  };
  function route<B extends z.ZodType = typeof s.empty, Q extends z.ZodType = typeof s.empty>(
    e: Endpoint<B, Q>,
  ) {
    const status = e.status ?? 200;
    const pathNames = [...e.path.matchAll(/:([A-Za-z]+)/g)].map((m) => m[1]!);
    const parameters: unknown[] = pathNames.map((name) => ({
      in: 'path',
      name,
      required: true,
      schema: jsonSchema(s.id),
    }));
    if (e.query) {
      const schema = jsonSchema(e.query);
      for (const [name, value] of Object.entries(schema.properties ?? {}))
        parameters.push({ in: 'query', name, required: false, schema: value });
    }
    const errorResponse = {
      description: 'Erro de validação, autenticação, autorização ou conflito.',
      content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
    };
    const responses: Record<string, unknown> = {};
    for (const code of [400, 401, 403, 404, 409, 413, 429, 500, 503])
      responses[code] = errorResponse;
    responses[status] = e.response
      ? {
          description: 'Sucesso',
          content: { 'application/json': { schema: jsonSchema(e.response) } },
        }
      : { description: 'Operação concluída, sem corpo.' };
    const path = e.path.replace(/:([A-Za-z]+)/g, '{$1}');
    paths[path] ??= {};
    paths[path][e.method] = {
      summary: e.summary,
      description: e.description,
      tags: [e.tag],
      operationId: `${e.method}_${path.replace(/[^a-zA-Z]/g, '_')}`,
      security: e.public ? [] : [{ bearerAuth: [] }],
      parameters,
      responses,
      ...(e.body
        ? {
            requestBody: {
              required: true,
              content: { 'application/json': { schema: jsonSchema(e.body) } },
            },
          }
        : {}),
    };
    const handlers: RequestHandler[] = [];
    if (e.sensitive) handlers.push(sensitive);
    if (!e.public) handlers.push(authenticated);
    handlers.push(async (req, res) => {
      const params: Record<string, string> = {};
      for (const key of pathNames) params[key] = s.id.parse(req.params[key]);
      const body = (e.body ?? s.empty).parse(req.body ?? {}) as z.output<B>;
      const query = (e.query ?? s.empty).parse(req.query) as z.output<Q>;
      const result = await e.handler({
        actor: res.locals.actor as Actor,
        body,
        query,
        params,
        scope: { organizationId: params.orgId!, stockId: params.stockId! },
      });
      res.setHeader('Cache-Control', 'no-store');
      if (status === 204) res.status(status).end();
      else res.status(status).json(result);
    });
    app[e.method](`/api/v1${e.path}`, ...handlers);
  }
  const publicDescription = 'Público. Limitação por IP: janela de 15 minutos.';
  route({
    method: 'post',
    path: '/auth/register',
    summary: 'Cadastrar usuário',
    description: publicDescription,
    tag: 'Autenticação',
    public: true,
    sensitive: true,
    status: 201,
    body: z.strictObject({ name: s.name, email: s.email, password: s.password }),
    response: s.user,
    handler: ({ body }) => services.auth.register(body),
  });
  route({
    method: 'post',
    path: '/auth/login',
    summary: 'Autenticar',
    description: publicDescription,
    tag: 'Autenticação',
    public: true,
    sensitive: true,
    body: z.strictObject({ email: s.email, password: s.existingPassword }),
    response: s.tokens,
    handler: ({ body }) => services.auth.login(body.email, body.password),
  });
  route({
    method: 'post',
    path: '/auth/refresh',
    summary: 'Rotacionar refresh token',
    description: `${publicDescription} Reutilização revoga toda a sessão, inclusive o token recém-emitido. Não repita requisições automaticamente.`,
    tag: 'Autenticação',
    public: true,
    sensitive: true,
    body: z.strictObject({ refresh_token: z.string().min(32).max(256) }),
    response: s.tokens,
    handler: ({ body }) => services.auth.refresh(body.refresh_token),
  });
  route({
    method: 'post',
    path: '/auth/logout',
    summary: 'Revogar sessão atual',
    description: 'Autenticado. Revoga também o acesso com JWT desta sessão.',
    tag: 'Autenticação',
    status: 204,
    handler: ({ actor }) => services.auth.logout(actor),
  });
  route({
    method: 'post',
    path: '/auth/forgot-password',
    summary: 'Solicitar recuperação',
    description: `${publicDescription} Resposta genérica para e-mails cadastrados ou desconhecidos. Falha de entrega retorna 503.`,
    tag: 'Autenticação',
    public: true,
    sensitive: true,
    body: z.strictObject({ email: s.email }),
    response: s.message,
    handler: async ({ body }) => {
      await services.auth.forgotPassword(body.email);
      return { message: 'Se o e-mail estiver cadastrado e ativo, enviaremos as instruções.' };
    },
  });
  route({
    method: 'post',
    path: '/auth/reset-password',
    summary: 'Redefinir senha',
    description: `${publicDescription} Token temporário de uso único; revoga todas as sessões.`,
    tag: 'Autenticação',
    public: true,
    sensitive: true,
    status: 204,
    body: z.strictObject({ token: z.string().min(32).max(256), password: s.password }),
    handler: ({ body }) => services.auth.resetPassword(body.token, body.password),
  });
  route({
    method: 'get',
    path: '/me',
    summary: 'Consultar perfil',
    description: 'Autenticado e ativo.',
    tag: 'Perfil',
    response: s.user,
    handler: ({ actor }) => services.auth.profile(actor),
  });
  route({
    method: 'patch',
    path: '/me',
    summary: 'Editar perfil',
    description: 'Autenticado. E-mail normalizado e único sem distinção de caixa.',
    tag: 'Perfil',
    body: z
      .strictObject({ name: s.name.optional(), email: s.email.optional() })
      .refine((v) => Object.keys(v).length > 0, 'Informe ao menos um campo.'),
    response: s.user,
    handler: ({ actor, body }) => services.auth.updateProfile(actor, body),
  });
  route({
    method: 'post',
    path: '/me/password',
    summary: 'Alterar senha',
    description: 'Autenticado. Exige senha atual e revoga todas as sessões, inclusive a atual.',
    tag: 'Perfil',
    sensitive: true,
    status: 204,
    body: z.strictObject({ current_password: s.existingPassword, password: s.password }),
    handler: ({ actor, body }) =>
      services.auth.changePassword(actor, body.current_password, body.password),
  });
  route({
    method: 'delete',
    path: '/me',
    summary: 'Desativar usuário',
    description:
      'Autenticado. Desativa o usuário sem apagar seus vínculos ou histórico; revoga sessões. Reativação de usuário é administrativa, fora da API inicial.',
    tag: 'Perfil',
    status: 204,
    handler: ({ actor }) => services.auth.deactivate(actor),
  });
  route({
    method: 'post',
    path: '/organizations',
    summary: 'Criar organização',
    description:
      'Autenticado. Cria organização e vínculo do proprietário DIRETOR na mesma transação.',
    tag: 'Organizações',
    status: 201,
    body: z.strictObject({ name: s.name }),
    response: s.org,
    handler: ({ actor, body }) => services.organizations.create(actor, body.name),
  });
  route({
    method: 'get',
    path: '/organizations',
    summary: 'Listar minhas organizações',
    description: 'Autenticado. Inclui organizações inativas para permitir localizar e reativar.',
    tag: 'Organizações',
    query: s.pageQuery,
    response: s.page(s.org.extend({ role: z.enum(roles) })),
    handler: ({ actor, query }) => services.organizations.list(actor, query),
  });
  const orgPath = '/organizations/:orgId';
  const stockPath = `${orgPath}/stocks/:stockId`;
  route({
    method: 'get',
    path: orgPath,
    summary: 'Consultar organização',
    description: 'Todos os membros ativos. Em organização inativa, somente o proprietário.',
    tag: 'Organizações',
    response: s.org,
    handler: ({ actor, params }) => services.organizations.get(actor, params.orgId!),
  });
  route({
    method: 'patch',
    path: orgPath,
    summary: 'Editar ou desativar organização',
    description:
      'DIRETOR. Organização inativa: somente o proprietário, enviando apenas active=true, pode reativar.',
    tag: 'Organizações',
    body: z
      .strictObject({ name: s.name.optional(), active: z.boolean().optional() })
      .refine((v) => Object.keys(v).length > 0, 'Informe ao menos um campo.'),
    response: s.org,
    handler: ({ actor, params, body }) => services.organizations.update(actor, params.orgId!, body),
  });
  route({
    method: 'get',
    path: `${orgPath}/members`,
    summary: 'Listar membros',
    description: 'DIRETOR.',
    tag: 'Membros',
    query: s.pageQuery,
    response: s.page(s.member),
    handler: ({ actor, params, query }) =>
      services.organizations.members(actor, params.orgId!, query),
  });
  route({
    method: 'post',
    path: `${orgPath}/members`,
    summary: 'Adicionar membro cadastrado',
    description: 'DIRETOR. Usuário deve estar cadastrado e ativo.',
    tag: 'Membros',
    status: 201,
    body: z.strictObject({ email: s.email, role: z.enum(roles) }),
    response: s.member,
    handler: ({ actor, params, body }) =>
      services.organizations.addMember(actor, params.orgId!, body.email, body.role),
  });
  route({
    method: 'patch',
    path: `${orgPath}/members/:userId`,
    summary: 'Alterar papel',
    description: 'DIRETOR. Proprietário deve permanecer DIRETOR.',
    tag: 'Membros',
    body: z.strictObject({ role: z.enum(roles) }),
    response: s.member,
    handler: ({ actor, params, body }) =>
      services.organizations.changeMember(actor, params.orgId!, params.userId!, body.role),
  });
  route({
    method: 'delete',
    path: `${orgPath}/members/:userId`,
    summary: 'Remover membro',
    description: 'DIRETOR. Não remove proprietário; preserva movimentações do usuário removido.',
    tag: 'Membros',
    status: 204,
    handler: ({ actor, params }) =>
      services.organizations.changeMember(actor, params.orgId!, params.userId!),
  });
  route({
    method: 'get',
    path: `${orgPath}/stocks`,
    summary: 'Listar estoques',
    description: 'Todos os papéis da organização ativa.',
    tag: 'Estoques',
    query: s.pageQuery,
    response: s.page(s.stock),
    handler: ({ actor, params, query }) => services.inventory.stocks(actor, params.orgId!, query),
  });
  route({
    method: 'post',
    path: `${orgPath}/stocks`,
    summary: 'Criar estoque',
    description: 'DIRETOR ou COORDENADOR.',
    tag: 'Estoques',
    status: 201,
    body: z.strictObject({ name: s.name }),
    response: s.stock,
    handler: ({ actor, params, body }) =>
      services.inventory.createStock(actor, params.orgId!, body.name),
  });
  route({
    method: 'get',
    path: stockPath,
    summary: 'Consultar estoque',
    description: 'Todos os papéis.',
    tag: 'Estoques',
    response: s.stock,
    handler: ({ actor, scope }) => services.inventory.stock(actor, scope),
  });
  route({
    method: 'patch',
    path: stockPath,
    summary: 'Renomear estoque',
    description: 'DIRETOR ou COORDENADOR.',
    tag: 'Estoques',
    body: z.strictObject({ name: s.name }),
    response: s.stock,
    handler: ({ actor, scope, body }) => services.inventory.updateStock(actor, scope, body.name),
  });
  route({
    method: 'delete',
    path: stockPath,
    summary: 'Excluir estoque vazio',
    description: 'DIRETOR ou COORDENADOR. Bloqueado se possuir itens ou histórico.',
    tag: 'Estoques',
    status: 204,
    handler: ({ actor, scope }) => services.inventory.deleteStock(actor, scope),
  });
  route({
    method: 'get',
    path: `${stockPath}/materials`,
    summary: 'Listar materiais',
    description: 'Todos os papéis. Ordenação por UUID crescente.',
    tag: 'Materiais',
    query: s.materialQuery,
    response: s.page(s.material),
    handler: ({ actor, scope, query }) => services.inventory.materials(actor, scope, query),
  });
  route({
    method: 'get',
    path: `${stockPath}/materials/:itemId`,
    summary: 'Consultar material',
    description: 'Todos os papéis.',
    tag: 'Materiais',
    response: s.material,
    handler: ({ actor, scope, params }) =>
      services.inventory.getMaterial(actor, scope, params.itemId!),
  });
  route({
    method: 'post',
    path: `${stockPath}/materials`,
    summary: 'Cadastrar material',
    description:
      'DIRETOR, COORDENADOR ou GERENCIADOR. Saldo inicial positivo gera ENTRADA atômica.',
    tag: 'Materiais',
    status: 201,
    body: s.createMaterial,
    response: s.material,
    handler: ({ actor, scope, body }) => services.inventory.createMaterial(actor, scope, body),
  });
  route({
    method: 'patch',
    path: `${stockPath}/materials/:itemId`,
    summary: 'Atualizar material',
    description:
      'DIRETOR, COORDENADOR ou GERENCIADOR. Não aceita quantidade/status. Estoque mínimo recalcula status.',
    tag: 'Materiais',
    body: s.patchMaterial,
    response: s.material,
    handler: ({ actor, scope, params, body }) =>
      services.inventory.updateMaterial(actor, scope, params.itemId!, body),
  });
  route({
    method: 'delete',
    path: `${stockPath}/materials/:itemId`,
    summary: 'Excluir material sem histórico',
    description: 'DIRETOR ou COORDENADOR. Histórico bloqueia exclusão.',
    tag: 'Materiais',
    status: 204,
    handler: ({ actor, scope, params }) =>
      services.inventory.deleteItem(actor, scope, params.itemId!, 'material'),
  });
  route({
    method: 'get',
    path: `${stockPath}/assets`,
    summary: 'Listar patrimônios',
    description: 'Todos os papéis. Tombamento exato; nome por trecho; UUID crescente.',
    tag: 'Patrimônios',
    query: s.assetQuery,
    response: s.page(s.asset),
    handler: ({ actor, scope, query }) => services.inventory.assets(actor, scope, query),
  });
  route({
    method: 'get',
    path: `${stockPath}/assets/:itemId`,
    summary: 'Consultar patrimônio',
    description: 'Todos os papéis.',
    tag: 'Patrimônios',
    response: s.asset,
    handler: ({ actor, scope, params }) =>
      services.inventory.getAsset(actor, scope, params.itemId!),
  });
  route({
    method: 'post',
    path: `${stockPath}/assets`,
    summary: 'Incorporar patrimônio',
    description:
      'DIRETOR, COORDENADOR ou GERENCIADOR. Cria DISPONIVEL e registra ENTRADA de uma unidade na mesma transação. Tombamento globalmente único.',
    tag: 'Patrimônios',
    status: 201,
    body: s.createAsset,
    response: s.asset,
    handler: ({ actor, scope, body }) => services.inventory.createAsset(actor, scope, body),
  });
  route({
    method: 'patch',
    path: `${stockPath}/assets/:itemId`,
    summary: 'Atualizar patrimônio',
    description:
      'DIRETOR, COORDENADOR ou GERENCIADOR. Status permite somente DISPONIVEL ↔ EM_USO. Condição não pode mudar durante empréstimo. EM_USO não admite MANUTENCAO.',
    tag: 'Patrimônios',
    body: s.patchAsset,
    response: s.asset,
    handler: ({ actor, scope, params, body }) =>
      services.inventory.updateAsset(actor, scope, params.itemId!, body),
  });
  route({
    method: 'get',
    path: `${stockPath}/movements`,
    summary: 'Consultar histórico',
    description:
      'DIRETOR, COORDENADOR e GERENCIADOR consultam tudo. PROFESSOR consulta apenas empréstimos próprios. Ordem occurred_at DESC, id DESC. ATRASADO é calculado na mesma consulta dos filtros; PENDENTE exclui atrasados.',
    tag: 'Movimentações',
    query: s.movementQuery,
    response: s.page(s.movement),
    handler: ({ actor, scope, query }) => services.movements.list(actor, scope, query),
  });
  route({
    method: 'get',
    path: `${stockPath}/movements/:movementId`,
    summary: 'Consultar movimentação',
    description: 'Gestores: todas. PROFESSOR: somente empréstimo próprio.',
    tag: 'Movimentações',
    response: s.movement,
    handler: ({ actor, scope, params }) => services.movements.get(actor, scope, params.movementId!),
  });
  for (const [endpoint, type, summary] of [
    ['entries', 'ENTRADA', 'Registrar entrada'],
    ['exits', 'SAIDA', 'Registrar saída'],
  ] as const)
    route({
      method: 'post',
      path: `${stockPath}/${endpoint}`,
      summary,
      description:
        'DIRETOR, COORDENADOR ou GERENCIADOR. Exatamente um item; patrimônio tem quantidade=1. Entrada de patrimônio ocorre somente no cadastro; saída definitiva altera status para BAIXADO. Responsável vem do JWT.',
      tag: 'Movimentações',
      status: 201,
      body: s.operation,
      response: s.movement,
      handler: ({ actor, scope, body }) => services.movements.record(actor, scope, type, body),
    });
  route({
    method: 'post',
    path: `${stockPath}/loans`,
    summary: 'Registrar empréstimo',
    description:
      'Todos os papéis, sempre em nome do usuário autenticado como responsável. Prazo futuro obrigatório. Material exige saldo; patrimônio disponível fora de manutenção, quantidade=1.',
    tag: 'Movimentações',
    status: 201,
    body: s.loan,
    response: s.movement,
    handler: ({ actor, scope, body }) =>
      services.movements.record(actor, scope, 'EMPRESTIMO', body),
  });
  route({
    method: 'post',
    path: `${stockPath}/loans/:loanId/return`,
    summary: 'Devolver empréstimo integralmente',
    description:
      'Gestores podem devolver qualquer empréstimo. PROFESSOR só devolve o próprio. Envie {}: item e quantidade são obtidos do empréstimo original; qualquer campo adicional é rejeitado. Gera DEVOLUCAO vinculada, registra responsável atual e data efetiva, conclui empréstimo e repõe saldo/status atomicamente. Não permite devolução parcial ou repetida.',
    tag: 'Movimentações',
    status: 201,
    body: s.empty,
    response: s.movement,
    handler: ({ actor, scope, params }) =>
      services.movements.returnLoan(actor, scope, params.loanId!),
  });
  route({
    method: 'get',
    path: '/health',
    summary: 'Verificar saúde',
    description: 'Público. Verifica conexão com PostgreSQL.',
    tag: 'Sistema',
    public: true,
    response: z.strictObject({ status: z.literal('ok') }),
    handler: async () => {
      try {
        return await services.health();
      } catch {
        throw new AppError('DATABASE_UNAVAILABLE', 'Banco de dados indisponível.', 503);
      }
    },
  });
  app.get('/openapi.json', (_req, res) => res.json(openapi));
  app.use(
    '/docs',
    swaggerUi.serve,
    swaggerUi.setup(openapi, { swaggerOptions: { persistAuthorization: false } }),
  );
  app.use((_req, _res, next) => next(new AppError('NOT_FOUND', 'Rota não encontrada.', 404)));
  const errors: ErrorRequestHandler = (error: unknown, _req, res, _next) => {
    let known: AppError;
    if (error instanceof ZodError)
      known = new AppError(
        'VALIDATION_ERROR',
        'Dados inválidos.',
        400,
        error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      );
    else if (error instanceof AppError) known = error;
    else if (
      typeof error === 'object' &&
      error &&
      'type' in error &&
      error.type === 'entity.too.large'
    )
      known = new AppError('BODY_TOO_LARGE', 'Corpo excede 32 KB.', 413);
    else if (error instanceof SyntaxError && 'body' in error)
      known = new AppError('INVALID_JSON', 'JSON inválido.', 400);
    else {
      known = new AppError('INTERNAL_ERROR', 'Erro interno.', 500);
      console.error(
        JSON.stringify({
          event: 'unexpected_error',
          request_id: res.locals.requestId,
          error_type: error instanceof Error ? error.name : 'unknown',
          code:
            typeof error === 'object' &&
            error &&
            'code' in error &&
            typeof error.code === 'string' &&
            /^[A-Z0-9_]{1,40}$/.test(error.code)
              ? error.code
              : undefined,
        }),
      );
    }
    res.status(known.status).json({
      error: {
        code: known.code,
        message: known.message,
        ...(known.details ? { details: known.details } : {}),
        request_id: res.locals.requestId,
      },
    });
  };
  app.use(errors);
  return { app, openapi };
}
