// Check a sentence the way the app does before saving or sending it: does it hold a secret that
// would be blocked, and would it be saved as a private memory?
// Usage: node skills/about-you/scripts/privacy-check.ts "<subject>" "<sentence>"
import { autoPrivate, findSecrets, scrubSecrets } from "../../../server/src/privacy.ts";

const [subject = "", text = ""] = process.argv.slice(2);
if (!text) {
  console.log('Usage: node skills/about-you/scripts/privacy-check.ts "<subject>" "<sentence>"');
  process.exit(2);
}
const secrets = findSecrets(text);
console.log(secrets.length ? `Blocked from memory: has ${secrets.map((s) => s.label).join(", ")}` : "No secrets found.");
if (secrets.length) console.log(`Sent to the AI as: ${scrubSecrets(text).text}`);
console.log(autoPrivate(subject, text) ? "Would be saved as PRIVATE." : "Would be saved as a normal memory.");
