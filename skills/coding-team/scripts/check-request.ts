// Checks a coding job request before it's handed to the team (see reference/writing-a-request.md).
// Usage: node skills/coding-team/scripts/check-request.ts "<request text>"   (or pipe it on stdin)
import { readFileSync } from "node:fs";

export function checkRequest(text: string): string[] {
  const problems: string[] = [];
  const t = text.trim();
  if (t.length < 60) problems.push("Too short: say what done looks like.");
  if (!/done when\s*:?\s*\n\s*[-*\d]/i.test(t)) problems.push('Add a "Done when:" list with at least one thing the user could see or try.');
  if (/\b(sk-[a-z0-9-]{10,}|ghp_[A-Za-z0-9]{20,}|github_pat_\w{20,}|AKIA[0-9A-Z]{16})/i.test(t) || /\bpassword\s*[:=]\s*\S+/i.test(t)) {
    problems.push("Remove the secret (API key, token or password). The team never needs one in the request.");
  }
  const vague = t.match(/\b(etc\.?|and so on|make it better|fix everything|improve it)\b/i);
  if (vague) problems.push(`"${vague[0]}" hides the goal: list the actual things instead.`);
  return problems;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const text = process.argv[2] ?? readFileSync(0, "utf8");
  const problems = checkRequest(text);
  console.log(problems.length ? problems.map((p) => `- ${p}`).join("\n") : "Looks good.");
  process.exitCode = problems.length ? 1 : 0;
}
