import { AppError, ensure, unauthorized } from '../domain/errors.js';
import { publicUser, type Actor, type User } from '../domain/models.js';
import { requireActor } from './access.js';
import type {
  Mailer,
  PasswordHasher,
  Repositories,
  Runtime,
  TokenService,
  UnitOfWork,
} from './ports.js';
export class AuthUseCases {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly passwords: PasswordHasher,
    private readonly tokens: TokenService,
    private readonly mail: Mailer,
    private readonly runtime: Runtime,
    private readonly refreshDays: number,
    private readonly resetMinutes: number,
  ) {}
  async register(input: { email: string; name: string; password: string }) {
    const password_hash = await this.passwords.hash(input.password);
    return this.uow.run(async (r) =>
      publicUser(
        await r.users.create({
          id: this.runtime.id(),
          email: input.email.trim().toLowerCase(),
          name: input.name,
          password_hash,
          active: true,
          created_at: this.runtime.now(),
        }),
      ),
    );
  }
  private async issue(r: Repositories, user: User) {
    const now = this.runtime.now();
    const session = {
      id: this.runtime.id(),
      user_id: user.id,
      expires_at: new Date(now.getTime() + this.refreshDays * 86400000),
      revoked_at: null,
    };
    await r.auth.createSession(session);
    const refresh_token = this.tokens.random();
    await r.auth.createRefresh({
      id: this.runtime.id(),
      session_id: session.id,
      token_hash: this.tokens.digest(refresh_token),
      expires_at: session.expires_at,
      consumed_at: null,
    });
    return {
      access_token: this.tokens.access({ userId: user.id, sessionId: session.id }),
      refresh_token,
      token_type: 'Bearer' as const,
      user: publicUser(user),
    };
  }
  async login(email: string, password: string) {
    return this.uow.run(async (r) => {
      const found = await r.users.byEmail(email.trim().toLowerCase());
      const user = found && (await r.users.byId(found.id, true));
      ensure(
        user?.active && (await this.passwords.compare(password, user.password_hash)),
        'INVALID_CREDENTIALS',
        'E-mail ou senha inválidos.',
        401,
      );
      return this.issue(r, user);
    });
  }
  async refresh(raw: string) {
    const result = await this.uow.run(async (r) => {
      const candidate = await r.auth.refreshByHash(this.tokens.digest(raw));
      if (!candidate) return null;
      const initialSession = await r.auth.session(candidate.session_id);
      if (!initialSession) return null;
      const user = await r.users.byId(initialSession.user_id, true);
      const session = await r.auth.session(initialSession.id, true);
      const token = await r.auth.refreshByHash(this.tokens.digest(raw), true);
      const now = this.runtime.now();
      if (!user?.active || !session || session.revoked_at || !token) return null;
      if (token.consumed_at) {
        // Commit family revocation before returning the error to the caller.
        await r.auth.revokeSession(session.id, now);
        return null;
      }
      if (token.expires_at <= now || session.expires_at <= now) return null;
      await r.auth.consumeRefresh(token.id, now);
      const refresh_token = this.tokens.random();
      await r.auth.createRefresh({
        id: this.runtime.id(),
        session_id: session.id,
        token_hash: this.tokens.digest(refresh_token),
        expires_at: session.expires_at,
        consumed_at: null,
      });
      return {
        access_token: this.tokens.access({ userId: user.id, sessionId: session.id }),
        refresh_token,
        token_type: 'Bearer' as const,
        user: publicUser(user),
      };
    });
    if (!result) throw unauthorized();
    return result;
  }
  authenticate(raw: string) {
    const actor = this.tokens.verify(raw);
    return this.uow.run(async (r) => {
      await requireActor(r, actor, this.runtime);
      return actor;
    });
  }
  logout(actor: Actor) {
    return this.uow.run(async (r) => {
      await requireActor(r, actor, this.runtime);
      await r.auth.revokeSession(actor.sessionId, this.runtime.now());
    });
  }
  profile(actor: Actor) {
    return this.uow.run(async (r) => publicUser(await requireActor(r, actor, this.runtime)));
  }
  updateProfile(actor: Actor, input: { name?: string; email?: string }) {
    return this.uow.run(async (r) => {
      const user = await requireActor(r, actor, this.runtime);
      return publicUser(
        await r.users.update({
          ...user,
          name: input.name ?? user.name,
          email: input.email?.trim().toLowerCase() ?? user.email,
        }),
      );
    });
  }
  changePassword(actor: Actor, current: string, password: string) {
    return this.uow.run(async (r) => {
      const user = await requireActor(r, actor, this.runtime);
      ensure(
        await this.passwords.compare(current, user.password_hash),
        'INVALID_PASSWORD',
        'Senha atual incorreta.',
        400,
      );
      await r.users.update({ ...user, password_hash: await this.passwords.hash(password) });
      await r.auth.revokeUserSessions(user.id, this.runtime.now());
      await r.auth.consumeUserResets(user.id, this.runtime.now());
    });
  }
  deactivate(actor: Actor) {
    return this.uow.run(async (r) => {
      const user = await requireActor(r, actor, this.runtime);
      await r.users.update({ ...user, active: false });
      await r.auth.revokeUserSessions(user.id, this.runtime.now());
    });
  }
  async forgotPassword(email: string) {
    await this.uow.run(async (r) => {
      const found = await r.users.byEmail(email.trim().toLowerCase());
      const user = found && (await r.users.byId(found.id, true));
      if (!user?.active) return;
      const raw = this.tokens.random();
      const now = this.runtime.now();
      await r.auth.consumeUserResets(user.id, now);
      await r.auth.createReset({
        id: this.runtime.id(),
        user_id: user.id,
        token_hash: this.tokens.digest(raw),
        expires_at: new Date(now.getTime() + this.resetMinutes * 60000),
        consumed_at: null,
      });
      // A delivery failure aborts the transaction and is surfaced as 503. No token is logged.
      try {
        await this.mail.sendPasswordReset(user.email, raw);
      } catch {
        throw new AppError(
          'MAIL_UNAVAILABLE',
          'Serviço de e-mail temporariamente indisponível.',
          503,
        );
      }
    });
  }
  resetPassword(raw: string, password: string) {
    return this.uow.run(async (r) => {
      const candidate = await r.auth.resetByHash(this.tokens.digest(raw));
      const user = candidate && (await r.users.byId(candidate.user_id, true));
      const token = candidate && (await r.auth.resetByHash(this.tokens.digest(raw)));
      ensure(
        user?.active && token && !token.consumed_at && token.expires_at > this.runtime.now(),
        'INVALID_RESET_TOKEN',
        'Token inválido ou expirado.',
        400,
      );
      await r.users.update({ ...user, password_hash: await this.passwords.hash(password) });
      await r.auth.consumeUserResets(user.id, this.runtime.now());
      await r.auth.revokeUserSessions(user.id, this.runtime.now());
    });
  }
}
