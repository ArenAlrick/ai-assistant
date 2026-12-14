// US holiday rules. Dates are computed every year, never stored.
import { type Ymd, addDays, weekday } from "./time.ts";

export type Holiday = {
  key: string;
  name: string;
  couples: boolean;     // couples' holiday: plan something with your partner
  kidsFocus: boolean;   // big for the kids (costumes, baskets, gifts)
  date: (year: number) => Ymd;
  planningHint: string; // what the first reminder should push toward
};

/** n-th weekday of a month (weekday 0 = Sunday); n = -1 means the last one. */
export function nthWeekday(year: number, month: number, wd: number, n: number): Ymd {
  if (n > 0) {
    const first: Ymd = { y: year, m: month, d: 1 };
    const offset = (wd - weekday(first) + 7) % 7;
    return addDays(first, offset + 7 * (n - 1));
  }
  const last = addDays({ y: month === 12 ? year + 1 : year, m: month === 12 ? 1 : month + 1, d: 1 }, -1);
  return addDays(last, -((weekday(last) - wd + 7) % 7));
}

/** Western (Gregorian) Easter, anonymous Gregorian algorithm. */
export function easter(year: number): Ymd {
  const a = year % 19, b = Math.floor(year / 100), c = year % 100, d = Math.floor(b / 4), e = b % 4;
  const f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1;
  return { y: year, m: month, d: day };
}

const fixed = (m: number, d: number) => (y: number): Ymd => ({ y, m, d });

export const HOLIDAYS: Holiday[] = [
  { key: "new_years_day", name: "New Year's Day", couples: false, kidsFocus: false, date: fixed(1, 1), planningHint: "New Year's Eve plans: sitter, party, or a night in?" },
  { key: "valentines_day", name: "Valentine's Day", couples: true, kidsFocus: false, date: fixed(2, 14), planningHint: "dinner reservation, sitter, gift and card for your partner, small valentines for the kids" },
  { key: "easter", name: "Easter", couples: false, kidsFocus: true, date: easter, planningHint: "baskets, egg hunt, family plans" },
  { key: "mothers_day", name: "Mother's Day", couples: false, kidsFocus: false, date: (y) => nthWeekday(y, 5, 0, 2), planningHint: "something from you and the kids for their mom, plus your own mom" },
  { key: "memorial_day", name: "Memorial Day", couples: false, kidsFocus: false, date: (y) => nthWeekday(y, 5, 1, -1), planningHint: "long weekend plans or a cookout" },
  { key: "fathers_day", name: "Father's Day", couples: false, kidsFocus: false, date: (y) => nthWeekday(y, 6, 0, 3), planningHint: "plans for your dad, and anything you'd like" },
  { key: "independence_day", name: "Independence Day", couples: false, kidsFocus: true, date: fixed(7, 4), planningHint: "fireworks, cookout, where to watch" },
  { key: "labor_day", name: "Labor Day", couples: false, kidsFocus: false, date: (y) => nthWeekday(y, 9, 1, 1), planningHint: "end-of-summer weekend plans" },
  { key: "sweetest_day", name: "Sweetest Day", couples: true, kidsFocus: false, date: (y) => nthWeekday(y, 10, 6, 3), planningHint: "a date with your partner: sitter, plans, small gift" },
  { key: "halloween", name: "Halloween", couples: false, kidsFocus: true, date: fixed(10, 31), planningHint: "costumes for the kids, candy, trick-or-treat plans" },
  { key: "thanksgiving", name: "Thanksgiving", couples: false, kidsFocus: false, date: (y) => nthWeekday(y, 11, 4, 4), planningHint: "hosting or traveling, menu, who's coming" },
  { key: "christmas", name: "Christmas", couples: false, kidsFocus: true, date: fixed(12, 25), planningHint: "gift lists for your partner and the kids, budget, travel and family plans" },
];

export const holidayByKey = (key: string) => HOLIDAYS.find((h) => h.key === key);
