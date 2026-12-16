# Writing a job request

The request is all the team sees from the conversation, so it must stand on its own.

## Shape

```
<Goal in one sentence, in the user's words.>

Done when:
- <something the user could see or try>
- <another>

Must: <constraints, e.g. "keep the current colors", "work on iPhone too"> (optional)
Must not: <e.g. "change how saving works"> (optional)
Background: <anything from the chat the team needs: who uses it, examples> (optional)
```

## Examples

**User:** "The grocery list in my app should let me drag items to reorder them."

```
Let me drag grocery items to put them in the order I want.

Done when:
- On the Lists tab I can drag an item up or down and it stays there after a refresh.
- It works with a mouse on desktop and with a finger on iPhone.

Must not: change how items sync to Skylight.
```

**User:** "Make me a little tool that renames my vacation photos by date."

New project "photo-renamer".

```
A small command-line tool that renames photos in a folder to the date they were taken.

Done when:
- Running it on a folder renames IMG_1234.jpg to something like 2026-07-04_14-03-22.jpg.
- It shows what it will rename and asks before doing it.
- Photos without a date are left alone and listed at the end.

Background: Linux (Zorin). Photos are JPEG and HEIC from an iPhone.
```

## Rules (the same ones scripts/check-request.ts checks)
1. Has a "Done when" with at least one line.
2. At least 60 characters overall.
3. No secrets: nothing that looks like an API key, token or password.
4. No phrases that hide the goal: "etc.", "and so on", "make it better", "fix everything".
