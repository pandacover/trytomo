import type { MODES } from '../content';

export const BOTS = { tomo: 'Tomo', scout: 'Scout', otto: 'Otto', quill: 'Quill' };
export const CHATS = { club: 'Writing club', ...BOTS };
export type BotId = keyof typeof BOTS;
export type ChatId = keyof typeof CHATS;
export type Mode = keyof typeof MODES;
export const MEMBERS = ['tomo', 'scout', 'quill'] as const;
type Member = (typeof MEMBERS)[number];

export const EXAMPLES = {
	club: ['Which café should our writing club meet at?', '@Quill Write the invitation'],
	tomo: ['Suggest a five-minute writing exercise'],
	scout: ['Find three quiet cafés with good Wi-Fi'],
	otto: ['Show me how to turn on Night light', 'Delete old installers from Downloads'],
	quill: ['Draft a thank-you email to my landlord', 'Write the club invitation']
};

// Only leading mentions address members. A mention overrides the mode for this turn.
export function targets(raw: string): Member[] {
	const result = new Set<Member>();
	let rest = raw.trimStart();
	while (rest.startsWith('@')) {
		const name = /^@(\w+)\b[,\s:]*/.exec(rest);
		const member = MEMBERS.find((id) => id === name?.[1]?.toLowerCase());
		if (!name || !member) break;
		result.add(member);
		rest = rest.slice(name[0].length);
	}
	return [...result];
}

export function speakers(raw: string, mode: Mode): Member[] {
	const addressed = targets(raw);
	if (addressed.length) return addressed;
	if (mode === 'Direct') return ['tomo'];
	if (mode === 'Collaborate') return [...MEMBERS, 'tomo'];
	return [...MEMBERS];
}

// A suggestion never silently switches the selected chat or grants a bot a tool.
export function intentOf(chat: ChatId, text: string) {
	if (chat === 'club') {
		if (text.trimStart().startsWith('@') && !targets(text).length) return 'freeform';
		if (/invit/i.test(text)) return 'invite';
		if (/caf[eé]|coffee shop|meet/i.test(text)) return 'club';
	}
	if (chat === 'scout' && /caf[eé]|coffee shop/i.test(text)) return 'cafes';
	if (chat === 'otto') {
		if (/night ?light/i.test(text)) return 'nightlight';
		if (/installer|downloads\b/i.test(text)) return 'downloads';
	}
	if (chat === 'quill') {
		if (/invit/i.test(text)) return 'invite';
		if (/thank[- ]?you|landlord/i.test(text)) return 'email';
	}
	if (chat === 'tomo' && /writing (exercise|prompt)/i.test(text)) return 'exercise';
	return 'freeform';
}
