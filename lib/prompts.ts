// Prompts the app writes for the image models.

/** The edit prompt for Reimagine when the old image itself goes to the model. */
export function reimagineEditPrompt(originalPrompt: string): string {
  return (
    "Make this picture again with today's image quality. Keep its composition, framing, subjects, poses, colours and mood. " +
    'Redraw anything garbled or malformed, such as hands, faces, objects and lettering, so it matches this description, ' +
    `and spell any words in it exactly as written: ${originalPrompt.trim()}`
  );
}
