# Almoxarifado API

Backend de gerenciamento de materiais consumíveis e patrimônios de organizações escolares. Um usuário participa de várias organizações, com papel próprio em cada uma. Implementado com Node.js 24, TypeScript strict, Express 5, PostgreSQL 18, SQL parametrizado via `pg`, Zod, JWT, bcrypt e UUID v7. Dependências exatas estão em `package.json` e `package-lock.json`; instalação reproduzível com `npm ci`.

## Executar rapidamente com Docker

Pré-requisitos: Docker Engine e Docker Compose v2.

```bash
cp .env.example .env
# Edite .env: substitua JWT_SECRET por um segredo aleatório.
# Um gerador possível: openssl rand -hex 32

docker compose --profile dev up -d db mailpit
docker compose build api
# Aplicação explícita; iniciar a API NÃO executa migrations.
docker compose run --rm --no-deps api npm run migrate:prod
docker compose up -d api
```

O exemplo usa credenciais exclusivamente locais e `NODE_ENV=development`. Configure segredos próprios antes de qualquer implantação. Caso a senha PostgreSQL contenha caracteres reservados de URL, codifique-os na `DATABASE_URL`; no Compose, ajuste o valor dessa variável da API para a URL codificada.

- API: <http://localhost:3000/api/v1>
- Swagger UI: <http://localhost:3000/docs>
- OpenAPI 3.1: <http://localhost:3000/openapi.json>
- Health check com consulta ao banco: <http://localhost:3000/api/v1/health>
- E-mails de desenvolvimento no Mailpit: <http://localhost:8025>

O serviço `db` usa volume persistente. `docker compose down` preserva os dados; não use `down -v` se quiser mantê-los. O PostgreSQL 18 monta seu volume em `/var/lib/postgresql`. Mailpit é ativado explicitamente pelo profile `dev`, sem envio externo. A API não depende da disponibilidade de SMTP para iniciar, mas recuperação de senha retorna 503 quando a entrega falha.

## Executar sem Docker

