# TITAN X – Gym Membership & Subscription Management System

Full-stack web application and PWA for **TITAN X – Faridabad's Home of Strength** (Powerbuilding Gym).

## Features

- **Public Gym Landing Page**: Responsive dark athletic landing page with dynamic admin-configured membership plans, opening hours, Google Maps directions, WhatsApp/call links, and persisted inquiry form.
- **Admin Authentication & RBAC**: First-run owner setup claim (or `ADMIN_EMAIL` / `ADMIN_PASSWORD` env override), bcrypt password hashing, JWT session persistence, forgot/reset password flow, and role support for `owner` and `receptionist`.
- **Dashboard Analytics**: Real-time KPIs and Recharts visualizations calculated strictly from database records.
- **Member & Subscription Lifecycle**: Auto-generated `TX0001` IDs, duplicate mobile validation, unlimited configurable membership plans, date-driven subscription statuses (`Active`, `Expiring Soon`, `Expired`, `Pending Payment`, `Suspended`), and full renewal workflow preserving historical records.
- **Payments & Receipts**: Full and partial manual payment recording (Cash, UPI, Bank Transfer, Other), automatic outstanding dues tracking, and downloadable/printable receipts.
- **Manual Attendance (Biometric-Ready V1)**: Check-in/check-out with duplicate protection and `device_integrations` schema ready for future Hikvision ISAPI terminals.
- **Automated Reminders & Notifications**: Daily `Asia/Kolkata` scheduler (default 9:00 AM IST) with missed-run recovery, switchable Meta WhatsApp Business Cloud API delivery, manual WhatsApp Click-to-Chat, webhook status tracking, and Resend email delivery.
- **Excel & CSV Exports**: Filtered `.xlsx` (ExcelJS) and `.csv` downloads across all 10 report datasets.
- **Installable PWA**: Web App Manifest, Workbox service worker, offline indicator, and in-app install button.

## Installation & Local Development

1. Install dependencies:
   ```bash
   npm ci
   npm --prefix backend ci
   npm --prefix frontend ci
   ```
2. Copy the package environment examples to local `.env` files and configure secrets:
   ```bash
   cp backend/.env.example backend/.env
   cp frontend/.env.example frontend/.env
   ```
3. Use a MongoDB replica set or Atlas cluster for transactional membership, payment and outbox writes. Run the Express API on port 3001 and Vite on port 5173 with the following command.
   ```bash
   npm run dev
   ```

## Environment Variables

