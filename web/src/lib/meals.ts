// Types and helpers for the Meals tab.
export type Audience = 'adults' | 'kids';
export type Day = {
	date: string;
	meal: string;
	notes?: string;
	isNew?: boolean;
	ingredients?: string[];
	skip?: 'out' | 'leftovers' | 'skip';
	quick?: boolean;
	fixed?: boolean;
	changed?: boolean;
	feedback?: 'liked' | 'okay' | 'refused';
};
export type Plan = { weekStart: string; audience: Audience; status: string; days: Day[] };
export type Week = {
	weekStart: string;
	status: 'draft' | 'approved';
	adults: Plan | null;
	kids: Plan | null;
	prep: string[];
	approvedAt: string | null;
	groceryReviewed: boolean;
	groceryPending: { add: number; remove: number } | null;
};
export type Overview = {
	target: string;
	current: string;
	weeks: Week[];
	feedbackDue: { weekStart: string; date: string; meal: string }[];
	prefsStarted: boolean;
	skylight: boolean;
};
export type Undo = { audience: Audience; day: Day | null }[];
export type NightResult = { week: Week; undo: Undo; published?: { skylight?: { sent?: number; skipped?: string; error?: string; recipesAdded?: string[]; recipeProblem?: string }; email?: EmailResult } };
/** What happened to the plan's email (Google connector). */
export type EmailResult = { sent?: boolean; to?: string; skipped?: string; error?: string };

export const SKIP_LABEL: Record<string, string> = { out: 'Eating out', leftovers: 'Leftovers', skip: 'No dinner planned' };

export const fmtDay = (d: string) => new Date(d + 'T12:00').toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
export const weekdayName = (d: string) => new Date(d + 'T12:00').toLocaleDateString(undefined, { weekday: 'long' });
export const same = (a?: string, b?: string) => !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase();

/** One line about what happened on Skylight after a change, or ''. */
export function skylightNote(p: NightResult['published']): string {
	const sk = p?.skylight;
	if (!sk) return emailNote(p?.email);
	if (sk.error) return ` Skylight didn't get it: ${sk.error}`;
	if (sk.sent !== undefined) {
		const r = sk.recipesAdded?.length ? ` Added ${sk.recipesAdded.length === 1 ? 'a recipe' : `${sk.recipesAdded.length} recipes`} to Skylight: ${sk.recipesAdded.join(', ')}.` : '';
		return ` Skylight updated.${r}${sk.recipeProblem ? ' ' + sk.recipeProblem : ''}${emailNote(p?.email)}`;
	}
	return emailNote(p?.email);
}

/** A sentence about the plan's email, only when one was sent or failed. */
export function emailNote(e: EmailResult | undefined): string {
	if (e?.sent) return ` Emailed the plan and grocery list to ${e.to}.`;
	if (e?.error) return ` The email didn't go out: ${e.error}`;
	return '';
}
