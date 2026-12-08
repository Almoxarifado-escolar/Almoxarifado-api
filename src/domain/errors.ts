export class AppError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status = 400,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = 'AppError';
  }
}
export function ensure(
  condition: unknown,
  code: string,
  message: string,
  status = 400,
): asserts condition {
  if (!condition) throw new AppError(code, message, status);
}
export const missing = () => new AppError('NOT_FOUND', 'Recurso não encontrado.', 404);
export const unauthorized = () => new AppError('UNAUTHORIZED', 'Sessão inválida ou expirada.', 401);
