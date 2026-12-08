CREATE TABLE users (
  id uuid PRIMARY KEY CHECK (substring(id::text,15,1) = '7'),
  email text NOT NULL CHECK (email = lower(btrim(email)) AND length(email) BETWEEN 3 AND 254),
  password_hash text NOT NULL,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 200),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX users_email_ci ON users (lower(email));
CREATE TABLE organizations (
  id uuid PRIMARY KEY CHECK (substring(id::text,15,1) = '7'),
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 200),
  owner_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX organizations_owner ON organizations(owner_id);
CREATE TABLE organization_members (
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  role text NOT NULL CHECK (role IN ('DIRETOR','COORDENADOR','GERENCIADOR','PROFESSOR')),
  PRIMARY KEY (organization_id,user_id)
);
CREATE INDEX members_user ON organization_members(user_id,organization_id);
CREATE TABLE stocks (
  id uuid PRIMARY KEY CHECK (substring(id::text,15,1) = '7'),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 200)
);
CREATE INDEX stocks_organization ON stocks(organization_id,id);
CREATE TABLE materials (
  id uuid PRIMARY KEY CHECK (substring(id::text,15,1) = '7'),
  stock_id uuid NOT NULL REFERENCES stocks(id) ON DELETE RESTRICT,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 200),
  quantity integer NOT NULL DEFAULT 0 CHECK (quantity >= 0),
  unit text NOT NULL CHECK (unit IN ('UNIDADE','CAIXA','PACOTE')),
  minimum_stock integer NOT NULL DEFAULT 0 CHECK (minimum_stock >= 0),
  stock_status text GENERATED ALWAYS AS (CASE WHEN quantity = 0 THEN 'ESGOTADO' WHEN quantity <= minimum_stock THEN 'CRITICO' ELSE 'DISPONIVEL' END) STORED,
  UNIQUE (id,stock_id)
);
CREATE INDEX materials_stock_status ON materials(stock_id,stock_status,id);
CREATE TABLE assets (
  id uuid PRIMARY KEY CHECK (substring(id::text,15,1) = '7'),
  stock_id uuid NOT NULL REFERENCES stocks(id) ON DELETE RESTRICT,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 200),
  asset_tag text NOT NULL UNIQUE CHECK (length(btrim(asset_tag)) BETWEEN 1 AND 100),
  condition text NOT NULL CHECK (condition IN ('NOVO','BOM','DANIFICADO','MANUTENCAO')),
  status text NOT NULL DEFAULT 'DISPONIVEL' CHECK (status IN ('DISPONIVEL','EMPRESTADO','EM_USO','BAIXADO')),
  CHECK (status <> 'EM_USO' OR condition <> 'MANUTENCAO'),
  UNIQUE (id,stock_id)
);
CREATE INDEX assets_stock_status ON assets(stock_id,status,id);
CREATE TABLE movements (
  id uuid PRIMARY KEY CHECK (substring(id::text,15,1) = '7'),
  stock_id uuid NOT NULL REFERENCES stocks(id) ON DELETE RESTRICT,
  responsible_user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  material_id uuid,
  asset_id uuid,
  type text NOT NULL CHECK (type IN ('ENTRADA','SAIDA','EMPRESTIMO','DEVOLUCAO')),
  quantity integer NOT NULL CHECK (quantity > 0),
  occurred_at timestamptz NOT NULL DEFAULT now(),
  due_at timestamptz,
  returned_at timestamptz,
  loan_id uuid REFERENCES movements(id) ON DELETE RESTRICT,
  status text NOT NULL CHECK (status IN ('PENDENTE','CONCLUIDO')),
  FOREIGN KEY (material_id,stock_id) REFERENCES materials(id,stock_id) ON DELETE RESTRICT,
  FOREIGN KEY (asset_id,stock_id) REFERENCES assets(id,stock_id) ON DELETE RESTRICT,
  CHECK (num_nonnulls(material_id,asset_id) = 1),
  CHECK (asset_id IS NULL OR quantity = 1),
  CHECK ((type = 'EMPRESTIMO' AND due_at IS NOT NULL AND due_at > occurred_at) OR (type <> 'EMPRESTIMO' AND due_at IS NULL)),
  CHECK ((type = 'DEVOLUCAO') = (loan_id IS NOT NULL)),
  CHECK ((type = 'EMPRESTIMO' AND ((status = 'PENDENTE' AND returned_at IS NULL) OR (status = 'CONCLUIDO' AND returned_at IS NOT NULL))) OR (type <> 'EMPRESTIMO' AND status = 'CONCLUIDO')),
  CHECK ((type = 'DEVOLUCAO' AND returned_at IS NOT NULL) OR (type IN ('ENTRADA','SAIDA') AND returned_at IS NULL) OR type = 'EMPRESTIMO'),
  CHECK (returned_at IS NULL OR returned_at >= occurred_at)
);
CREATE UNIQUE INDEX one_return_per_loan ON movements(loan_id) WHERE loan_id IS NOT NULL;
CREATE UNIQUE INDEX one_open_asset_loan ON movements(asset_id) WHERE type = 'EMPRESTIMO' AND status = 'PENDENTE';
CREATE UNIQUE INDEX one_asset_entry ON movements(asset_id) WHERE type = 'ENTRADA';
CREATE INDEX movements_stock_time ON movements(stock_id,occurred_at DESC,id DESC);
CREATE INDEX movements_material ON movements(material_id);
CREATE INDEX movements_asset ON movements(asset_id);
CREATE INDEX movements_responsible ON movements(responsible_user_id,stock_id);
CREATE INDEX movements_due ON movements(stock_id,due_at) WHERE type = 'EMPRESTIMO' AND status = 'PENDENTE';
CREATE TABLE sessions (
  id uuid PRIMARY KEY CHECK (substring(id::text,15,1) = '7'),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX sessions_user ON sessions(user_id);
CREATE TABLE refresh_tokens (
  id uuid PRIMARY KEY CHECK (substring(id::text,15,1) = '7'),
  session_id uuid NOT NULL REFERENCES sessions(id) ON DELETE RESTRICT,
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX refresh_session ON refresh_tokens(session_id);
CREATE TABLE password_reset_tokens (
  id uuid PRIMARY KEY CHECK (substring(id::text,15,1) = '7'),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX reset_user ON password_reset_tokens(user_id);
