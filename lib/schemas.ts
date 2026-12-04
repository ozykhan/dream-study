// Request bodies, checked with Effect Schema at the edge of each route. The messages are what
// the visitor sees, so each check carries its own.

import { Effect, Option, Schema, SchemaGetter, SchemaIssue } from 'effect';
import { isAspect, type AspectId } from './aspect';
import { refuse, type Refusal } from './errors';
import { isStyleId } from './styles';

/** A field that falls back to `fallback` when it is missing or not what was asked for (for model answers). */
export const orElse = <S extends Schema.Top>(schema: S, fallback: S['Type']) => {
  const lenient = Schema.catchDecoding<S>(() => Effect.succeed(Option.some(fallback)))(schema);
  return Schema.withDecodingDefaultTypeKey<typeof lenient>(Effect.succeed(fallback))(lenient);
};

/** Trims a string on the way in. */
const Trimmed = Schema.String.pipe(
  Schema.decodeTo(Schema.String, { decode: SchemaGetter.transform((s: string) => s.trim()), encode: SchemaGetter.transform((s: string) => s) }),
);

/** A string field with a default for when it is missing or undefined, as a form field can be. */
const withDefault = <S extends Schema.Top & { readonly Encoded: string }>(schema: S, fallback: string) =>
  Schema.withDecodingDefault<S>(Effect.succeed(fallback))(schema);

const prompt = Trimmed.pipe(
  Schema.annotate({ message: 'Write a prompt first.' }),
  Schema.check(Schema.isMinLength(3, { message: 'Write a few more words.' }), Schema.isMaxLength(1000, { message: 'Keep the prompt under 1,000 characters.' })),
  Schema.annotateKey({ messageMissingKey: 'Write a prompt first.' }),
);

const aspect = withDefault(Schema.String.pipe(Schema.refine((a: string): a is AspectId => isAspect(a), { message: 'Unknown aspect ratio.' })), '1:1');

const styleId = withDefault(Schema.String.check(Schema.makeFilter((s: string) => isStyleId(s), { message: 'Unknown style.' })), 'none');

export const CreateBody = Schema.Struct({
  prompt,
  styleId,
  aspect,
  model: Schema.Literals(['auto', 'fast', 'best']).pipe(Schema.withDecodingDefault(Effect.succeed('auto' as const))),
});

export const LabBody = Schema.Struct({
  prompt,
  presetId: Schema.NullOr(Schema.String.check(Schema.isMaxLength(40))).pipe(Schema.withDecodingDefault(Effect.succeed(null))),
  styleId,
  aspect,
});

export const EnhanceBody = Schema.Struct({ prompt });
export const UnlockBody = Schema.Struct({ code: Trimmed.check(Schema.isMinLength(1), Schema.isMaxLength(200)) });
export const AlbumBody = Schema.Struct({
  name: Trimmed.check(Schema.isMinLength(1, { message: 'Name the album.' }), Schema.isMaxLength(60, { message: 'Keep the name under 60 characters.' })),
});
export const AlbumItemBody = Schema.Struct({ creationId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(80)) });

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