Pré-requisitos: Node.js 24.x, npm 11 e PostgreSQL 18 (o SQL também usa recursos disponíveis desde PostgreSQL 16, mas a validação de integração deste projeto usa 18). A escolha de Node/Express segue a [política de releases do Node](https://nodejs.org/en/about/previous-releases) e os [requisitos do Express 5](https://expressjs.com/en/5x/starter/installing/).

```bash
npm ci
cp .env.example .env
# Ajuste DATABASE_URL, JWT_SECRET e SMTP no .env.
# Crie previamente o banco no seu PostgreSQL, usando sua conta administrativa:
createdb -h localhost -U seu_usuario almoxarifado
npm run migrate
npm run dev
```

Para compilar e iniciar o JavaScript:

```bash
npm run typecheck
npm run build
npm start
```

Para usar somente banco e caixa de e-mail locais via Docker, execute `docker compose --profile dev up -d db mailpit` e rode a API pelo npm. A `.env.example` já aponta para `localhost`. Em Docker, a URL de banco é sobrescrita para `db`, e o host SMTP para `mailpit`.

## Configuração

A inicialização valida as variáveis e falha com o nome do campo inválido, sem imprimir valores secretos. `.env` e `.env.test` são ignorados pelo Git.

| Variável                                            | Uso / padrão                                                                      |
| --------------------------------------------------- | --------------------------------------------------------------------------------- |
| `NODE_ENV`                                          | `development`, `test` ou `production`                                             |
| `PORT`                                              | Porta HTTP, 3000                                                                  |
| `DATABASE_URL`                                      | URL PostgreSQL obrigatória; permite opções de TLS do `pg`                         |
| `DB_POOL_MAX`                                       | Máximo de conexões, 10                                                            |
| `JWT_SECRET`                                        | Segredo aleatório obrigatório, mínimo 32 caracteres                               |
| `JWT_ISSUER`, `JWT_AUDIENCE`                        | Emissor e público verificados no JWT                                              |
| `ACCESS_TOKEN_SECONDS`                              | Expiração do acesso, 900 segundos; entre 60 e 3600                                |
| `REFRESH_TOKEN_DAYS`                                | Expiração absoluta da sessão, 7 dias; rotação não estende esse prazo              |
| `RESET_TOKEN_MINUTES`                               | Expiração da recuperação, 15 minutos                                              |
| `BCRYPT_ROUNDS`                                     | Custo bcrypt, 12; mínimo 10                                                       |
| `CORS_ORIGINS`                                      | Origens explícitas separadas por vírgulas, sem barra final; vazio bloqueia CORS   |
| `TRUST_PROXY_HOPS`                                  | 0 por padrão; configure apenas para sua topologia real de proxy                   |
| `AUTH_RATE_LIMIT`                                   | 20 requisições por IP, em janela compartilhada de 15 min nas rotas sensíveis      |
| `MAIL_MODE`                                         | `smtp` ou `development`; desenvolvimento é proibido em produção                   |
| `SMTP_HOST`, `SMTP_PORT`                            | Host obrigatório; porta padrão 587                                                |
| `SMTP_SECURE`                                       | `true` para TLS direto, normalmente porta 465; `false` para STARTTLS em modo smtp |
| `SMTP_USER`, `SMTP_PASSWORD`                        | Credenciais opcionais, sempre informadas juntas                                   |
| `MAIL_FROM`                                         | E-mail remetente obrigatório                                                      |
| `RESET_PASSWORD_URL`                                | Página do frontend para redefinir senha; HTTPS obrigatório em produção            |
| `DOCKER_SMTP_HOST`                                  | Host SMTP visto pelo contêiner, padrão `mailpit`; configure para SMTP real        |
| `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB` | Configuração do serviço Docker PostgreSQL                                         |

O pool tem timeout de conexão de 5 s, ociosidade de 30 s, consultas de 15 s, espera de lock de 10 s e transação ociosa de 30 s. Erros de contenção retornam 503 para nova tentativa. Corpo JSON limitado a 32 KB. Helmet configura cabeçalhos de segurança. Encerramento por SIGINT/SIGTERM interrompe novas conexões HTTP, aguarda requisições e fecha o pool (limite de 15 s).

Logs estruturados incluem método, **padrão** da rota, status, duração e request ID. Não registram corpo, query string, Authorization, senhas ou tokens. Erros inesperados registram apenas classe/código, sem SQL, parâmetros ou stack trace. Todas as respostas de erro têm `error.code`, `error.message` e, quando aplicável, `error.details` com campos inválidos. São usados 400, 401, 403, 404, 409, 413, 429, 500 e 503.

## Arquitetura

```text
src/
  domain/                    Entidades, enums, regras e erros independentes
  application/
    ports.ts                 Contratos de repositórios, transação e serviços
    access.ts                Validação de sessão, organização e estoque
    auth.ts                  Autenticação, sessões, perfil e recuperação
    organizations.ts         Organizações, proprietário e membros
    inventory.ts             Estoques, materiais e patrimônios
    movements.ts             Entradas, saídas, empréstimos e devoluções
  infrastructure/
    database/                SQL pg, repositórios, UnitOfWork e executor de migrations
    services/                JWT, bcrypt, UUID v7, relógio e SMTP
    config.ts                Validação do ambiente
  presentation/
    schemas.ts               Contratos HTTP Zod e schemas OpenAPI
    app.ts                   Adaptadores HTTP, rotas, middlewares e Swagger
  composition.ts             Injeção por construtor e criação do pool
  main.ts                    Inicialização e encerramento
migrations/                  SQL versionado, aplicado explicitamente
tests/unit/                 Regras de domínio e casos de uso com portas simuladas
tests/integration/          API real e casos de uso contra PostgreSQL
```

Domain e Application não importam Express, `pg`, JWT, bcrypt ou implementações externas. Os casos de uso recebem entidades/DTOs simples, verificam permissões e executam a regra dentro de `UnitOfWork.run`. Cada execução recebe repositórios construídos com **o mesmo PoolClient**, com BEGIN/COMMIT/ROLLBACK. O controller valida/adapta HTTP e chama o caso de uso. Os schemas usados para validar a requisição também geram o OpenAPI, evitando documentação paralela divergente.

## Modelagem

| Modelo original | Tabela / campos técnicos                                                                                                                           |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| Usuário         | `users`: `name` = nome, `active` = ativo                                                                                                           |
| Organização     | `organizations`: `owner_id`, `name`, `active`                                                                                                      |
| Membros         | `organization_members`: PK `(organization_id, user_id)`, `role`                                                                                    |
| Estoque         | `stocks`: `organization_id`, `name`                                                                                                                |
| Material        | `materials`: `stock_id` = estoque, `quantity` = quantidade disponível, `unit` = unidade, `minimum_stock` = estoque mínimo, `stock_status` = status |
| Patrimônio      | `assets`: `stock_id`, `asset_tag` = tombamento, `condition` = condição, `status`                                                                   |
| Movimentação    | `movements`: `responsible_user_id` = registrador, `type`, `quantity`, `occurred_at` = data da operação, `due_at` = prazo previsto, `status`        |

IDs são UUID v7 produzidos pela biblioteca [`uuid`](https://www.npmjs.com/package/uuid), com check da versão também no banco. E-mails são normalizados em minúsculas; há índice único em `lower(email)`. Tombamento é globalmente único e sensível à caixa. Datas de eventos usam `timestamptz`, expostas em ISO 8601. A API aceita nomes técnicos em inglês e mantém os valores dos enums em português.

Ajustes à modelagem:

- `movements.loan_id` vincula DEVOLUCAO ao empréstimo original. Índice único permite no máximo uma devolução por empréstimo.
- `returned_at` registra a data efetiva tanto no empréstimo concluído quanto na devolução.
- `sessions` representa a família de refresh tokens. `refresh_tokens` mantém hashes SHA-256 e data de consumo; tokens usados são preservados para detectar replay. `password_reset_tokens` guarda hash, expiração e consumo.
- `stock_status` é coluna gerada, de acordo com quantidade e mínimo; a regra também existe no domínio. Assim nem uma atualização SQL de quantidade deixa o status incompatível.
- FKs compostas `(material_id, stock_id)` e `(asset_id, stock_id)` impedem item de outro estoque. CHECK garante exatamente um item e quantidade 1 para patrimônio. Índices cobrem organização, estoque, responsável, prazo, itens e filtros de status.
- FKs usam RESTRICT: nenhuma exclusão em cascata apaga histórico. Não há destinatário, beneficiário ou tomador; cada registro identifica somente quem realizou a operação.

## Permissões e isolamento

| Operação                            | DIRETOR  | COORDENADOR | GERENCIADOR | PROFESSOR                    |
| ----------------------------------- | -------- | ----------- | ----------- | ---------------------------- |
| Gerenciar organização e membros     | Sim      | Não         | Não         | Não                          |
| Criar/alterar/excluir estoque vazio | Sim      | Sim         | Não         | Não                          |
| Consultar estoques e itens          | Sim      | Sim         | Sim         | Sim                          |
| Cadastrar/atualizar itens           | Sim      | Sim         | Sim         | Não                          |
| Excluir material sem histórico      | Sim      | Sim         | Não         | Não                          |
| Registrar entradas e saídas         | Sim      | Sim         | Sim         | Não                          |
| Registrar empréstimo                | Sim      | Sim         | Sim         | Sim, responsável autenticado |
| Consultar histórico                 | Todo     | Todo        | Todo        | Somente empréstimos próprios |
| Devolver empréstimo                 | Qualquer | Qualquer    | Qualquer    | Somente o próprio            |

Organização e vínculo DIRETOR do proprietário são criados atomicamente. O proprietário não pode ser removido nem perder seu papel. Não há transferência de propriedade. Membros são adicionados por e-mail de usuário já cadastrado e ativo. Remover um vínculo preserva o histórico anterior.

Cada caso de uso verifica usuário/sessão ativos, vínculo, papel, organização ativa, estoque dentro da organização e item/movimentação dentro do estoque. IDs de recursos inacessíveis retornam 404. Campos desconhecidos, inclusive `responsible_user_id`/`user_responsavel_id`, são rejeitados. O registrador sempre vem da sessão autenticada.

**Organização inativa:** todos os recursos são bloqueados. A listagem de organizações próprias ainda inclui inativas. Apenas o proprietário pode consultar diretamente a organização inativa e reativá-la com `PATCH /organizations/{id}` e corpo `{"active":true}`. Reative primeiro; mudanças de nome durante a inatividade são rejeitadas. Um DIRETOR que não é proprietário não pode reativar.

`DELETE /me` desativa o próprio usuário e revoga suas sessões sem apagar dados. Usuário inativo não faz login, refresh nem usa JWTs existentes. Reativação de usuário depende de procedimento administrativo fora desta versão; não desative a conta proprietária se precisar continuar administrando a organização.

## Estoque, patrimônios e histórico

Material:

- quantidade 0 → ESGOTADO; positiva até o mínimo → CRITICO; acima do mínimo → DISPONIVEL;
- ENTRADA e DEVOLUCAO aumentam saldo; SAIDA e EMPRESTIMO diminuem;
- quantidade de operação deve ser inteira, positiva e até 2.147.483.647; saldo também respeita esse limite;
- cadastro aceita `initial_quantity` (padrão 0). Saldo positivo gera ENTRADA na mesma transação;
- PATCH não aceita quantidade nem status. Alterar o mínimo recalcula status;
- saldo insuficiente retorna 409, sem alteração nem movimentação parcial.

Patrimônio:

- cadastro já incorpora o item com ENTRADA de uma unidade e status DISPONIVEL; novas entradas são rejeitadas;
- empréstimo exige DISPONIVEL e condição diferente de MANUTENCAO, e muda status para EMPRESTADO;
- devolução do empréstimo restaura DISPONIVEL;
- saída definitiva aceita DISPONIVEL ou EM_USO e muda para BAIXADO; não é possível dar saída em item emprestado;
- edição permite somente DISPONIVEL ↔ EM_USO; EM_USO não pode estar em MANUTENCAO;
- condição não pode ser alterada durante empréstimo. Nome e tombamento podem ser corrigidos, mantendo a identidade UUID e o histórico;
- BAIXADO não retorna a estoque nesta versão. Nenhum endpoint exclui patrimônio: todos já possuem histórico desde a incorporação.

Empréstimos exigem `due_at` futuro e começam PENDENTE. **ATRASADO é derivado em cada consulta**, usando a hora do PostgreSQL: empréstimo PENDENTE com prazo anterior ao instante da consulta. Filtro e total de listagem usam a mesma consulta/snapshot; PENDENTE exclui atrasados. Não depende de job. O banco persiste PENDENTE/CONCLUIDO; a API também apresenta ATRASADO.

Devolução usa `POST .../loans/{loanId}/return` com `{}`. Item, estoque e **quantidade integral** vêm do empréstimo. Campos de quantidade ou item são rejeitados: não há devolução parcial. O empréstimo é concluído, recebe data efetiva e gera DEVOLUCAO CONCLUIDA vinculada. O responsável pela devolução é quem a registrou, podendo ser diferente do responsável pelo empréstimo. Empréstimo já devolvido ou movimento de outro tipo retorna 409. Não há edição/exclusão genérica de movimentações.

Estoques só podem ser excluídos vazios e sem histórico. Materiais só podem ser excluídos sem qualquer movimentação. Organizações e usuários usam desativação.

## Transações e concorrência

Cada caso de uso revalida a sessão dentro da transação. A ordem de bloqueio é usuário autenticado → organização → item/empréstimo. Por simplicidade e integridade, esta versão serializa operações de uma mesma organização com `SELECT ... FOR UPDATE`; também serializa operações do mesmo usuário. Isso protege permissões contra remoção/desativação simultânea e evita duas operações consumirem o mesmo saldo. Organizações diferentes podem progredir em paralelo com usuários distintos. É uma escolha conservadora: para alta carga, pode ser refinada com locks compartilhados de autorização e locks exclusivos por item, mantendo os testes de concorrência.

Leitura da condição, atualização de saldo/status, conclusão do empréstimo e inserção de histórico usam a mesma conexão/transação. Há locks de linha adicionais para itens/empréstimos e índices únicos para empréstimo aberto de patrimônio, incorporação única e devolução única. Falha em qualquer etapa reverte todas as alterações.

Tokens usam a mesma disciplina. Refresh bloqueia usuário, sessão e token; consome o antigo e insere seu sucessor atomicamente. Reutilizar um token consumido **confirma a revogação de toda a família antes de retornar 401**. Dois refresh simultâneos resultam em uma rotação e uma detecção de replay que revoga inclusive o sucessor. Clientes devem coordenar refresh e não repetir cegamente uma requisição perdida. A verificação de JWT consulta a sessão, portanto logout/revogação também invalidam access tokens ainda não expirados.

## Senhas e e-mail

Senhas novas têm pelo menos 10 caracteres e no máximo 72 bytes UTF-8, evitando truncamento pelo bcrypt. Access tokens aceitam somente HS256, exigem expiração, emissor e público configurados. Refresh/reset têm 48 bytes aleatórios e apenas hashes SHA-256 no banco. Não são JWTs. Alterar ou redefinir a senha revoga todas as sessões e tokens de recuperação anteriores. A nova solicitação de recuperação invalida a anterior.

Recuperação retorna a mesma mensagem para e-mail desconhecido ou cadastrado. A implementação SMTP está atrás da porta `Mailer` da Application. Falhas SMTP retornam 503 e revertem a emissão do token; não há sucesso simulado em produção. Essa resposta de falha operacional e o tempo de envio podem distinguir contas durante uma indisponibilidade; para uniformidade também nesses casos, uma evolução é adotar outbox e processamento assíncrono com observabilidade de entrega.

Para desenvolvimento, escolha explicitamente `MAIL_MODE=development`, host Mailpit e porta 1025. Inspecione a mensagem no Mailpit, sem imprimir tokens em logs. O token fica no **fragmento** do link (`#token=...`), não na query string HTTP. O frontend deve ler esse fragmento e enviar `{"token":"...","password":"..."}` para `/auth/reset-password`. Esta API não entrega uma página HTML de recuperação.

Para configurar SMTP real posteriormente:

1. Defina `MAIL_MODE=smtp`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD` e `MAIL_FROM`.
2. Use `SMTP_SECURE=true` para TLS direto (normalmente 465), ou `false` para STARTTLS obrigatório (normalmente 587).
3. Configure `RESET_PASSWORD_URL` para a página HTTPS do frontend.
4. No Compose, configure também `DOCKER_SMTP_HOST` para o provedor real e `NODE_ENV=production`.
5. Faça uma recuperação de teste e verifique a entrega no destinatário. As credenciais/provedor reais não fazem parte do repositório.

## Rotas e filtros

Todas as rotas de negócio usam `/api/v1`. Swagger e OpenAPI ficam fora desse prefixo. No Swagger, execute login e cole somente `access_token` em **Authorize**; o esquema adiciona `Bearer`.

| Grupo        | Rotas principais                                                                                                  |
| ------------ | ----------------------------------------------------------------------------------------------------------------- |
| Autenticação | `POST /auth/register`, `/login`, `/refresh`, `/logout`, `/forgot-password`, `/reset-password` (todas sob `/auth`) |
| Perfil       | `GET/PATCH/DELETE /me`, `POST /me/password`                                                                       |
| Organizações | `GET/POST /organizations`, `GET/PATCH /organizations/{orgId}`                                                     |
| Membros      | `GET/POST /organizations/{orgId}/members`, `PATCH/DELETE .../members/{userId}`                                    |
| Estoques     | `GET/POST /organizations/{orgId}/stocks`, `GET/PATCH/DELETE .../stocks/{stockId}`                                 |
| Materiais    | `GET/POST .../stocks/{stockId}/materials`, `GET/PATCH/DELETE .../materials/{itemId}`                              |
| Patrimônios  | `GET/POST .../stocks/{stockId}/assets`, `GET/PATCH .../assets/{itemId}`                                           |
| Histórico    | `GET .../stocks/{stockId}/movements`, `GET .../movements/{movementId}`                                            |
| Operações    | `POST .../stocks/{stockId}/entries`, `/exits`, `/loans`, `/loans/{loanId}/return`                                 |
| Saúde        | `GET /health`                                                                                                     |

Listagens retornam `{data, page, limit, total}`. `page` inicia em 1, `limit` padrão 20/máximo 100. Cadastros ordenam por UUID crescente; histórico por `occurred_at DESC, id DESC`. Não há ordenação SQL fornecida pelo cliente.

- Materiais: `name` (trecho sem distinção de caixa), `stock_status`.
- Patrimônios: `name`, `asset_tag` exato, `condition`, `status`.
- Movimentações: `type`, `status`, `material_id`, `asset_id`, `responsible_user_id`, `from`, `to` (datas ISO 8601 inclusivas).
- Empréstimos pendentes: `type=EMPRESTIMO&status=PENDENTE`; atrasados: `type=EMPRESTIMO&status=ATRASADO`. Para todos os empréstimos, omita status.

## Fluxo completo com curl

Exemplo local com `jq` instalado. Execute em uma base nova ou use e-mails/tombamento próprios. Não passe responsável no corpo. Os tokens abaixo são guardados em variáveis do shell, sem serem impressos.

```bash
API=http://localhost:3000/api/v1
curl -fsS "$API/auth/register" -H 'Content-Type: application/json' \
  -d '{"name":"Diretora","email":"diretora@example.com","password":"UmaSenhaSegura123!"}'
curl -fsS "$API/auth/register" -H 'Content-Type: application/json' \
  -d '{"name":"Professor","email":"professor@example.com","password":"OutraSenhaSegura123!"}'

LOGIN=$(curl -fsS "$API/auth/login" -H 'Content-Type: application/json' \
  -d '{"email":"diretora@example.com","password":"UmaSenhaSegura123!"}')
TOKEN=$(printf '%s' "$LOGIN" | jq -r .access_token)
REFRESH=$(printf '%s' "$LOGIN" | jq -r .refresh_token)

ORG=$(curl -fsS "$API/organizations" -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' -d '{"name":"Escola Exemplo"}' | jq -r .id)
curl -fsS "$API/organizations/$ORG/members" -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' -d '{"email":"professor@example.com","role":"PROFESSOR"}'

STOCK=$(curl -fsS "$API/organizations/$ORG/stocks" -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' -d '{"name":"Almoxarifado central"}' | jq -r .id)
BASE="$API/organizations/$ORG/stocks/$STOCK"
MATERIAL=$(curl -fsS "$BASE/materials" -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"name":"Papel A4","unit":"PACOTE","minimum_stock":5}' | jq -r .id)

curl -fsS "$BASE/entries" -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d "{\"material_id\":\"$MATERIAL\",\"quantity\":20}"

# Prazo de amanhã, gerado pelo Node para funcionar também no macOS.
DUE=$(node -e 'console.log(new Date(Date.now()+86400000).toISOString())')
LOAN=$(curl -fsS "$BASE/loans" -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d "{\"material_id\":\"$MATERIAL\",\"quantity\":10,\"due_at\":\"$DUE\"}" | jq -r .id)
curl -fsS "$BASE/loans/$LOAN/return" -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' -d '{}'
curl -fsS "$BASE/movements?type=EMPRESTIMO&status=CONCLUIDO" \
  -H "Authorization: Bearer $TOKEN"

# Patrimônio: entrada é automática no cadastro.
curl -fsS "$BASE/assets" -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"name":"Projetor","asset_tag":"IFCE-2026-0001","condition":"NOVO"}'

# Refresh: substitua ambos os tokens; nunca reutilize o refresh anterior.
LOGIN=$(curl -fsS "$API/auth/refresh" -H 'Content-Type: application/json' \
  -d "{\"refresh_token\":\"$REFRESH\"}")
TOKEN=$(printf '%s' "$LOGIN" | jq -r .access_token)
REFRESH=$(printf '%s' "$LOGIN" | jq -r .refresh_token)
curl -fsS "$API/auth/logout" -X POST -H "Authorization: Bearer $TOKEN"
```

## Migrations e testes

`npm run migrate` usa TypeScript local; `npm run migrate:prod` usa o build. Migrations são ordenadas por nome e registradas em `schema_migrations` com checksum. Alterar uma migration já aplicada gera erro: adicione outra migration. Um advisory lock serializa executores e cada arquivo é aplicado atomicamente. Não há `down`, reset ou migração automática na inicialização. Faça backups antes de alterar uma base com dados.

```bash
npm run typecheck
npm run build
npm test                    # testes unitários de domínio/casos de uso

# Banco de teste separado, efêmero e em outra porta:
docker compose --profile test up -d --wait db-test
cp .env.test.example .env.test
npm run test:integration
npm run test:all
```

Sem Docker, crie um banco **exclusivo**, por exemplo `almoxarifado_test`, e configure `TEST_DATABASE_URL` em `.env.test` ou no ambiente. O nome deve terminar em `_test`. Se `DATABASE_URL` também estiver no ambiente, o teste recusa o mesmo nome de banco. A suíte cria um schema aleatório, aplica migrations nele e remove **somente esse schema criado pela execução** ao terminar. Nunca usa truncamento ou recriação do banco de desenvolvimento. Credenciais de teste precisam de permissão para criar schema. Ausência de `TEST_DATABASE_URL` faz a suíte falhar explicitamente, sem marcar testes como aprovados/ignorados.

A suíte cobre autenticação, hashes, expiração, replay/rotação concorrente, logout, recuperação de uso único, falha SMTP simulada, desativação, proprietário DIRETOR, permissões, isolamento entre organizações/estoques, status de materiais, entradas/saídas, insuficiência de saldo, empréstimos/devoluções, recusa de parcial/duplicada, atraso, patrimônio/baixa/EM_USO/manutenção, rollback injetado após alteração de saldo e conclusão, operações concorrentes por usuários diferentes, preservação de histórico, validação OpenAPI e limitação de requisições. A CI executa build, tipos e testes com PostgreSQL 18.

## Limites operacionais da versão

- Rate limit usa memória do processo. Para múltiplas réplicas, adote store compartilhado ou limitação no gateway. Não configure confiança irrestrita em proxies.
- O envio SMTP é síncrono dentro da transação para não confirmar tokens sem entrega aceita. Há timeout, mas lentidão do provedor mantém o lock do usuário. Outbox é evolução possível.
- Aceitação SMTP não garante chegada à caixa de entrada. Provedor real, domínio/remetente, credenciais e frontend da recuperação precisam de configuração externa.
- Sem destinatário/tomador, transferência de propriedade, devolução parcial, reabertura de patrimônio baixado, edição de histórico ou recuperação pública de usuário desativado, conforme escopo.
- Filtros de nome usam busca por trecho e podem exigir índice especializado em bases muito grandes; paginação por offset é limitada a 100 itens por página.
- Tokens revogados/consumidos são preservados para detectar replay. Uma política futura de retenção deve respeitar a expiração absoluta das sessões e o período necessário de auditoria.
