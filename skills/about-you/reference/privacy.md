# Privacy: what stays on the computer and what goes out

The app's database is on the user's own computer. Things leave it in these ways only:

| Where | What goes | Protections |
|---|---|---|
| The AI model, through OpenRouter | The message, recent chat, and the few memories that matter for it | Providers that keep nothing (zero data retention, no training) when "Only use AI providers that keep nothing" is on. Private memories only when the message is about them. Secrets replaced with "[removed …]". |
| Nightly chat summaries | The chat's text, to the memory model | Same as above; the summary leaves out money amounts and health details. |
| Gmail (to the user's own address) | Meal plans and grocery lists | No memories. |
| Skylight | Grocery list, dinners, recipes | No memories. Never put private memories on a list. |
| The coding team | Code and the job description | No memories. Code isn't scrubbed. |
| Network backups | The whole database | Encrypted with the user's passphrase before it leaves. |
| The iPhone | Everything in the app | Only through Tailscale, with the PIN. |

Private memories (shown with a lock on the Memory tab) are: anything about money or health, the
Money and Health form answers, and anything saved with `private: true` or switched to private on the
Memory tab. A private memory reaches the model only when the user's message is about the same
topic (money words for money memories, health words for health ones, or its subject's name for a
memory locked by hand).

Secrets are never saved at all: passwords and PINs, Social Security numbers, card numbers, bank
account and routing numbers, and API keys.
