// Check that every tab the guide mentions exists in the web app's navigation.
// Usage: node skills/how-to-use/scripts/check-links.ts
import { readFileSync } from "node:fs";
const guide = readFileSync(new URL("../reference/guide.md", import.meta.url), "utf8");
const nav = readFileSync(new URL("../../../web/src/lib/nav.ts", import.meta.url), "utf8");
const tabs = [...guide.matchAll(/^## (\w+)/gm)].map((m) => m[1]).filter((t) => !["Top", "Starting", "Spaces"].includes(t)); // Spaces has its own sidebar section
const missing = tabs.filter((t) => !nav.includes(`'${t}'`));
console.log(missing.length ? `Missing from nav: ${missing.join(", ")}` : "Guide and navigation match.");
process.exit(missing.length ? 1 : 0);
