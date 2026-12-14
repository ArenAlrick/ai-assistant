// Strips TypeScript types from server/src into server/dist (plain JS) so the always-on service
// doesn't load the TypeScript stripper at runtime. That saves ~50 MB of idle memory.
import { stripTypeScriptTypes } from 'node:module';
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = join(root, 'server', 'src');
const out = join(root, 'server', 'dist');
rmSync(out, { recursive: true, force: true });

function walk(dir) {
	for (const f of readdirSync(dir)) {
		const p = join(dir, f);
		if (statSync(p).isDirectory()) walk(p);
		else if (p.endsWith('.ts')) {
			const js = stripTypeScriptTypes(readFileSync(p, 'utf8'), { mode: 'strip' })
				.replace(/(from\s+["'][^"']+)\.ts(["'])/g, '$1.js$2')
				.replace(/(import\(["'][^"']+)\.ts(["']\))/g, '$1.js$2');
			const dest = join(out, relative(src, p)).replace(/\.ts$/, '.js');
			mkdirSync(dirname(dest), { recursive: true });
			writeFileSync(dest, js);
		}
	}
}
walk(src);
writeFileSync(join(out, 'package.json'), JSON.stringify({ type: 'module' }));
console.log(`Built server to ${relative(root, out)}`);
