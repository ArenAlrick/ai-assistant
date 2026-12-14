# Gotchas

- **Plural duplicates.** "banana" and "bananas" are the same item. The app's dedupe strips a
  trailing s/es, so pass natural names and let it match. Don't add "Bananas" if "banana" exists.
- **Quantities are part of the name.** "2 avocados" and "avocado" are treated as different
  items. If the user adds a count to something already listed, remove the old one first.
- **Someone else edits the list too.** Items can be added in the Skylight app directly. Always
  call `view_list` before answering "what's on the list?" rather than relying on memory.
- **Checked vs removed.** "Got the milk" means check it off. "Never mind the milk" means remove.
- **Don't over-ask.** The daily check-in is a single question. If they ignore it, it expires at
  the end of the day. Never nag twice.
- **No carts.** The user shops in person from the list. Kroger or delivery integrations were
  deliberately left out.
