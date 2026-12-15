# Connectors

| Connector | What it's for | How to connect | Common problems |
| --- | --- | --- | --- |
| OpenRouter | All AI model calls | Paste an API key from openrouter.ai/settings/keys | 401: key revoked, reconnect. 402: out of credits, add credits on openrouter.ai |
| Skylight | Two-way grocery list sync, calendar (read-only), dinners on Skylight's Meals, missing recipes added to its recipe box | Skylight email and password, a code if Skylight emails one, then pick the grocery list | Unofficial API: if it stops working, Skylight changed their app; the app keeps the list locally meanwhile |
| GitHub | The coding team's pushes and pull requests (only after you approve each one) | Get a code, enter it at github.com/login/device, approve | "GitHub CLI isn't installed": run ./setup.sh again. Push refused: sign in again here |
| Google (next update) | Calendar events, emailing plans | Sign in with Google | "Unverified app" screen is expected for a personal app: choose Advanced, then continue |
| iPhone (later update) | Use the app from the phone | Install Tailscale on both devices, set a PIN | Phone can't connect: make sure Tailscale is on on both |

**Switch account** runs the setup again; the old account stays until the new one works.
**Disconnect** removes saved credentials only; lists, plans and memories stay.
