/// <reference types="bun" />
import { expect, test } from 'bun:test';
import { EXAMPLES, intentOf, speakers, targets, type ChatId } from './intent';

test('every example runs in its own chat', () => {
	for (const chat of Object.keys(EXAMPLES) as ChatId[]) {
		for (const text of EXAMPLES[chat]) expect(intentOf(chat, text)).not.toBe('freeform');
	}
	expect(intentOf('scout', 'coffee shops near me')).toBe('cafes');
	expect(intentOf('otto', 'turn on nightlight')).toBe('nightlight');
	expect(intentOf('quill', 'delete my downloads')).toBe('freeform');
	expect(intentOf('club', 'delete my downloads')).toBe('freeform');
});

test('Direct uses the lead, Roundtable asks each once, Collaborate returns to the lead', () => {
	expect(speakers('Ask @Scout', 'Direct')).toEqual(['tomo']);
	expect(speakers('Where?', 'Roundtable')).toEqual(['tomo', 'scout', 'quill']);
	expect(speakers('Where?', 'Collaborate')).toEqual(['tomo', 'scout', 'quill', 'tomo']);
});

test('leading mentions override the mode for one question and only name members', () => {
	expect(speakers(' @Quill, @scout @Quill what about @Tomo?', 'Collaborate')).toEqual(['quill', 'scout']);
	expect(speakers('@Scout help', 'Roundtable')).toEqual(['scout']);
	expect(targets('@Otto help')).toEqual([]);
	expect(intentOf('club', '@Otto pick a café')).toBe('freeform');
	expect(targets('@Scoutmaster')).toEqual([]);
});
