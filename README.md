# dream-study: Dream, refreshed

One prompt, rendered side by side: the Dream app today next to modern image models through Singular, with wall-clock time and cost for each.

| Column | What it is | Source |
|---|---|---|
| Dream today | A screenshot from the Dream app for the same prompt | Real app, captured by hand (Dream has no public API) |
| Open model via Singular | A current open image model through Singular (`api.impossi.build/v1`) | Real API |
| Frontier model via Singular | A premium model through the same gateway and the same code | Real API |

The preset prompts are the ones older diffusion models fail at: readable text on a sign, hands, and two people with different details.

The client works with any OpenAI-compatible image API. It never streams, so an error such as a 402 for missing credit shows up with its status instead of a request that hangs. W.AI's API (`api.w.ai/v1`) fits the same client, but it has no column: its calls cost W.AI points and there was no way to get any on 2026-12-04. `lanes.json` says how to add it back.

## Run it

Needs Node 20 or later. No npm dependencies.

```bash
cp .env.example .env          # then put your Singular key in .env yourself
npm run models singular       # list Singular's image models, pick ids for lanes.json
npm start                     # http://127.0.0.1:8787
```

Set the two Singular lanes' `model` (and, if you like, `pricePerImageUsd` from the catalog) in `lanes.json`. A lane with no model is skipped and left out of shared snapshots.

### Dream screenshots

Dream has no public API, so the first column is filled by hand for the preset prompts in `presets.json`. For each preset, run the prompt in the Dream app and save:

- `dream/<preset-id>.jpg` (or .png), the output image
- `dream/<preset-id>.json`, for example `{"seconds": 14.2, "style": "Realistic v4", "capturedAt": "2026-12-04", "appVersion": "7.0.9", "note": "free tier"}`. `seconds` can be a range such as `"5-8"`.

The repo already has all three, made on 2026-12-04 with Dream's V4 Models (Realistic v4, 1:1).

### Can Singular take a photo in?

Editing tools (brush and replace, background removal and replacement, erase, expand, upscale) all need an input image. Singular's API docs list only `/v1/images/generations`, so this checks the OpenAI-style edits route directly:

```bash
npm run probe-edits -- <edit model id> path/to/photo.png "Replace the background with a sunny beach"
```

It prints the HTTP status and, if the route works, saves the edited image under `out/`.

### Share a static copy

```bash
npm run snapshot                          # latest finished run per preset
npm run snapshot <runId>                  # or pick runs
npm run snapshot -- --notes notes.json    # add a summary and a note per prompt
```

This writes `out/snapshot/` (HTML and images, no keys) that can be hosted anywhere. A notes file looks like `{"summary": "...", "notes": {"shop-sign": "..."}}`.

## Tests

```bash
npm test
```

Covers the image client (base64 and URL responses, a 402 for missing credit, a provider that never answers), model listing, the edits probe, and end-to-end runs against a mock Singular: presets with a Dream screenshot, custom prompts, an unset model, a provider error, and the run history.
