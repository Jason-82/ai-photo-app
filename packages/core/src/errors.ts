/** An error whose message is safe to show to the user. */
export class UserError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status = 400,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "UserError";
  }
}

export class NotFoundError extends UserError {
  constructor(what = "Not found") {
    super("not_found", what, 404);
  }
}

export class ForbiddenError extends UserError {
  constructor(message = "You don't have access to that.") {
    super("forbidden", message, 403);
  }
}

export class InsufficientCreditsError extends UserError {
  constructor() {
    super("insufficient_credits", "You're out of credits. Buy a pack to keep going.", 402);
  }
}

export function isUserError(e: unknown): e is UserError {
  return e instanceof UserError;
}
