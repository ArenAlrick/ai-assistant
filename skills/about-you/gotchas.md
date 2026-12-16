# Gotchas

- **One or two questions per message.** A wall of ten questions gets short, lazy answers. Ask,
  listen, follow up, then move on.
- **Don't re-ask what's known.** Birthdays and family names come from the profile (the Family
  part of the system prompt) and food preferences come from the meal interview. Confirm them in
  one line instead of asking again.
- **Kids change fast.** Save ages as birth years or "in 3rd grade (2026-27 school year)", not
  "is 8", so the memory doesn't go stale.
- **One fact per memory.** "Sam plays soccer on Saturdays and likes dinosaurs" is two memories.
  Duplicates are merged automatically, but mixed facts can't be edited cleanly.
- **Subjects are first names or topics.** Use "Sam", not "son" or "my son"; use "work", "home",
  "car", "goals", "hobbies" for the rest. The Memory tab groups by subject.
- **Money and health are forms.** Even if the user asks to do them in chat, point to the Memory
  tab's "Get to know me" card: those answers never pass through the AI there. If they insist,
  it's their call: save with `private: true` and no numbers that identify accounts.
- **`[removed …]` in a message** means the app took a secret out before you saw it. Don't ask
  for it again and don't guess it.
- **Mark sections done.** Forgetting `update_interview` leaves the card saying "to do" and the
  user gets asked again.
- **Questions live in two places:** chat sections in `reference/questions.md`; Money and Health
  form questions in `server/src/about-you.ts`. Section names must match `SECTIONS` there.
- **This repo is public.** Examples here use made-up names. Never put the real family's details
  in skill files; they belong in memory.
