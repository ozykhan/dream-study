// Mock images for the Singular and fal stand-ins.
import sharp from 'sharp';

/** A soft two-colour gradient whose colours follow the prompt, so mock images tell apart when clicking through. */
export async function mockImage(width: number, height: number, format: 'jpeg' | 'png', prompt: string): Promise<Buffer> {
  let h = 0;
  for (const ch of prompt) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  const hue = h % 360;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${hue},55%,62%)"/><stop offset="1" stop-color="hsl(${(hue + 50) % 360},60%,28%)"/></linearGradient></defs><rect width="100%" height="100%" fill="url(#g)"/></svg>`;
  const img = sharp(Buffer.from(svg));
  return format === 'png' ? img.png().toBuffer() : img.jpeg({ quality: 80 }).toBuffer();
}

/** What the mask models answer in the mocks: a bright radial patch whose colour follows the prompt, so a pasted edit is easy to see and to test. */
export async function mockPatch(width: number, height: number, prompt: string): Promise<Buffer> {
  let h = 0;
  for (const ch of prompt) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  const hue = (h % 360 + 180) % 360;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><defs><radialGradient id="g"><stop offset="0" stop-color="hsl(${hue},95%,88%)"/><stop offset="1" stop-color="hsl(${hue},90%,50%)"/></radialGradient></defs><rect width="100%" height="100%" fill="url(#g)"/></svg>`;
  return sharp(Buffer.from(svg)).jpeg({ quality: 85 }).toBuffer();
}

/** A segmentation mask in the mocks: a white disc of `r` (a share of the short side) around (x, y) in pixels, on black. */
export async function mockDisc(width: number, height: number, x: number, y: number, r: number): Promise<Buffer> {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="#000"/>${r > 0 ? `<circle cx="${x}" cy="${y}" r="${Math.round(r * Math.min(width, height))}" fill="#fff"/>` : ''}</svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}
