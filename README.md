# DeonMade Mail

A clean, app-like email app for your phone that sends from **anything@deonmade.com**:
`hello@`, `bookings@`, `deon@`, or any name you type. Everything you send and every reply you get, from every
address, lives together in one app.

![The app: mail list, compose with an editable From address, reading an email, and dark mode](docs/preview.png)

- **Free to run.** It uses the free plans of Cloudflare (hosting + database) and Resend (sending and receiving).
- **Feels like a real app.** Add it to your home screen and it opens full-screen with its own icon. It has
  swipe-down sheets, haptics, dark mode, drafts and offline support.
- **Any address, one inbox.** Change the part before `@deonmade.com` on any email. Replies to any address show up
  in the same Inbox.

| | |
|---|---|
| **Compose** | To / Cc / Bcc with contact suggestions, an editable **From** address and name, subject, attachments (big photos are shrunk automatically), signature |
| **Mail** | All / Inbox / Sent tabs, search, pull to refresh, unread badges, delivery status (Delivered, Bounced) |
| **Read** | Received emails are shown safely (no scripts) and scaled to fit your screen. Reply, Reply All, Forward, Send Again, Mark Unread, Delete |
| **Security** | The app is locked with your own access code. Wrong codes are rate-limited. Webhooks are signature-checked |

---

## Setup (about 20 minutes, all free)

You need three free accounts: **Resend** (sends and receives the email), **Cloudflare** (runs the app and stores
your mail), and your existing **GoDaddy** login (to add DNS records to deonmade.com).

### 1. Let Resend send from deonmade.com

