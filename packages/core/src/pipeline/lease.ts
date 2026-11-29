/** This run no longer holds the request (a newer run took it over, or it already finished): stop without writing. */
export class LeaseLostError extends Error {
  constructor(requestId: string) {
    super(`Run lost its lease on request ${requestId}`);
  }
}
