import { createHash, randomBytes } from 'node:crypto';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import { v7 } from 'uuid';
import type { Actor } from '../../domain/models.js';
import { unauthorized } from '../../domain/errors.js';
import type { PasswordHasher, Runtime, TokenService } from '../../application/ports.js';
export const runtime: Runtime = { id: () => v7(), now: () => new Date() };
export class BcryptHasher implements PasswordHasher {
  constructor(private readonly rounds: number) {}
  hash(password: string) {
    return bcrypt.hash(password, this.rounds);
  }
  compare(password: string, hash: string) {
    return bcrypt.compare(password, hash);
  }
}
export class JwtTokens implements TokenService {
  constructor(
    private readonly secret: string,
    private readonly seconds: number,
    private readonly issuer: string,
    private readonly audience: string,
  ) {}
  random() {
    return randomBytes(48).toString('base64url');
  }
  digest(token: string) {
    return createHash('sha256').update(token).digest('hex');
  }
  access(actor: Actor) {
    return jwt.sign({ sid: actor.sessionId }, this.secret, {
      algorithm: 'HS256',
      subject: actor.userId,
      expiresIn: this.seconds,
      issuer: this.issuer,
      audience: this.audience,
    });
  }
  verify(token: string): Actor {
    try {
      const claims = jwt.verify(token, this.secret, {
        algorithms: ['HS256'],
        issuer: this.issuer,
        audience: this.audience,
      });
      const id = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
      if (
        typeof claims === 'string' ||
        typeof claims.sub !== 'string' ||
        !id.test(claims.sub) ||
        typeof claims.sid !== 'string' ||
        !id.test(claims.sid) ||
        typeof claims.exp !== 'number'
      )
        throw unauthorized();
      return { userId: claims.sub, sessionId: claims.sid };
    } catch {
      throw unauthorized();
    }
  }
}
