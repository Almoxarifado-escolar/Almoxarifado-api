import { ensure, missing, unauthorized } from '../domain/errors.js';
import type { Actor, Scope } from '../domain/models.js';
import type { Repositories, Runtime } from './ports.js';
export async function requireActor(r: Repositories, actor: Actor, clock: Runtime) {
  const user = await r.users.byId(actor.userId, true);
  const session = await r.auth.session(actor.sessionId);
  if (
    !user?.active ||
    !session ||
    session.user_id !== user.id ||
    session.revoked_at ||
    session.expires_at <= clock.now()
  )
    throw unauthorized();
  return user;
}
export async function organizationAccess(
  r: Repositories,
  actor: Actor,
  orgId: string,
  clock: Runtime,
  allowInactive = false,
) {
  await requireActor(r, actor, clock);
  const org = await r.organizations.byId(orgId, true);
  const member = await r.organizations.member(orgId, actor.userId);
  if (!org || !member) throw missing();
  ensure(
    org.active || (allowInactive && org.owner_id === actor.userId),
    'ORGANIZATION_INACTIVE',
    'Organização inativa.',
    403,
  );
  return { org, member };
}
export async function stockAccess(r: Repositories, actor: Actor, scope: Scope, clock: Runtime) {
  const access = await organizationAccess(r, actor, scope.organizationId, clock);
  const stock = await r.inventory.stock(scope.organizationId, scope.stockId);
  if (!stock) throw missing();
  return { ...access, stock };
}
