# Tomo's website

Tomo's product page: one static page built with SvelteKit (adapter-static), Svelte 5, TypeScript, Tailwind 4 and shadcn-svelte. It uses the app's own palette, fonts and controls (`src/routes/layout.css` mirrors `src/renderer/src/app.css`). The shadcn components in `src/lib/components/ui` are restyled to match: solid and hairline pills, the segmented control with a glass thumb, and cards with hairline rings.

```bash
cd site
bun install
bun run dev      # http://localhost:5173
bun run check    # svelte-check
bun run test     # unit tests
SITE_URL=https://your.domain GITHUB_TOKEN=… bun run build    # static site in build/
```

## Building for publishing

- **`SITE_URL`** is the address the site is published at, such as `https://tomo.example` or `https://pandacover.github.io/trytomo` (a path becomes the base path). The canonical link, the social card image, the URLs in the structured data, the sitemap and the `Sitemap:` line in robots.txt are absolute, so they need it. Without it the build still works and leaves them out, with a warning.
- **`GITHUB_TOKEN`** (optional, CI has one) authenticates the build's single call to GitHub's releases API. Without a token, GitHub allows 60 calls an hour per address, and a build that hits the limit links the releases page instead of the installers.
- The page makes no requests of its own to GitHub. **Rebuild after each release** so the buttons, the version and the structured data point at the new installers. Older installer links keep working until then.

## What it does

- **Theme.** Light, Dark or System, as in the app’s Appearance settings. The choice is kept in `localStorage` and applied before the first paint (`src/app.html`). Each screenshot has a light and a dark version, and only the one for the current theme shows.
- **The interactive demo** (`src/lib/demo`) keeps a separate conversation and draft for each example bot and the Writing club group. Switch between Direct, Roundtable and Collaborate or start a message with @ to address a group member. Scout makes a comparison card, Otto demonstrates approvals and lessons, and Quill drafts an email. The scripts run entirely on the page.
- **Downloads.** The latest release is read at build time (`src/lib/server/release.ts`). The buttons link its Windows setup and Apple silicon DMG, and fall back to the releases page.

## Search and AI answer engines

The page is prerendered, so crawlers that don't run scripts (most AI crawlers) get all of it. The following outputs share product facts and answers from `src/lib/content.ts`.

- the visible page, including the Questions section;
- the JSON-LD in the page's head: a `SoftwareApplication` with its version, downloads, price, license and features, and a `FAQPage`;
- `/llms.txt`, the same facts as Markdown for language models ([llmstxt.org](https://llmstxt.org)).

`/robots.txt` allows everyone and names the main search and AI crawlers. `/sitemap.xml` lists the page. The head has a description, a canonical link, and Open Graph and Twitter cards with `static/og.png`, which `capture/og.mjs` renders. When a fact about the app changes, edit `content.ts`.

## Checks

Run these from the repo root after a build. The page checks and captures use `playwright-core` with its Chromium build. Set `TOMO_BROWSER` to use another Chromium executable. Lighthouse uses Chrome. `serve.sh` restarts the preview server, because `vite preview` keeps the old HTML after a rebuild.

```bash
sh site/checks/serve.sh site
node site/checks/site-check.mjs <playwright-core dir> http://localhost:4317/ <outDir>   # both themes, desktop and phone
node site/checks/demo-check.mjs <playwright-core dir> http://localhost:4317/ <outDir>   # every path of the hero demo
sh site/checks/lh.sh http://localhost:4317/ <outDir> <label>                           # Lighthouse, mobile and desktop
```

## Screenshots

The capture script runs the built app in a hidden window with a temporary profile, scripted replies, a fake computer and a local café guide. It pairs a phone-sized browser over loopback for the mobile screenshot. The light capture also exports the app’s avatar SVGs. Run these commands from the repo root.

```bash
bun run build
node site/capture/shots.mjs <playwright-core dir> <outDir> light
node site/capture/shots.mjs <playwright-core dir> <outDir> dark
python site/capture/crop.py <outDir> site/static/shots     # needs Pillow; also writes the -sm halves
node site/capture/og.mjs <playwright-core dir>              # the social card, static/og.png
```

`site-query.ts` holds the scripted conversations. `crop.py` lists each image's source capture and crop box.
