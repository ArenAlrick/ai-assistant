// Print the Sunday-to-Saturday dates of the coming week (or the week containing a date).
// Usage: node skills/meal-planning/scripts/week-dates.ts [YYYY-MM-DD]
import { addDays, parseYmd, weekday, ymdStr, formatDay } from "../../../server/src/time.ts";

const start = process.argv[2] ? parseYmd(process.argv[2]) : addDays(parseYmd(new Date().toISOString().slice(0, 10)), 1);
const sunday = addDays(start, (7 - weekday(start)) % 7);
for (let i = 0; i < 7; i++) {
  const d = addDays(sunday, i);
  console.log(`${ymdStr(d)}  ${formatDay(d)}`);
}
