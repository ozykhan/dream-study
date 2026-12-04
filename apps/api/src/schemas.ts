// Checking input with Effect Schema: request bodies (defined in the contract) and model answers.

import { Effect, Option, Schema, SchemaIssue } from 'effect';
import { refuse, type Refusal } from './errors';

export { AlbumBody, AlbumItemBody, ChatBody, CreateBody, EnhanceBody, LabBody, UnlockBody } from '@dream-study/contract/bodies';

/** A field that falls back to `fallback` when it is missing or not what was asked for (for model answers). */
export const orElse = <S extends Schema.Top>(schema: S, fallback: S['Type']) => {
  const lenient = Schema.catchDecoding<S>(() => Effect.succeed(Option.some(fallback)))(schema);
  return Schema.withDecodingDefaultTypeKey<typeof lenient>(Effect.succeed(fallback))(lenient);
};

const formatter = SchemaIssue.makeFormatterStandardSchemaV1();

/** The first problem with a request body, in words the visitor can act on. */
export function firstIssue(error: Schema.SchemaError): string {
  return formatter(error.issue).issues[0]?.message ?? 'Invalid request.';
}

/** Decodes a request body, or refuses it with a 400 that names the first problem. */
export const decodeBody =
  <S extends Schema.Decoder<unknown>>(schema: S) =>
  (input: unknown): Effect.Effect<S['Type'], Refusal> =>
    Schema.decodeUnknownEffect(schema)(input).pipe(Effect.mapError((error) => refuse(400, 'invalid', firstIssue(error))));
