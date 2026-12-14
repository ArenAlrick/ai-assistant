# Gotchas

- **Times are 24-hour.** "8pm" is "20:00". Quiet hours can wrap past midnight (20:00 to 07:00).
- **Follow-up days are a list**, largest first, all smaller than the first reminder: [30, 14, 7, 2].
- **Model ids** must be OpenRouter ids like "deepseek/deepseek-v4.1-flash" or
  "anthropic/claude-sonnet-5.5". If one isn't offered, the app falls back and says so.
- **Holidays** are toggles under `occasions.holidays.<key>`, e.g. `occasions.holidays.halloween`.
- **Backups to a network share** need the share mounted first (open it in Files), then use the
  mounted path. A URL like smb://... is rejected.