1. Sign up at [resend.com](https://resend.com).
2. Go to **Domains → Add Domain**, enter `deonmade.com`.
3. Resend shows a few DNS records (a `TXT` record for DKIM, and an `MX` + `TXT` record on `send` for SPF).
   Keep that page open.
4. In another tab, open **GoDaddy → My Products → deonmade.com → DNS → Add New Record**. Add each record
   exactly as Resend shows it.
   - In GoDaddy's **Name** box, type only the part **before** `.deonmade.com`. For example, type
     `resend._domainkey`, not `resend._domainkey.deonmade.com`.
5. Back in Resend, click **Verify**. It usually takes a few minutes, but it can take a few hours.
6. Go to **API Keys → Create API Key**, choose **Full access**, and copy the key (it starts with `re_`).

> Tip: also add a DMARC record in GoDaddy so your mail lands in inboxes, not spam: type `TXT`, name `_dmarc`,
> value `v=DMARC1; p=none;`.

### 2. Put the app online with Cloudflare

1. Sign up at [cloudflare.com](https://dash.cloudflare.com/sign-up). The free plan is enough.
2. Go to **Workers & Pages → Create → Import a repository**, connect GitHub, and pick this repository
   (`custom-email`) and the branch the code is on. Keep the default deploy command (`npx wrangler deploy`) and
   click **Deploy**. Cloudflare creates your mail database for you on the first deploy.
3. Open the new Worker (`deonmade-mail`), go to **Settings → Variables and Secrets**, and add these as **Secret**:

   | Name | Value |
   |---|---|
   | `APP_PASSCODE` | A code only you know. You type it once on each device. Make it long. |
   | `RESEND_API_KEY` | The `re_...` key from step 1 |
   | `RESEND_WEBHOOK_SECRET` | Leave this until step 3 |

4. Your app is now live at `https://deonmade-mail.<your-name>.workers.dev`, shown on the Worker's page.

### 3. Get replies in the app (receiving)

1. In Resend, open **Domains → deonmade.com** and turn on **Receiving**. Resend shows one **MX** record for
   `deonmade.com` itself (GoDaddy name: `@`).
2. In GoDaddy DNS, **remove any old MX records** for `@` (for example, old GoDaddy email or forwarding), then add
   Resend's MX record. Then click **I've added the record** in Resend.
   - Only skip removing old MX records if you still pay for a GoDaddy mailbox and want to keep it. In that case
     receiving here won't work for the main domain.
3. In Resend, go to **Webhooks → Add Webhook**:
   - **URL:** `https://deonmade-mail.<your-name>.workers.dev/api/webhooks/resend`
   - **Events:** `email.received`, plus `email.delivered`, `email.bounced`, `email.complained` and
     `email.delivery_delayed` (these power the Delivered and Bounced labels).
4. Copy the webhook's **signing secret** (starts with `whsec_`), and add it in Cloudflare as the
   `RESEND_WEBHOOK_SECRET` secret.

Now anything sent to **any** address `@deonmade.com` lands in your Inbox, so you can make up a new address
on the spot and replies still reach you.

### 4. Add it to your phone

- **iPhone:** open your app link in **Safari** → tap **Share** → **Add to Home Screen**.
- **Android:** open the link in **Chrome** → tap **⋮** → **Install app** (or **Add to Home screen**).

Open it from the new icon, enter your access code, and you're in. Your iPhone can save the code in Passwords.

---

## What "free" covers (the honest limits)

| | Free allowance |
|---|---|
| Emails sent + received (Resend) | 100 per day, 3,000 per month |
| Mail storage (Cloudflare D1) | 5 GB, which is hundreds of thousands of emails |
| App traffic (Cloudflare Workers) | 100,000 requests per day |
| Attachments | Up to 8 MB per email. Big photos are resized automatically. |

- No free service offers truly unlimited *sending*, because that would make it a spam tool. 100 a day is plenty
  for personal and small-business mail. If you ever need more, Resend's paid plan raises it with no changes to
  this app.
- **Files you send** aren't stored on the server, only their names. You still have the originals on your phone.
  **Files you receive** can be opened for 30 days (Resend's free retention), so save anything important.
- Settings → **Free plan usage** shows how much of today's and this month's allowance you've used.

## Customising

All of these are in `wrangler.jsonc` under `vars`. Commit the change and Cloudflare redeploys automatically.

| Setting | What it does |
|---|---|
| `MAIL_DOMAIN` | The domain you send from (`deonmade.com`) |
| `DEFAULT_FROM_NAME` | The starting name people see (you can change it in the app) |
| `DEFAULT_LOCAL_PART` | The starting address before the `@` (you can change it in the app) |
| `MAX_ATTACHMENT_MB` | Attachment limit per email (8 by default) |

The app's name and icon are in `public/index.html`, `public/manifest.webmanifest` and `public/icons/`.

## Troubleshooting

- **"Sending isn't connected yet"**: the `RESEND_API_KEY` secret is missing in Cloudflare.
- **"The deonmade.com domain is not verified"**: Resend can't see the DNS records yet. Check them in GoDaddy and
  wait a little longer.
- **Nothing arrives in the Inbox**: check that the MX record from step 3 is in GoDaddy, the webhook URL ends in
  `/api/webhooks/resend`, and `RESEND_WEBHOOK_SECRET` is set. Resend's webhook page shows each delivery attempt.
- **First deploy fails with a database error**: in Cloudflare, go to **Storage & Databases → D1 → Create**, name
  it `deonmade-mail`, copy its ID, and add `"database_id": "<that id>"` next to `"database_name"` in
  `wrangler.jsonc`.
- **Forgot your access code**: set a new `APP_PASSCODE` secret in Cloudflare. After 10 wrong tries the app waits
  15 minutes.

## How it works

```
Phone (installable web app)  ──►  Cloudflare Worker  ──►  Resend  ──►  the world
        public/                     src/worker.js          sends as anything@deonmade.com
                                       │   ▲
                              D1 database  └── Resend webhook: new mail + delivery updates
                         (all sent + received mail)
```

- `public/`: the app itself (plain HTML, CSS and JavaScript, no build step), the service worker for offline use,
  and the icons.
- `src/worker.js`: the API, `src/db.js`: storage, `src/resend.js`: Resend calls and webhook verification.

### Run it on your computer

```sh
npm install
cp .dev.vars.example .dev.vars   # fill in your own values
npm run dev                      # http://localhost:8787
npm test
```
