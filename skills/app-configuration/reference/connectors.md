# Connectors

| Connector | What it's for | How to connect | Common problems |
| --- | --- | --- | --- |
| OpenRouter | All AI model calls | Paste an API key from openrouter.ai/settings/keys | 401: key revoked, reconnect. 402: out of credits, add credits on openrouter.ai |
| Skylight | Two-way grocery list sync, calendar (read-only), dinners on Skylight's Meals, missing recipes added to its recipe box | Skylight email and password, a code if Skylight emails one, then pick the grocery list | Unofficial API: if it stops working, Skylight changed their app; the app keeps the list locally meanwhile |
| GitHub | The coding team's pushes and pull requests (only after you approve each one) | Get a code, enter it at github.com/login/device, approve | "GitHub CLI isn't installed": run ./setup.sh again. Push refused: sign in again here |
| Google (Calendar and Gmail) | Reads the chosen Google calendars (for reminders, planning and the chat's calendar tool) and sends the meal plan and grocery list to the user's own Gmail. Read-only calendar, send-only email: it can't read the inbox or change events | One-time Google Cloud project (the wizard walks through it: create project, enable Calendar and Gmail APIs, Google Auth Platform, publish, Desktop app client), paste client ID and secret, Sign in with Google in the browser on the desktop, tick calendars | See the Google section below |
| Phone (iPhone or Android) | Use the app from the phone, with reminders as notifications | Pick iPhone or Android, turn on the private Tailscale address, set a 6-digit PIN, scan the QR code, then install the app (iPhone: Safari Share > Add to Home Screen; Android: Install in Chrome) and turn on notifications from its banner | Phone can't connect: make sure Tailscale is on on both. Android: use Chrome; blocked notifications are turned back on from the app icon's App info > Notifications |

## Google troubleshooting

- **"Google hasn't verified this app"**: expected, the user made the app themselves. Choose
  **Advanced**, then **Go to AI Assistant (unsafe)**.
- **Signed out after about a week**: the Google Cloud project is still in "Testing". On the
  Audience page of Google Auth Platform choose **Publish app**, then Switch account here.
- **"Didn't give permission to see your calendars / send email"**: a box was unticked on
  Google's permission page. Sign in again and leave both ticked.
- **"Refused that request"**: the Calendar API or Gmail API isn't turned on in the project.
- **"Didn't recognize the client ID and secret"**: they came from a client that isn't a
  **Desktop app**, or weren't copied fully.
- **Signing in from the iPhone doesn't work**: Google returns to the computer's own address, so
  sign in on the desktop.
- **Which calendars**: **Change calendars** on the Google card. Holidays and Birthdays start
  unticked because the app already reminds about those.
- **Where emails go**: Settings > Meals and groceries > Send to, or the Google account if empty.
- **Calendar reminders** (tomorrow heads-up, before each event, planning reminders for events
  with words like party or trip) are under Settings > Calendar reminders.

**Switch account** runs the setup again; the old account stays until the new one works.
**Disconnect** removes saved credentials only; lists, plans and memories stay.
