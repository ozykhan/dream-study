import { Effect } from 'effect';
import { clientIp } from '@/lib/access';
import { checkPrompt, createCreation, photosEnabled, spendFor } from '@/lib/actions';
import { checkLimits } from '@/lib/budget';
import { refuse } from '@/lib/errors';
import { json, readForm, readJson, requireAccess, visitorRoute } from '@/lib/http';
import { getCreation, listMine } from '@/lib/queries';
import { CreateBody, decodeBody } from '@/lib/schemas';
import { storeUpload } from '@/lib/uploads';
import { creationView } from '@/lib/views';

export const GET = visitorRoute((req, visitor) =>
  Effect.gen(function* () {
    const limit = Math.min(100, Math.max(1, Number(req.nextUrl.searchParams.get('limit') ?? 60) || 60));
    return json({ creations: visitor.isNew ? [] : yield* listMine(visitor.id, limit) });
  }),
);

/** JSON renders from a prompt; a multipart form with an `image` edits that photo (through fal). */
export const POST = visitorRoute((req, visitor) =>
  Effect.gen(function* () {
    yield* requireAccess(req);
    const who = { visitorId: visitor.id, ip: clientIp(req.headers) };

    const multipart = (req.headers.get('content-type') ?? '').includes('multipart/form-data');
    const form = multipart ? yield* readForm(req, 'Send the photo and the prompt as a form.') : null;
    const field = (name: string) => {
      const v = form?.get(name);
      return typeof v === 'string' && v !== '' ? v : undefined;
    };
    const fields = form ? { prompt: field('prompt') ?? '', styleId: field('styleId'), aspect: field('aspect'), model: field('model') } : yield* readJson(req);
    const body = yield* decodeBody(CreateBody)(fields);
    let aspect = body.aspect;

    let sourceImageId: string | null = null;
    if (form) {
      if (!(yield* photosEnabled)) return yield* refuse(501, 'not_offered', 'Photo input is off on this server.');
      yield* checkPrompt(body.prompt);
      yield* checkLimits({ ...who, spend: spendFor(body.model, true), images: 1 });
      const stored = yield* storeUpload(form.get('image'), 'photo');
      sourceImageId = stored.imageId;
      if (!form.get('aspect')) aspect = stored.aspect;
    }

    const id = yield* createCreation({ prompt: body.prompt, styleId: body.styleId, aspect, choice: body.model, sourceImageId }, who);
    const c = yield* getCreation(id);
    return json({ id, creation: c ? yield* creationView(c, visitor.id) : null }, 202);
  }),
);
