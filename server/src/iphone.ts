// The iPhone connector: a guided setup in Settings > Connectors. It turns on the computer's private
// Tailscale address, sets the PIN, then shows a QR code for the iPhone and how to add the app to the
// Home Screen and allow notifications.
import QRCode from "qrcode";
import type { Connector, ConnectorStatus, SubmitResult, WizardStep } from "./connectors.ts";
import type { Push } from "./push.ts";
import { PIN_LENGTH, SESSION_DAYS, type RemoteAccess } from "./remote.ts";
import { IS_LINUX } from "./platform.ts";
import { TAILSCALE_DOWNLOAD, type Tailscale } from "./tailscale.ts";

const APP_STORE = "https://apps.apple.com/app/tailscale/id1470499037";

export class IphoneConnector implements Connector {
  id = "iphone";
  name = "iPhone";
  description = "Use the assistant from your iPhone over your private Tailscale network, signed in with a PIN, with reminders as notifications.";
  available = true;
  rerunLabel = "Change PIN or set up again";
  private remote: RemoteAccess;
  private tailscale: Tailscale;
  private push: Push;
  private onChange: () => void;
  private qr: string | null = null;

  constructor(remote: RemoteAccess, tailscale: Tailscale, push: Push, onChange: () => void) {
    this.remote = remote;
    this.tailscale = tailscale;
    this.push = push;
    this.onChange = onChange;
  }

  steps(): WizardStep[] {
    const url = this.tailscale.last?.url;
    const installed = this.tailscale.last?.installed ?? true;
    const setup = installed
      ? "Tailscale is on this computer. Make sure it's signed in, then choose **Turn on** to give the app its private HTTPS address (iPhone notifications only work over HTTPS)."
      : IS_LINUX
        ? "First put Tailscale on this computer. Open a terminal and run these, following the sign-in link the second one shows (Google, Apple or Microsoft accounts all work):\n\n`curl -fsSL https://tailscale.com/install.sh | sh`\n\n`sudo tailscale up`\n\n`sudo tailscale set --operator=$USER`\n\nThen choose **Turn on**."
        : "First put Tailscale on this computer: choose **Download Tailscale**, install it, open it and sign in (Google, Apple or Microsoft accounts all work; you make a free account the first time). Then come back and choose **Turn on**.";
    return [
      {
        id: "computer",
        title: "Give the app a private address",
        body: [
          "Your iPhone reaches the assistant through **Tailscale**, a free private network between your own devices. Nothing is opened to the internet: only phones and computers signed in to your Tailscale account can see the app, and they still need the PIN.",
          setup,
        ].join("\n\n"),
        link: installed || IS_LINUX ? undefined : { label: "Download Tailscale", url: TAILSCALE_DOWNLOAD },
        submitLabel: "Turn on",
      },
      {
        id: "pin",
        title: "Choose a PIN",
        body: `The iPhone asks for this ${PIN_LENGTH}-digit PIN once, then stays signed in for ${SESSION_DAYS} days. After 5 wrong tries it waits 15 minutes. This computer never asks for it.${this.remote.hasPin() ? "\n\nChanging the PIN signs out every phone; each one asks for the new PIN." : ""}`,
        inputs: [
          { name: "pin", label: `New PIN (${PIN_LENGTH} digits)`, type: "password", placeholder: "••••••" },
          { name: "confirm", label: "Type it again", type: "password", placeholder: "••••••" },
        ],
        submitLabel: "Save PIN",
      },
      {
        id: "phone",
        title: "Open it on your iPhone",
        body: [
          "1. Install the free **Tailscale** app on your iPhone and sign in with the **same account** as this computer. Leave it connected (it uses very little battery).\n" +
            "2. Open the **Camera**, point it at this code, and tap the link to open the app in **Safari**.",
          url ? `Or type this address in Safari: **${url}**` : "",
        ].filter(Boolean).join("\n\n"),
        link: { label: "Tailscale in the App Store", url: APP_STORE },
        image: this.qr ? { src: this.qr, alt: `QR code for ${url ?? "the app's address"}` } : undefined,
        submitLabel: "Next",
      },
      {
        id: "home",
        title: "Add it to the Home Screen",
        body: [
          "On the iPhone, in Safari:",
          "1. Tap the **Share** button (the square with an arrow), then **Add to Home Screen**, then **Add**.\n" +
            "2. Open the app from its new Home Screen icon and enter your PIN.\n" +
            "3. Tap **Turn on notifications** on the banner at the top and choose **Allow**. Reminders then arrive on the phone too, with a number on the icon for how many are waiting.",
          "Notifications need iOS 16.4 or newer and only work from the Home Screen icon, not from a Safari tab.",
        ].join("\n\n"),
        submitLabel: "Finish",
      },
    ];
  }

