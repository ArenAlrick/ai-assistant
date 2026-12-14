// Print every setting path, its type, allowed values and default. Keeps reference/examples.md honest.
// Usage: node skills/app-configuration/scripts/list-settings.ts
import { SCHEMA, defaultSettings } from "../../../server/src/settings.ts";

const defaults: any = defaultSettings();
for (const section of SCHEMA) {
  console.log(`\n[${section.id}] ${section.title}`);
  for (const f of section.fields) {
    const def = f.path.split(".").reduce((o: any, k) => o?.[k], defaults);
    const allowed = f.options ? ` (${f.options.map((o) => o.value).join(" | ")})` : f.min != null ? ` (${f.min}-${f.max})` : "";
    console.log(`  ${f.path}: ${f.type}${allowed} = ${JSON.stringify(def)}`);
  }
}
