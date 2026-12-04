// Request bodies. The server decodes each one with these Schemas, and a body that fails is
// answered with a 400 naming its first problem, so each check carries the message people see.

import { Effect, Schema, SchemaGetter } from 'effect';
import { isAspect, type AspectId } from './aspect';
import { isStyleId } from './styles';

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
