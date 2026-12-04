// npm run compare:models singular|wai [filter]
// Lists a provider's models so you can pick ids for lanes.json.

import { loadConfig, loadDotEnv } from './config';
import { listModels, runWithFetch } from './providers/openai-images';

loadDotEnv();
const config = loadConfig();
const [providerId = 'singular', filter = ''] = process.argv.slice(2);
const provider = config.providers[providerId];
if (!provider) {
  console.error(`unknown provider "${providerId}". Try: ${Object.keys(config.providers).join(', ')}`);
  process.exit(1);
}

const models = await runWithFetch(listModels({ baseUrl: provider.baseUrl, apiKey: process.env[provider.keyEnv] })).catch((err: Error) => {
  console.error(err.message);
  process.exit(1);
});
const IMAGE_HINT = /(image|flux|sdxl|diffusion|dall|imagen|seedream|ideogram|recraft|kolors|hidream|qwen-image|z-image|fibo|playground|kontext)/i;
const rows = (Array.isArray(models) ? models : []).map((m) => {
  const id = m.id || m.name || String(m);
  const modality = [m.type, m.modality, m.architecture?.modality, ...(m.output_modalities || m.architecture?.output_modalities || [])].filter(Boolean).join(',');
  const price = m.pricing ? JSON.stringify(m.pricing) : m.price != null ? String(m.price) : '';
  return { id, modality, price };
});
const wanted = rows.filter((r) => (filter ? r.id.toLowerCase().includes(filter.toLowerCase()) : IMAGE_HINT.test(r.id) || /image/i.test(r.modality)));
console.log(`${provider.label}: ${rows.length} models, ${wanted.length} shown${filter ? ` matching "${filter}"` : ' that look like image models'}\n`);
for (const r of wanted) console.log(`${r.id}${r.modality ? `  [${r.modality}]` : ''}${r.price ? `  ${r.price.slice(0, 120)}` : ''}`);
