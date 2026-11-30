# DeonMade Mail

A clean, app-like email app for your phone that sends and receives as **anything@deonmade.com**:
`hello@`, `bookings@`, `deon@`, or any name you type. Every email and every attachment, from every address, lives
together in one app and is kept until you delete it.

![The app: mail list, a received email with attachments, the photo viewer, and writing an email](docs/preview.png)

- **Free.** It runs on the free plans of Cloudflare (hosting, receiving, storage) and Resend (sending). No card
  needed.
- **Attachments, both ways, kept for good.** Send up to 25 MB per email. Receive up to 25 MB per email. Every file
  is stored, and you can open it, share it, save it to Photos or Files, or forward it.
- **Any address, one inbox.** Change the part before `@deonmade.com` on any email. Mail sent to *any* address
  @deonmade.com lands in the same Inbox.
- **Feels like a real app.** Add it to your home screen and it opens full-screen with its own icon. It has
  swipe-down sheets, haptics, dark mode, drafts and offline support.

| | |
|---|---|
| **Compose** | To / Cc / Bcc with contact suggestions, an editable **From** address and name, subject, signature, attachments that upload in the background with a progress ring (big photos are shrunk automatically) |
| **Mail** | All / Inbox / Sent tabs, search, pull to refresh, unread badges, delivery status (Delivered, Bounced) |
| **Read** | Received emails are shown safely (no scripts) and fit your screen, inline images included. Reply, Reply All, Forward (with attachments), Send Again, Mark Unread, Delete |
| **Files** | Full-screen viewer for photos, videos, PDFs and text, with Share and Save |
| **Security** | Locked with your own access code; wrong codes are rate-limited. Files are only reachable with your code or a short-lived signed link |

---

## Setup (about 30 minutes, all free)

You need two free accounts, **Cloudflare** and **Resend**, plus your existing **GoDaddy** login. Your domain stays
registered with GoDaddy. You only point its DNS at Cloudflare, which is what makes free, unlimited receiving
possible.

### 1. Point deonmade.com's DNS at Cloudflare

