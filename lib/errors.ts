// Errors from the model providers (Singular and fal), in one shape so a render can handle both.

export type ModelErrorCode =
  | 'no_key'
  | 'auth'
  | 'balance'
  | 'rate_limited'
  | 'moderation'
  | 'bad_request'
  | 'too_large'
  | 'not_offered'
  | 'upstream'
  | 'timeout'
  | 'network'
  | 'no_image'
  | 'bad_response';

export class ModelError extends Error {
  /** Set when the provider may have charged for the request even though it failed. */
  public billed: boolean;

  constructor(
    public code: ModelErrorCode,
    message: string,
    public status = 0,
    public detail = '',
    billed?: boolean,
  ) {
    super(message);
    this.name = 'ModelError';
    this.billed = billed ?? (code === 'timeout' || code === 'network');
  }

  get maybeBilled(): boolean {
    return this.billed;
  }
}
