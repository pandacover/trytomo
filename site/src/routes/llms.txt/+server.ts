// /llms.txt (llmstxt.org): the page's facts as plain Markdown for language models and AI answer
// engines, from the same text the page shows (lib/content.ts). The latest release is read at build.
import { FAQ, HIGHLIGHTS, LICENSE_URL, MODELS, NAME, PLATFORMS, SUMMARY } from '#lib/content.js';
import { RELEASES, REPO } from '#lib/releases.js';
import { release } from '#lib/server/release.js';
import { absolute } from '#lib/site.js';
import type { RequestHandler } from './$types';

export const prerender = true;

export const GET: RequestHandler = async ({ fetch }) => {
	const d = await release(fetch);
	const home = absolute();
	const lines = [
		`# ${NAME}`,
		'',
		`> ${SUMMARY}`,
		'',
		'## Facts',
		'',
		`- Platforms: ${PLATFORMS}.`,
		`- Tomo is free and open source under the MIT license (${LICENSE_URL}).`,
		`- ${MODELS}`,
		'- Built with Electron, Svelte and Effect. Tomo uses the OpenAI Responses API.',
		d.version ? `- Latest version: ${d.version}.` : null,
		'',
		'## Features',
		'',
		...HIGHLIGHTS.map((h) => `- ${h}`),
		'',
		'## Questions',
		'',
		...FAQ.flatMap((f) => [`### ${f.q}`, '', f.a, '']),
		'## Links',
		'',
		home ? `- [Website](${home})` : null,
		`- [Download for Windows](${d.windows})`,
		`- [Download for Mac (Apple silicon)](${d.mac})`,
		`- [All releases](${RELEASES})`,
		`- [Source code](${REPO})`,
		''
	];
	return new Response(lines.filter((l) => l !== null).join('\n'), { headers: { 'content-type': 'text/plain; charset=utf-8' } });
};
