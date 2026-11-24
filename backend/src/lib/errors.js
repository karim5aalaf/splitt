/** Error carrying an HTTP status and a stable machine-readable code for the app. */
export class AppError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export const badRequest = (code, msg, details) => new AppError(400, code, msg, details);
export const unauthorized = (msg = 'Please sign in.') => new AppError(401, 'UNAUTHORIZED', msg);
export const forbidden = (code, msg) => new AppError(403, code, msg);
export const notFound = (what = 'Resource') => new AppError(404, 'NOT_FOUND', `${what} not found.`);
export const conflict = (code, msg, details) => new AppError(409, code, msg, details);