1. Sign up at [cloudflare.com](https://dash.cloudflare.com/sign-up) and click **Add a domain**. Enter
   `deonmade.com` and choose the **Free** plan.
2. Cloudflare copies your existing DNS records. If deonmade.com has a website, check that its records are in
   the list, then continue.
3. Cloudflare shows you **two nameservers**. In GoDaddy, go to **My Products → deonmade.com → DNS →
   Nameservers → Change Nameservers → I'll use my own nameservers**, paste both, and save.
   - If GoDaddy says DNSSEC is on, turn it off first.
4. Wait until Cloudflare shows the domain as **Active**. This is usually within an hour (at most a day), and
   Cloudflare emails you.

### 2. Put the app online

1. In Cloudflare, go to **Workers & Pages → Create → Import a repository**. Connect GitHub, pick this
   repository (`custom-email`) and the branch with the code, then click **Deploy**. Cloudflare creates the
   database and file storage for you.
2. Open the new Worker (`deonmade-mail`). Under **Settings → Variables and Secrets**, add a **Secret** named
   `APP_PASSCODE` with a long code only you know. You'll type it once on each device.
3. Under **Settings → Domains & Routes → Add → Custom domain**, enter `mail.deonmade.com`. Your app now lives
   at **https://mail.deonmade.com**.

### 3. Sending (Resend)

1. Sign up at [resend.com](https://resend.com). Go to **Domains → Add Domain** and enter `deonmade.com`.
2. Add the records Resend shows. If Resend offers to set them up in Cloudflare for you, use that. Otherwise add
   each one in **Cloudflare → deonmade.com → DNS → Records**. Then click **Verify** in Resend.
   - Don't turn on Resend's *receiving*. Cloudflare handles that in step 4.
3. Go to **API Keys → Create API Key** and copy it (starts with `re_`). Add it to your Worker as a **Secret**
   named `RESEND_API_KEY`.

> Tip: add a DMARC record so your mail lands in inboxes, not spam. In Cloudflare DNS, add type `TXT`, name
> `_dmarc`, content `v=DMARC1; p=none;`.

### 4. Receiving (Cloudflare Email Routing)

1. In Cloudflare, open **deonmade.com → Email → Email Routing** and click **Get started / Enable**. Let it add
   its DNS records.
2. Go to **Routing rules → Catch-all address → Edit**. Set the action to **Send to a Worker**, pick
   `deonmade-mail`, save, and make sure the catch-all is **enabled**.

That's it: anything sent to **any** address @deonmade.com now lands in your Inbox, attachments and all. Make up a
new address on the spot and replies still reach you.

### 5. Add it to your phone

- **iPhone:** open **https://mail.deonmade.com** in **Safari** → tap **Share** → **Add to Home Screen**.
- **Android:** open it in **Chrome** → tap **⋮** → **Install app** (or **Add to Home screen**).

Open it from the new icon, enter your access code, and you're in.

### Optional extras

- **Delivered / Bounced labels:** in Resend, go to **Webhooks → Add Webhook**. Use the URL
  `https://mail.deonmade.com/api/webhooks/resend` and choose the events `email.delivered`, `email.bounced`,
  `email.complained` and `email.delivery_delayed`. Copy the signing secret into a Worker **Secret** named
  `RESEND_WEBHOOK_SECRET`.
- **A backup copy of incoming mail** (for example to Gmail): in Email Routing, add and verify that address
  under **Destination addresses**. Then add a Worker **Secret** named `FORWARD_TO` containing that address.

---

## What's free, and the limits

| | Free allowance |
|---|---|
| **Receiving** (Cloudflare Email Routing) | Unlimited. Up to 25 MB per email |
| **Sending** (Resend) | 100 emails a day, 3,000 a month, with no branding added |
| **Attachments and received emails** (Cloudflare Durable Objects) | 5 GB, kept until you delete them |
| **Email text, contacts, settings** (Cloudflare D1) | 5 GB, hundreds of thousands of emails |
| **Attachment size** | 25 MB per email |

Settings in the app shows how much of today's sending and your storage you've used.

**Why sending has a daily limit:** every free sending service caps it, because unlimited free sending would make it
a spam tool. Resend's 100 a day is the best free option that doesn't stamp an ad on your emails. Brevo allows 300
a day but adds "Sent with Brevo" to every email. If you ever outgrow 100 a day, Resend's paid plan lifts the limit
with no changes to the app.

**Deleting** an email also deletes its attachments, unless another email you sent still uses the same file (for
example after Send Again). Files you attach but never send are cleared after 30 days.

## Customising

These settings live in `wrangler.jsonc` under `vars`. Commit a change and Cloudflare redeploys automatically.

| Setting | What it does |
|---|---|
| `MAIL_DOMAIN` | The domain you send from (`deonmade.com`) |
| `DEFAULT_FROM_NAME` | The starting name people see (you can change it in the app) |
| `DEFAULT_LOCAL_PART` | The starting address before the `@` (you can change it in the app) |
| `MAX_ATTACHMENT_MB` | Attachment limit per email (25) |

The app's name and icon are in `public/index.html`, `public/manifest.webmanifest` and `public/icons/`.

## Troubleshooting

- **"Sending isn't connected yet"**: the `RESEND_API_KEY` secret is missing.
- **"The deonmade.com domain is not verified"**: Resend can't see its DNS records yet. Check them in Cloudflare
  DNS and wait a little longer.
- **Nothing arrives in the Inbox**: check that Email Routing is enabled and that the catch-all rule is on and
  points to `deonmade-mail`. Cloudflare's Email Routing page lists every delivery attempt.
- **First deploy fails with a database error**: in Cloudflare, go to **Storage & Databases → D1 → Create**, name
  it `deonmade-mail`, copy its ID, and add `"database_id": "<that id>"` next to `"database_name"` in
  `wrangler.jsonc`.
- **Forgot your access code**: set a new `APP_PASSCODE` secret. After 10 wrong tries the app waits 15 minutes.

## How it works

```
                 ┌──────────── Cloudflare (free) ─────────────┐
Phone app  ───►  │  Worker (src/worker.js)                     │ ──► Resend ──► the world
(public/)        │   ├─ D1: emails, contacts, settings         │     sends as anything@deonmade.com
                 │   └─ Durable Objects: attachments + every   │     (fetches attachments by signed link)
the world  ───►  │      received email, exactly as it arrived  │
 Email Routing ─►│  email() handler                            │
                 └─────────────────────────────────────────────┘
```

- **Sending:** attachments upload in the background as you add them. When you tap Send, Resend downloads each one
  through a private, expiring link, so files never have to squeeze through the server again.
- **Receiving:** each email is saved byte-for-byte. Small ones are read on arrival. For very large ones, the
  phone reads them the first time you open them and fills in the details. Either way it stays within Cloudflare's
  free limits.
- `public/` is the app (plain HTML, CSS and JS, no build step). `public/vendor/postal-mime.js` is the email
  reader, rebuilt with `npm run vendor`.

### Run it on your computer

```sh
npm install
cp .dev.vars.example .dev.vars   # fill in your own values
npm run dev                      # http://localhost:8787
npm test
```

To test receiving locally, post a raw email to
`http://localhost:8787/cdn-cgi/handler/email?from=a@example.com&to=hello@deonmade.com`.
