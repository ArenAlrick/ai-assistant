# Connectors

| Connector | What it's for | How to connect | Common problems |
| --- | --- | --- | --- |
| OpenRouter | All AI model calls | Paste an API key from openrouter.ai/settings/keys | 401: key revoked, reconnect. 402: out of credits, add credits on openrouter.ai |
| Skylight (next update) | Grocery list sync, calendar, meal plans | Skylight email and password, then pick the frame and list | Unofficial API: if it stops working, Skylight changed their app; the app keeps the list locally meanwhile |
| Google (next update) | Calendar events, emailing plans | Sign in with Google | "Unverified app" screen is expected for a personal app: choose Advanced, then continue |
| iPhone (later update) | Use the app from the phone | Install Tailscale on both devices, set a PIN | Phone can't connect: make sure Tailscale is on on both |

**Switch account** runs the setup again; the old account stays until the new one works.
**Disconnect** removes saved credentials only; lists, plans and memories stay.
