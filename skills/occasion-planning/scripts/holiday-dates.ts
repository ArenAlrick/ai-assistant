// Print the next date of every holiday the assistant tracks.
// Usage: node skills/occasion-planning/scripts/holiday-dates.ts [year]
import { HOLIDAYS } from "../../../server/src/holidays.ts";
import { ymdStr } from "../../../server/src/time.ts";

const year = Number(process.argv[2] ?? new Date().getFullYear());
for (const h of HOLIDAYS) console.log(`${ymdStr(h.date(year))}  ${h.name}${h.couples ? "  (couples)" : ""}`);
