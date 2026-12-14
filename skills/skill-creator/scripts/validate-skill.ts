// Validate a skill folder's structure.
// Usage: node skills/skill-creator/scripts/validate-skill.ts skills/<name> [more...]
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";

export function validateSkill(dir: string): string[] {
  const errors: string[] = [];
  const md = join(dir, "SKILL.md");
  if (!existsSync(md)) return [`${dir}: missing SKILL.md`];
  const text = readFileSync(md, "utf8");
  const fm = text.match(/^---\n([\s\S]*?)\n---\n/);
  if (!fm) errors.push("SKILL.md must start with --- frontmatter ---");
  const name = fm?.[1].match(/^name:\s*(.+)$/m)?.[1].trim();
  const description = fm?.[1].match(/^description:\s*(.+)$/m)?.[1].trim();
  if (!name) errors.push("frontmatter needs name");
  else {
    if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(name)) errors.push(`name "${name}" must be lowercase-with-dashes`);
    if (name !== basename(dir)) errors.push(`name "${name}" must match folder "${basename(dir)}"`);
  }
  if (!description) errors.push("frontmatter needs description");
  else {
    if (description.length < 40) errors.push("description is too short to trigger reliably (40+ characters)");
    if (description.length > 400) errors.push("description is over 400 characters");
    if (!/\buse (for|when|it)\b/i.test(description)) errors.push('description should say when to use it ("Use when ..." or "Use for ...")');
  }
  const lines = text.split("\n").length;
  if (lines > 120) errors.push(`SKILL.md is ${lines} lines; move detail into reference/ (limit 120)`);
  if (!existsSync(join(dir, "gotchas.md"))) errors.push("missing gotchas.md");
  // Every file SKILL.md points to must exist.
  for (const m of text.matchAll(/`((?:reference|scripts)\/[\w./-]+)`/g)) {
    if (!existsSync(join(dir, m[1]))) errors.push(`SKILL.md mentions ${m[1]}, which doesn't exist`);
  }
  for (const sub of ["reference", "scripts"]) {
    if (existsSync(join(dir, sub)) && readdirSync(join(dir, sub)).length === 0) errors.push(`${sub}/ is empty; remove it or add files`);
  }
  return errors;
}

if (import.meta.main) {
  let failed = false;
  for (const dir of process.argv.slice(2)) {
    const errs = validateSkill(dir);
    if (errs.length) {
      failed = true;
      console.log(`✗ ${dir}\n  - ${errs.join("\n  - ")}`);
    } else console.log(`✓ ${dir}`);
  }
  process.exit(failed ? 1 : 0);
}
