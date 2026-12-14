// One local, scripted conversation per sidebar entry. No model, network or device access.
import { BOTS, EXAMPLES, intentOf, speakers, targets, type BotId, type ChatId, type Mode } from './intent';

type Message =
	| { kind: 'user'; text: string }
	| { kind: 'reply'; bot: BotId; text: string; artifact?: boolean }
	| { kind: 'note'; text: string };

type Prompt = { kind: 'approval'; armed: boolean } | { kind: 'lesson'; step: number; hint: boolean };
type Answer = 'approve' | 'deny' | 'done' | 'help' | 'takeover' | 'stop';

const invite = 'Bring a notebook and meet us upstairs at Leaf & Ladder this Saturday at 10. Coffee first, then an hour of quiet writing.';
const opinions = {
	tomo: 'Margin Coffee has a quiet corner in the morning. I’d bring a paper prompt so we can write offline.',
	scout: 'Northside Roasters has long tables and an outlet at every seat. I’d go before the lunch crowd arrives.',
	quill: 'I’d pick Leaf & Ladder. Upstairs is quiet until 2 pm, so we could write for an hour and then trade drafts.'
};
const invitationSteps = [
	'Let’s get the time and place into the first line.',
	'Include the upstairs room so people know where to go.',
	'Let’s add a reminder to bring a notebook, too.',
	invite
];
const collaboration = [
	'Let’s find a quiet table for six on Saturday morning. @Scout, how do the options compare?',
	'Margin Coffee might be too small for six. Leaf & Ladder has 40 seats upstairs and no music before 2 pm.',
	'With that much room, we can spread out. I’d start at 10 and leave the last half hour for sharing drafts.',
	'Let’s meet upstairs at Leaf & Ladder at 10. We’ll write until 11 and share drafts until 11:30.'
];
const invitations = {
	tomo: 'Join us at Leaf & Ladder this Saturday at 10 for a writing session upstairs. Bring a notebook and a pen.',
	scout: 'Meet upstairs at Leaf & Ladder at 10 on Saturday. Look for our table by the window.',
	quill: invite
};

export class Chat {
	readonly id: ChatId;
	draft = $state('');
	mode = $state<Mode>('Roundtable');
	messages = $state<Message[]>([]);
	prompt = $state<Prompt>();
	activity = $state('');
	preview = $state(false);
	#pending: string[] = [];
	#timer?: ReturnType<typeof setTimeout>;

	constructor(id: ChatId) {
		this.id = id;
	}

	get busy() {
		return !!this.activity || !!this.prompt;
	}

	send(text: string) {
		const said = text.trim();
		if (!said || (this.busy && this.id === 'club')) return;
		this.messages.push({ kind: 'user', text: said });
		this.preview = false;
		if (this.busy) this.#pending.push(said);
		else this.#start(said);
	}

	stop() {
		clearTimeout(this.#timer);
		this.#pending = [];
		this.prompt = undefined;
		this.activity = '';
	}

	reset() {
		this.stop();
		this.messages = [];
		this.draft = '';
		this.preview = false;
	}

	#finish() {
		this.activity = '';
		const next = this.#pending.shift();
		if (next) this.#start(next);
	}

	#reply(bot: BotId, text: string, artifact = false) {
		this.messages.push({ kind: 'reply', bot, text, artifact });
		this.preview = artifact;
	}

	#after(activity: string, run: () => void) {
		this.activity = activity;
		this.#timer = setTimeout(run, matchMedia('(prefers-reduced-motion: reduce)').matches ? 180 : 800);
	}

	#start(text: string) {
		const intent = intentOf(this.id, text);
		if (this.id === 'club' && (intent === 'club' || intent === 'invite')) {
			const order = speakers(text, this.mode);
			const together = this.mode === 'Collaborate' && !targets(text).length;
			const answers = intent === 'invite' ? invitations : opinions;
			const steps = intent === 'invite' ? invitationSteps : collaboration;
			const turn = (i: number) => {
				const bot = order[i];
				if (!bot) {
					this.messages.push({ kind: 'note', text: order.length + (order.length === 1 ? ' reply' : ' replies') });
					return this.#finish();
				}
				this.#after(BOTS[bot] + ' is thinking', () => {
					this.#reply(bot, together ? steps[i]! : answers[bot]);
					turn(i + 1);
				});
			};
			turn(0);
			return;
		}
		this.#after(intent === 'cafes' ? 'Reading café reviews' : intent === 'downloads' ? 'Checking Downloads' : 'Thinking', () => {
			this.activity = '';
			switch (intent) {
				case 'downloads':
					this.prompt = { kind: 'approval', armed: false };
					this.#timer = setTimeout(() => {
						if (this.prompt?.kind === 'approval') this.prompt.armed = true;
					}, 700);
					return;
				case 'nightlight':
					this.prompt = { kind: 'lesson', step: 1, hint: false };
					return;
				case 'cafes':
					this.#reply('scout', 'My pick is Leaf & Ladder. It has the fastest Wi-Fi, and there’s no music upstairs before 2 pm.', true);
					break;
				case 'exercise':
					this.#reply('tomo', 'Write about the last place you waited for someone. Spend two minutes on the sounds, two on the people and one on what you hoped would happen.');
					break;
				case 'email':
					this.#reply('quill', 'Subject: Thank you for fixing the heating\n\nHi Sam,\n\nThanks for sending someone so quickly. The flat has been warm all week, and it’s made a real difference.\n\nBest,\nAlex');
					break;
				case 'invite':
					this.#reply('quill', invite);
					break;
				default:
					this.messages.push({ kind: 'note', text: `This demo plays sample conversations only. Try “${EXAMPLES[this.id][0]}” or open Tomo to ask your own question.` });
			}
			this.#finish();
		});
	}

	answer(answer: Answer) {
		const p = this.prompt;
		if (!p) return;
		if (p.kind === 'approval') {
			if (answer === 'approve' && !p.armed) return;
			this.#reply('otto', answer === 'approve' ? 'Moved the three installers to the Recycle Bin.' : 'Left the files where they were.');
		} else if (answer === 'help') {
			p.hint = true;
			return;
		} else if (answer === 'done' && p.step === 1) {
			this.prompt = { kind: 'lesson', step: 2, hint: false };
			return;
		} else {
			this.#reply('otto', answer === 'stop' ? 'Lesson stopped.' : answer === 'takeover' ? 'I switched on Night light for you.' : 'Night light is on.');
		}
		clearTimeout(this.#timer);
		this.prompt = undefined;
		this.#finish();
	}
}
