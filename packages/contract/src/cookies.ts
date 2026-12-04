// Cookie names both sides use. Kept apart from api.ts so the frontend's proxy can import them
// without pulling in the HTTP API definition.

/** A random id per browser: creations and albums belong to it, since there are no accounts. */
export const VISITOR_COOKIE = 'ds_vid';
/** Set by POST /api/unlock: an HMAC of the access code, so removing the code revokes it. */
export const ACCESS_COOKIE = 'ds_access';
