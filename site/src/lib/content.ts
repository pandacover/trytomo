// Shared by the page, SoftwareApplication and FAQ metadata, and /llms.txt.
import { REPO } from './releases.js';

export const NAME = 'Tomo';
export const SUMMARY =
	'Tomo is a free, open-source desktop app for Windows and macOS. Chat with individual AI bots or bring them together in a group. Sign in with ChatGPT or use an OpenAI API key.';
export const DESCRIPTION =
	'Chat with one bot or a group, compare answers and get help in your apps. Tomo runs on Windows and Mac with your ChatGPT sign-in or OpenAI API key.';
export const PLATFORMS = 'Windows and macOS on Apple silicon';
export const MODELS = 'Tomo lists the chat models available through your ChatGPT account or OpenAI API key. Choose a model and reasoning effort beside the message box, or set defaults for each bot.';
export const LICENSE_URL = `${REPO}/blob/main/LICENSE`;

export const FEATURES = [
	{ icon: 'git-branch', title: 'Conversation branches', text: 'Edit a message or regenerate a reply. You can still go back to the original.' },
	{ icon: 'brain', title: 'Personal and group memory', text: 'Restore earlier versions of saved facts. Choose which ones to share with each group.' },
	{ icon: 'paperclip', title: 'Files, audio and video', text: 'Attach images, PDFs, text or code up to 25 MB each, audio up to 100 MB and video up to 1 GB.' },
	{ icon: 'plug', title: 'Connected tools', text: 'Add MCP servers in Settings → Connections. Choose which bots can use them and which tools need approval.' },
	{ icon: 'clock', title: 'Schedules and watches', text: 'Schedule a recurring task or have Tomo watch a page for a change while the app is running.' },
	{ icon: 'book', title: 'Reusable skills', text: 'Record a task or turn a group discussion into steps you can review, edit and use again.' },
	{ icon: 'film', title: 'DaVinci Resolve templates', text: 'Customize experimental skills for editing, color and delivery. Try them on a test project first.' },
	{ icon: 'palette', title: 'A view for day and night', text: 'Pick a forest, coast, meadow or alpine lake. Each scene changes with the light and dark themes.' }
];

export const MODES = {
	Direct: 'The lead answers by default. Start with @ to ask specific members.',
	Roundtable: 'Each member answers independently, without seeing the other replies from this round.',
	Collaborate: 'Members take turns, read each other’s ideas and work toward a decision.'
};

export const HIGHLIGHTS = [
	'Each bot has its own conversation, draft, instructions, model and tools.',
	'Group chats bring 2–12 bots together with roles, shared skills and discussion limits.',
	...Object.entries(MODES).map(([mode, text]) => `${mode} — ${text}`),
	'Pair a phone or another computer to keep chats and approvals in sync while the desktop app runs.',
	'Watch a bot browse in the built-in browser and open HTML artifacts beside the chat.',
	'Choose Auto, Show me or Do it for computer use, with permissions for each bot.',
	'Dictate messages with OpenAI or ElevenLabs.',
	...FEATURES.map((f) => `${f.title} — ${f.text}`)
];

export const FAQ = [
	{ q: 'What is Tomo?', a: SUMMARY },
	{
		q: 'What does it cost?',
		a: 'Tomo is free under the MIT license. Your ChatGPT plan or OpenAI API usage may cost money. Tomo shows cost estimates when it has pricing for the model. ElevenLabs requires its own key.'
	},
	{ q: 'Which models can I use?', a: MODELS },
	{
		q: 'Can I work with just one bot?',
		a: 'Yes. Select a bot in the sidebar to open its chat and draft. Start a new topic with Ctrl+N. Your primary bot can also delegate work to another bot and bring the report back to you.'
	},
	{
		q: 'What can bots see in a group?',
		a: 'Members get recent messages from the current topic, files on the question or quoted message, group notes and the personal facts you choose to share. Your private chats stay separate. Open the group name to manage members, memory, skills and activity.'
	},
	{
		q: 'How do I limit a discussion?',
		a: 'In Edit group → Discussion limits, set a time limit and an optional budget. Collaborate also has a turn limit. Tomo checks cost after each reply, so the last reply can take you over budget. Stop ends active and queued replies.'
	},
	{
		q: 'Who controls my computer?',
		a: 'Enable Computer for a bot in Settings → Bots. Set rules for viewing the screen, using apps, running commands and changing files. You can allow, block or require approval. In a group, choose one operator from + for that request. You must approve a handoff. Stop ends the reply.'
	},
	{
		q: 'Can I use Tomo on my phone?',
		a: 'Yes. Keep the desktop app running. In Settings → Devices, choose Tailscale, a Cloudflare tunnel, the same Wi-Fi or your own address. Scan the QR code or enter the pairing code in a browser. Same Wi-Fi uses unencrypted HTTP and disables voice input. New code signs out all paired devices.'
	},
	{
		q: 'Where does my data go?',
		a: 'Tomo stores chats, branches and memory in SQLite on your computer and encrypts saved keys with the OS keychain. It sends prompts and relevant context to your model provider. Voice goes to the selected transcription service. Video transcripts use ElevenLabs.'
	},
	{
		q: 'Which computers can I install it on?',
		a: 'Installers are available for Windows and for Macs with Apple silicon. Tomo checks for updates automatically. The Mac app isn’t notarized yet. On first open, choose Open Anyway in Privacy & Security.'
	}
];
