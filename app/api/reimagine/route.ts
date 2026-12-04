import { Effect } from 'effect';
import { clientIp } from '@/lib/access';
import { checkPrompt, createReimagining, photosEnabled, spendFor } from '@/lib/actions';
import { checkLimits } from '@/lib/budget';
import { refuse } from '@/lib/errors';
import { json, readForm, requireAccess, visitorRoute } from '@/lib/http';
import { getReimagining, listReimaginings } from '@/lib/queries';
import { storeUpload } from '@/lib/uploads';

export const GET = visitorRoute((_req, visitor) => listReimaginings(visitor.id).pipe(Effect.map((reimaginings) => json({ reimaginings }))));

export const POST = visitorRoute((req, visitor) =>
  Effect.gen(function* () {
    yield* requireAccess(req);
    const form = yield* readForm(req, 'Send the image and its prompt as a form.');
    const file = form.get('image');
    const prompt = String(form.get('prompt') ?? '').trim();
    const note = String(form.get('note') ?? '').trim().slice(0, 200) || null;
    if (!(file instanceof File) || file.size === 0) return yield* refuse(400, 'invalid', 'Pick the old image to reimagine.');
    if (prompt.length < 3) return yield* refuse(400, 'invalid', 'Add the prompt you used for it, or describe it.');
    if (prompt.length > 1000) return yield* refuse(400, 'invalid', 'Keep the prompt under 1,000 characters.');
    yield* checkPrompt(prompt);

    // With photo input on, the old image itself goes to the edit model.
    const fromImage = yield* photosEnabled;
    const who = { visitorId: visitor.id, ip: clientIp(req.headers) };
    yield* checkLimits({ ...who, spend: spendFor('auto', fromImage), images: 1 });

    const stored = yield* storeUpload(file, 'old image');
    const made = yield* createReimagining({ originalImageId: stored.imageId, prompt, note, aspect: stored.aspect, fromImage }, who);
    return json({ id: made.id, reimagining: yield* getReimagining(made.id, visitor.id) }, 202);
  }),
);