  async submit(stepId: string, inputs: Record<string, string>): Promise<SubmitResult> {
    if (stepId === "computer") {
      const s = await this.tailscale.state();
      if (!s.installed) return { error: "Tailscale isn't installed on this computer yet. Install it as the step above says, then choose Turn on again.", steps: this.steps() };
      if (!s.running) return { error: IS_LINUX ? "Tailscale is installed but not signed in. Open a terminal, run: sudo tailscale up  and follow the sign-in link it shows." : "Tailscale is installed but not signed in. Open the Tailscale app and sign in, then try again.", steps: this.steps() };
      if (!s.serving) {
        const r = await this.tailscale.serve();
        if (!r.ok) return { error: r.link ? `${r.error} ${r.link}` : r.error };
      }
      this.onChange();
      return { next: "pin" };
    }
    if (stepId === "pin") {
      if ((inputs.pin ?? "").trim() !== (inputs.confirm ?? "").trim()) return { error: "The two PINs don't match." };
      try {
        this.remote.setPin(inputs.pin ?? "");
      } catch (e) {
        return { error: (e as Error).message };
      }
      const s = this.tailscale.last ?? (await this.tailscale.state());
      this.qr = s.url ? await QRCode.toDataURL(s.url, { margin: 1, width: 240 }) : null;
      this.onChange();
      return { next: "phone", steps: this.steps() };
    }
    if (stepId === "phone") return { next: "home" };
    if (stepId === "home") {
      const s = await this.status();
      return s.connected ? { done: true, message: `Your iPhone can now open ${this.tailscale.last?.url ?? "the app"}. Signed-in phones show up here, and you can sign any of them out.` } : { error: s.error ?? "Setup isn't finished yet." };
    }
    return { error: "Unknown step." };
  }

  async status(): Promise<ConnectorStatus> {
    if (!this.remote.hasPin()) return { connected: false };
    const s = await this.tailscale.state().catch(() => null);
    if (!s?.running) return { connected: false, error: "Tailscale isn't running on this computer, so the iPhone can't reach the app." };
    if (!s.serving) return { connected: false, error: "The app's private address is off. Choose Connect to turn it back on." };
    const devices = this.remote.devices();
    const withPush = devices.filter((d) => d.notifications).length;
    const detail = devices.length
      ? `${devices.length} ${devices.length === 1 ? "phone" : "phones"} signed in${withPush ? `, ${withPush} with notifications` : ""}`
      : "No phones signed in yet";
    return { connected: true, account: s.url ?? s.dnsName ?? "Tailscale", detail };
  }

  async test(): Promise<ConnectorStatus> {
    const s = await this.status();
    if (!s.connected) return s;
    if (!this.push.count()) return { ...s, detail: `${s.detail}. Reachable; no phone has notifications on yet.` };
    const r = await this.push.send({ title: "Test notification", body: "Notifications from your assistant are working.", url: "/today", tag: "test" });
    return { ...s, detail: `Reachable. Test notification sent to ${r.sent} ${r.sent === 1 ? "phone" : "phones"}${r.failed ? `, ${r.failed} failed` : ""}.` };
  }

  async disconnect(): Promise<void> {
    this.remote.clear();
    await this.tailscale.unserve();
    this.onChange();
  }
}
