// Top-level tabs. Order matters: Chat is home.
export const TABS = [
	{ href: '/', label: 'Chat' },
	{ href: '/today', label: 'Today' },
	{ href: '/plans', label: 'Plans' },
	{ href: '/meals', label: 'Meals' },
	{ href: '/lists', label: 'Lists' },
	{ href: '/calendar', label: 'Calendar' },
	{ href: '/memory', label: 'Memory' },
	{ href: '/skills', label: 'Skills' },
	{ href: '/agents', label: 'Agents' },
	{ href: '/settings', label: 'Settings' }
] as const;

// Shown in the iPhone bottom bar; the rest live under "More".
export const MOBILE_TABS = ['Chat', 'Today', 'Meals', 'Plans'];
