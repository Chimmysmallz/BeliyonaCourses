# Beliyona Learn

A complete subscription learning platform for your courses and books.

- **One all-access monthly plan**, billed automatically through **Paystack** (card, bank transfer, USSD)
- **Courses** with sections, video lessons (YouTube / Vimeo / .mp4), notes, free preview lessons, progress tracking and “continue where you left off”
- **Books** uploaded as PDFs and read in a built-in reader that works on Android, iPhone and desktop. Files are only served to logged-in subscribers.
- **Member area**: dashboard, account, payment history, update card, cancel (access continues until the paid month ends)
- **Admin panel**: courses, lessons (reorder), books, pricing, members (grant free/lifetime access, revoke, export CSV), payments, launch checklist
- Secure by default: hashed passwords (scrypt), CSRF protection, signed-webhook verification, rate-limited login, strict security headers
- **Zero npm dependencies** — just Node.js 22.13+ (uses the built-in SQLite). Nothing to `npm install`.

---

## 1. Try it on your computer (5 minutes)

```bash
# needs Node.js 22.13 or newer: https://nodejs.org
cd beliyona-learn
npm run seed-demo      # optional: sample courses + a sample book
npm start              # open http://localhost:3000
```

The **first account you create locally becomes the admin**. With no Paystack key set, the app runs in *dev mode*: clicking Subscribe opens a “Test checkout” page that simulates a successful payment, so you can try the whole member journey.

Run the automated billing tests with `npm test`.

## 2. Set up Paystack

1. In your Paystack dashboard go to **Settings → API Keys & Webhooks**.
2. Copy the **Test Secret Key** (`sk_test_…`) — you’ll switch to Live later.
3. Set **Webhook URL** to `https://learn.beliyona.com/paystack/webhook`
4. Set **Callback URL** to `https://learn.beliyona.com/billing/callback` (the app also sends this with every checkout).

After deploying, log in as admin → **Settings → Pricing**, enter your monthly price and save. That creates the monthly plan on Paystack automatically. Changing the price later creates a new plan — existing subscribers keep the price they joined at.

Test with Paystack’s test card `4084 0840 8408 4081`, any future expiry, CVV `408`, PIN `0000`, OTP `123456`. When everything works, replace the key with your **Live Secret Key** (`sk_live_…`), update the live webhook URL in Paystack, and set the price again (live and test plans are separate).

## 3. Deploy to learn.beliyona.com

The app needs a server with a **persistent disk** (it stores the database and uploaded books there). GitHub Pages can’t run it, but any Node host with a disk works. The simplest path is **Render**:

1. Put this folder in a new **private** GitHub repo.
2. In Render: **New → Blueprint**, pick the repo. It reads `render.yaml` (Starter web service + 5 GB disk, roughly $7/month + disk).
3. Fill in the secret values it asks for: `ADMIN_EMAIL` (your email), `ADMIN_SETUP_TOKEN` (a long random string, e.g. from `node -e "console.log(require('crypto').randomBytes(24).toString('hex'))"`), `PAYSTACK_SECRET_KEY`, and optionally `RESEND_API_KEY`.
4. In Render → your service → **Settings → Custom Domains**, add `learn.beliyona.com`.
5. At your domain’s DNS provider, add a **CNAME** record: `learn` → the `*.onrender.com` address Render shows. HTTPS is issued automatically.
6. Visit `https://learn.beliyona.com/signup?setup=<your ADMIN_SETUP_TOKEN>` and sign up with your `ADMIN_EMAIL`. That account becomes the admin. The link only works while no admin exists, so nobody else can claim the role by signing up with your email first. To add more admins later, use `npm run create-admin`.

**Other hosts** (Railway, Fly.io, a VPS): use the `Dockerfile`, mount a volume at `/data`, and set the variables from `.env.example`. Behind a VPS, put Nginx/Caddy in front for HTTPS.

**Backups:** everything lives in `DATA_DIR` (`learn.db` + `uploads/`). Download that folder regularly (Render: Shell → `tar czf`), or enable your host’s disk snapshots.

## 4. Adding content

- **Courses:** Admin → Courses → New course → add lessons. Group lessons with a *Section* name, tick *Free preview* on one or two to let visitors sample.
- **Videos:** Vimeo is recommended — set the video to “Hide from Vimeo” and restrict embedding to `learn.beliyona.com` so links can’t be reused elsewhere. Unlisted YouTube links work but anyone with the link can watch them on YouTube.
- **Books:** Admin → Books → New book → upload the PDF (up to 200 MB by default) and a cover (2:3 ratio, e.g. 800×1200).
- **Comp access:** Admin → Members → pick someone → *Give free access* (7 days to lifetime). Useful for reviewers, giveaways and customers who paid you another way.

## 5. Emails (optional)

Without email, “Forgot password?” tells people to contact your support email, and you can reset them with
`npm run reset-password -- their@email.com 'NewPassword123'` (run it in your host's shell).
For automatic reset and welcome emails, create a free account at resend.com, verify `beliyona.com`, and set `RESEND_API_KEY`.

## How billing works

| Paystack event | What the app does |
|---|---|
| Checkout success (callback + `charge.success`) | Records the payment, unlocks everything for the month |
| `subscription.create` | Stores the subscription code so members can manage/cancel |
| Monthly renewal `charge.success` | Extends access to the next billing date |
| `invoice.payment_failed` | Flags “Payment issue” on the account page; a 3-day grace period applies |
| `subscription.not_renew` / `subscription.disable` | Marks as ending — access stays until the paid-through date |

Duplicate webhooks are ignored, every webhook signature is verified, and if a webhook is ever missed the app re-checks Paystack when the member next visits.

## Project layout

```
server.js            HTTP server, sessions, CSRF, security headers
src/db.js            SQLite schema + settings
src/billing.js       subscription rules and Paystack syncing
src/paystack.js      Paystack API client + webhook signature check
src/routes/          public, auth, member, billing, admin pages
public/              styles, reader (pdf.js), small scripts
scripts/             create-admin, seed-demo
tests/               billing webhook tests (npm test)
```