| Variable | Description |
| :--- | :--- |
| `PORT` | API server port (defaults to `3001`) |
| `JWT_SECRET` | Secret for signing admin session tokens (min 16 chars) |
| `MONGODB_URI` | MongoDB connection string (`mongodb+srv://...` or `mongodb://...`) |
| `APP_URL` / `FRONTEND_URL` / `CORS_ORIGIN` | Allowed frontend origins. Production origins: `https://titanxfbd.in`, `https://www.titanxfbd.in`, and `https://titanxgym.pages.dev` |
| `PUBLIC_API_URL` | Public Render API origin, for example `https://titanxgym.onrender.com` |
| `ADMIN_EMAIL` / `ADMIN_PASSWORD` | Optional initial owner login override (if unset, use the in-app First-Run Setup form at `/admin/login`) |
| `WHATSAPP_API_VERSION` | Meta Graph API version (e.g. `v21.0`) |
| `WHATSAPP_PHONE_NUMBER_ID` | Meta WhatsApp Cloud API Phone Number ID |
| `WHATSAPP_WABA_ID` | Meta WhatsApp Business Account ID |
| `WHATSAPP_ACCESS_TOKEN` | Meta Cloud API permanent/system user access token |
| `WHATSAPP_VERIFY_TOKEN` | Webhook verification token for `GET /api/webhooks/whatsapp` |
| `RESEND_API_KEY`, `RESEND_FROM_ADDRESS` | Resend credentials for automated email notifications, reminders & receipts |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS` | Optional legacy SMTP fallback for automated email delivery |
| `GMAIL_CLIENT_ID`, `GMAIL_CLIENT_SECRET`, `GMAIL_REFRESH_TOKEN` | Optional legacy Gmail OAuth2 fallback |
| `ADMIN_SETUP_CODE` | Secret required when claiming the first owner through the production setup form |
| `WHATSAPP_APP_SECRET` | Meta app secret used to verify inbound messages and delivery receipts |
| `WHATSAPP_ALLOW_PAID_TEMPLATES` | Defaults to `false`. Set to `true` to permit paid templates outside the normal 24-hour customer-service window for all WhatsApp utility events |
| `RESEND_DAILY_LIMIT` / `RESEND_MONTHLY_LIMIT` | Local transactional submission budgets per UTC day and calendar month, default 100 / 3,000 |
| `RESEND_PRIORITY_RESERVE` | Capacity held in each Resend budget for resets, welcomes, renewals and receipts, default 0 |
| `RESEND_WEBHOOK_SECRET` / `RESEND_SEGMENT_ID` | Signing secret for delivery events and dedicated marketing segment for opt-in campaigns |
| `SCHEDULER_SECRET` | Optional bearer token for an external scheduler calling `POST /api/jobs/notifications` |

## Manual WhatsApp Messaging

Open **Admin → Settings → WhatsApp Messaging Mode**. **Manual WhatsApp Messaging** is the default and pauses automatic WhatsApp Cloud API dispatch without interrupting email reminders. Member, subscription, renewal, pending-payment, and payment-history actions open an editable, consent-checked Click-to-Chat preview; an admin must press **Send** in WhatsApp. The manual activity history is stored separately from Cloud API delivery logs. An admin can mark an activity **Manually Confirmed Sent** only after sending it.

The owner can edit the eight manual message templates in **Admin → Settings → Manual WhatsApp Templates**. The expired-membership renewal template is available only for members whose current membership has expired. To resume automated delivery, select **Automatic WhatsApp Cloud API**; this uses the existing Cloud API credentials and approved Meta templates. Selecting **Disabled** blocks both manual and automatic WhatsApp actions. WhatsApp actions require member WhatsApp opt-in and a valid phone number.

## Reminder delivery

The daily check runs after the configured reminder hour in India. In Automatic mode, it records an in-app alert and queues separate WhatsApp and Resend reminders. It sends a membership-expired reminder the day after expiry; an owner can also click **Remind Expired Members** to send a renewal reminder to expired members, at most once per calendar month per subscription. Expiry reminders and imported-member WhatsApp welcomes use paid, approved Meta templates when the member has opted in. The import workflow treats a supplied valid mobile number as that opt-in; only import numbers for members who actually consented. Configure and approve the `welcome`, `expired_1d`, and `expired_renewal` templates in Meta and the admin template editor before importing or sending.

WhatsApp pricing depends on the recipient's country, the approved template category, and Meta's current rate card and exemptions. The welcome and expiry flows are explicitly allowed to use paid templates; check Meta's current pricing before enabling them, since Meta may charge per delivered message and taxes or provider fees may also apply. Meta determines the approved category, and promotional renewal content may be categorized as marketing. [Meta pricing rules and rate cards](https://developers.facebook.com/docs/whatsapp/pricing/)

WhatsApp has no app-imposed daily cap. The queue sends at most one message per minute and observes Meta's provider throttles. Each recipient must have opted in and the applicable approved template must be configured. [WhatsApp Business Messaging Policy](https://business.whatsapp.com/policy)

Every minute a worker claims at most one queued job per channel. MongoDB coordinates workers across API instances. With empty queues, sufficient budget and responsive providers, 100 members eligible on both channels take about 100 minutes; WhatsApp and Resend process their separate queues at the same time. Resend's free transactional allowance defaults to 100 emails per day, so larger batches wait for a reset rather than exceed the configured budget. Receipts and renewals have priority over expiry reminders. Jobs are checked again for current membership, consent and contact details before dispatch. A delayed expiry email is skipped once its next reminder checkpoint is reached.

The Resend free transactional plan allows 100 emails a day and 3,000 a month. Local counters reserve capacity before submission, including direct password resets and integration tests. Retries and interrupted requests can consume local capacity. Other applications, campaigns, and inbound email can consume the provider's allowance. Allow for those when setting local limits. Provider throttles pause the affected channel. A quota wait uses no job retry, and the job becomes eligible again after reset while it is still relevant. Admin broadcasts use Resend Broadcasts (and optional in-app alerts); they do not send WhatsApp messages. [Resend pricing](https://resend.com/pricing)

Open **Admin → Notifications → WhatsApp & Email Logs** for queue counts, local usage, eligible retry times, and skipped or unconfirmed sends. For an unconfirmed WhatsApp submission, reconcile the provider log or delivery webhook before contacting the member again.

## Database Architecture

The application connects to **MongoDB** via **Mongoose** (`MONGODB_URI`) and maintains indexed collections for `admins`, `members`, `membership_plans`, `subscriptions`, `payments`, `attendance`, `notifications`, `notification_templates`, `manual_whatsapp_templates`, `manual_whatsapp_activities`, `gym_settings`, `device_integrations`, `contact_inquiries`, `scheduler_runs`, and atomic `counters` (`TX0001`, receipt numbers).

## Production Build & Deployment

1. Install the locked dependencies from the three packages as above. Set `VITE_API_URL` to the HTTPS API origin for split hosting and build the frontend bundle. This checks TypeScript in both packages.
   ```bash
   npm run build
   ```
2. Deploy `frontend/dist` on the frontend host with an SPA fallback. Run the API on Node 22.18+ with a persistent `JWT_SECRET`, allowed frontend origin and transaction-capable MongoDB.
   ```bash
   NODE_ENV=production npm start
   ```
3. Use `GET /api/ready` as the deployment readiness check and `GET /api/health` for liveness. Keep an API process running for the minute scheduler, or call the authenticated jobs endpoint every minute on hosts that sleep.
4. Subscribe Meta to inbound messages and statuses at `/api/webhooks/whatsapp` and configure Resend email events at `/api/webhooks/resend` on the public HTTPS API. Free-only WhatsApp dispatch requires a recent verified inbound event.
5. Run `npm test` with `TEST_MONGOD` pointing to a local MongoDB server binary to execute the isolated replica-set integration suite. Optional `TEST_PLAYWRIGHT` and `TEST_BROWSERS` enable browser and offline PWA checks. The suite uses mocked providers and a temporary database.
