// Puts together the folder that gets packaged (desktop/app): the built service, the built UI, the
// skills, and this desktop shell, with a package.json listing only what the service needs at run time.
// Run `npm run build` in the repo root first (the desktop scripts do).
//
//   node stage.mjs            uses the version in the root package.json
//   APP_VERSION=0.2.15 node stage.mjs   (GitHub sets this for each release)
import { stripTypeScriptTypes } from 'node:module';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const out = join(here, 'app');
const read = (p) => JSON.parse(readFileSync(p, 'utf8'));

for (const need of ['server/dist/main.js', 'web/build/index.html']) {
	if (!existsSync(join(root, need))) throw new Error(`${need} is missing. Run "npm run build" in the repo root first.`);
}

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
cpSync(join(root, 'server', 'dist'), join(out, 'server', 'dist'), { recursive: true });
cpSync(join(root, 'web', 'build'), join(out, 'web', 'build'), { recursive: true });
cpSync(join(root, 'skills'), join(out, 'skills'), { recursive: true });

// The desktop shell: TypeScript types stripped, and its import of the service's config pointed at the built copy.
const main = stripTypeScriptTypes(readFileSync(join(here, 'main.ts'), 'utf8'), { mode: 'strip' })
	.replace(/(["'])\.\.\/server\/src\/([^"']+)\.ts\1/g, '$1../server/dist/$2.js$1');
mkdirSync(join(out, 'desktop'), { recursive: true });
writeFileSync(join(out, 'desktop', 'main.js'), main);

// Icon for the installers.
mkdirSync(join(here, 'build'), { recursive: true });
cpSync(join(root, 'web', 'static', 'icon-512.png'), join(here, 'build', 'icon.png'));

const rootPkg = read(join(root, 'package.json'));
const serverPkg = read(join(root, 'server', 'package.json'));
const desktopPkg = read(join(here, 'package.json'));
const version = process.env.APP_VERSION || rootPkg.version;
writeFileSync(join(out, 'package.json'), JSON.stringify({
	name: 'ai-assistant',
	productName: 'AI Assistant',
	desktopName: 'ai-assistant.desktop', // links the open window to the app-menu entry on Linux
	version,
	description: 'A personal, always-on AI assistant',
	author: { name: 'ArenAlrick', email: 'ArenAlrick@users.noreply.github.com' },
	homepage: 'https://github.com/ArenAlrick/ai-assistant',
	license: 'UNLICENSED',
	type: 'module',
	main: 'desktop/main.js',
	dependencies: { ...serverPkg.dependencies, 'electron-updater': desktopPkg.devDependencies['electron-updater'] }
}, null, 2) + '\n');
console.log(`Staged version ${version} in desktop/app`);
