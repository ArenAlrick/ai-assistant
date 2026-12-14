// Skills are folders under skills/: SKILL.md (frontmatter: name, description) plus reference files,
// scripts and gotchas. Only names and descriptions go into every request; the assistant reads a full
// SKILL.md (and any file it points to) when a task needs it.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, normalize, relative } from "node:path";

export type SkillInfo = { name: string; description: string; dir: string; files: string[] };

function frontmatter(text: string): Record<string, string> {
  const m = text.match(/^---\n([\s\S]*?)\n---/);
  if (!m) return {};
  return Object.fromEntries(m[1].split("\n").map((l) => l.match(/^(\w[\w-]*):\s*(.*)$/)).filter(Boolean).map((x) => [x![1], x![2].replace(/^["']|["']$/g, "")]));
}

function walk(dir: string, base = dir): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? walk(p, base) : [relative(base, p)];
  });
}

export class Skills {
  private dir: string;
  constructor(dir: string) {
    this.dir = dir;
  }
  list(): SkillInfo[] {
    if (!existsSync(this.dir)) return [];
    return readdirSync(this.dir)
      .filter((d) => existsSync(join(this.dir, d, "SKILL.md")))
      .map((d) => {
        const fm = frontmatter(readFileSync(join(this.dir, d, "SKILL.md"), "utf8"));
        return { name: fm.name ?? d, description: fm.description ?? "", dir: d, files: walk(join(this.dir, d)).sort() };
      });
  }
  /** Read SKILL.md or another file inside a skill folder (no path escapes). */
  read(name: string, file = "SKILL.md"): string {
    const skill = this.list().find((s) => s.name === name || s.dir === name);
    if (!skill) throw new Error(`No skill named ${name}. Available: ${this.list().map((s) => s.name).join(", ")}`);
    const root = join(this.dir, skill.dir);
    const p = normalize(join(root, file));
    if (!p.startsWith(root)) throw new Error("File must be inside the skill folder");
    if (!existsSync(p)) throw new Error(`${file} not found in ${skill.name}. Files: ${skill.files.join(", ")}`);
    return readFileSync(p, "utf8");
  }
  index(): string {
    return this.list().map((s) => `- ${s.name}: ${s.description}`).join("\n");
  }
}
