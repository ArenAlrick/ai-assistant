// Merge ingredient lines like "1 lb chicken breast" across meals.
// Usage: node skills/grocery-list/scripts/merge-ingredients.ts "1 lb chicken" "2 lb chicken" "rice"
export function mergeIngredients(lines: string[]): string[] {
  const totals = new Map<string, { qty: number | null; unit: string; name: string }>();
  for (const raw of lines) {
    const m = raw.trim().match(/^(\d+(?:\.\d+)?)\s*(lb|lbs|oz|g|kg|cup|cups|can|cans|pkg|bag|bags)?\s+(.*)$/i);
    const qty = m ? Number(m[1]) : null;
    const unit = (m?.[2] ?? "").toLowerCase().replace(/s$/, "");
    const name = (m ? m[3] : raw).trim().toLowerCase();
    const key = `${unit}|${name}`;
    const cur = totals.get(key);
    if (cur && cur.qty != null && qty != null) cur.qty += qty;
    else if (!cur) totals.set(key, { qty, unit, name });
  }
  return [...totals.values()].map((t) => (t.qty != null ? `${t.qty}${t.unit ? " " + t.unit : ""} ${t.name}` : t.name));
}

if (import.meta.main) console.log(mergeIngredients(process.argv.slice(2)).join("\n"));
