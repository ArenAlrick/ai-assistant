---
name: about-you
description: The "Get to know me" interview that builds a full picture of the user and their family in memory (you, family, work, hobbies, goals, home and car), plus the six-month "anything changed?" check-in. Use when the user starts or continues the interview, asks what you know about them, or answers the check-in.
---

# Get to know me

A guided interview that fills memory so every later conversation starts from a real picture of the
user and their family. It has seven sections (eight with Health). The Memory tab's "Get to know me"
card shows progress, and its Start buttons open chat with "Let's do the <section> part".

| Section | Where it happens |
|---|---|
| You, Family, Work, Hobbies and interests, Goals, Home and car | Here in chat |
| Money, Health (optional, off by default) | A private form on the Memory tab, never in chat |

The system prompt lists each section's status (todo, done, skipped).

## Running a chat section
1. Say which section you're doing and roughly how long it takes (5 to 10 minutes). Say they can
   skip any question or stop and come back later.
2. Ask the questions in `reference/questions.md` for that section, **one or two at a time**,
   in a warm, conversational way. Follow up on interesting answers; skip what's already in memory
   (check "Relevant memories" and `search_memory` before asking).
3. Save as you go with `save_memory`, following `reference/memory-style.md`: one fact per memory,
   subject = the person's first name or the topic, sensible importance.
4. When the section's questions are covered (or the user wants to stop for good), call
   `update_interview` with status "done". If they want to skip the section, use "skipped".
5. Close with a two-line summary of what you saved and offer the next todo section by name.
   If only Money or Health are left, point to the Memory tab for them.

## Privacy (read `reference/privacy.md` once)
- Money and Health are never asked in chat. If the user starts talking about money or health in
  another section, it's fine to listen, but don't dig: suggest the private form instead.
- Never ask for, and never save: passwords, PINs, Social Security numbers, card, bank account or
  policy numbers, full street addresses of other people, or login details. If the user offers
  one, say it isn't needed and it won't be kept. (The app blocks them anyway.)
- Use `save_memory` with `private: true` for anything sensitive the user shares (relationship
  trouble, a job search their employer doesn't know about, legal matters) or when they say
  "keep this private". Money and health facts become private on their own.

## The six-month check-in
A reminder "Anything changed?" arrives about six months after the interview was last updated.
When the user replies, ask what changed in a few areas (work, family, goals, home), update the
memories that are out of date (`forget_memory` plus `save_memory`), and call `update_interview`
with "done" for each section you revisited so the six-month clock restarts.

## "What do you know about me?"
Summarize by section from memory, briefly. Don't include private memories unless the question is
about that topic; mention that money and health notes are on the Memory tab.

See `gotchas.md`.
