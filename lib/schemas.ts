import { z } from 'zod';
import { isAspect, type AspectId } from './aspect';
import { isStyleId } from './styles';

const prompt = z
  .string({ error: 'Write a prompt first.' })
  .trim()
  .min(3, 'Write a few more words.')
  .max(1000, 'Keep the prompt under 1,000 characters.');

const aspect = z
  .string()
  .default('1:1')
  .refine(isAspect, 'Unknown aspect ratio.')
  .transform((a) => a as AspectId);

const styleId = z.string().default('none').refine(isStyleId, 'Unknown style.');

export const CreateBody = z.object({
  prompt,
  styleId,
  aspect,
  model: z.enum(['auto', 'fast', 'best']).default('auto'),
});

export const LabBody = z.object({
  prompt,
  presetId: z.string().max(40).nullish().transform((v) => v ?? null),
  styleId,
  aspect,
});

export const EnhanceBody = z.object({ prompt });
export const UnlockBody = z.object({ code: z.string().trim().min(1).max(200) });
export const AlbumBody = z.object({ name: z.string().trim().min(1, 'Name the album.').max(60, 'Keep the name under 60 characters.') });
export const AlbumItemBody = z.object({ creationId: z.string().min(1).max(80) });

export function firstIssue(err: z.ZodError): string {
  return err.issues[0]?.message ?? 'Invalid request.';
}
