// Minimal, safe Markdown for chat replies and connector steps: escapes HTML first, then applies
// bold, italics, inline code, links, headings and lists.
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function inline(s: string): string {
	return s
		.replace(/`([^`]+)`/g, '<code>$1</code>')
		.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
		.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>')
		.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
}

export function markdown(src: string): string {
	const lines = esc(src ?? '').split('\n');
	const out: string[] = [];
	let list: 'ul' | 'ol' | null = null;
	const close = () => {
		if (list) out.push(`</${list}>`);
		list = null;
	};
	for (const line of lines) {
		const ul = line.match(/^\s*[-*] (.*)$/);
		const ol = line.match(/^\s*\d+[.)] (.*)$/);
		const h = line.match(/^(#{1,3}) (.*)$/);
		if (ul || ol) {
			const kind = ul ? 'ul' : 'ol';
			if (list !== kind) {
				close();
				out.push(`<${kind}>`);
				list = kind;
			}
			out.push(`<li>${inline((ul ?? ol)![1])}</li>`);
		} else if (h) {
			close();
			out.push(`<h${h[1].length + 2}>${inline(h[2])}</h${h[1].length + 2}>`);
		} else if (line.trim() === '') {
			close();
		} else {
			close();
			out.push(`<p>${inline(line)}</p>`);
		}
	}
	close();
	return out.join('');
}
