# Messaging providers: onboarding before any real message (V2.1)

Today only the **sandbox** provider exists (apps/api/src/messaging.ts). In-app notifications are real; email,
WhatsApp and SMS rows are stored with `simulated = true`, show "SIMULATED: not actually sent" in the interface, and
nothing leaves the system. This is the pilot scope. Commercial delivery needs everything below.

## What exists and is tested (isolated adapters)
- Recipients by rule matrix and role; guardians only through **verified** links; a revoked link stops alerts at once.
- Preferences per channel (in-app always on), opt-out recorded as `suppressed: opted_out`.
- One delivery per event and channel (dedupe key), retries with backoff for transient errors, permanent failures go to
  the failed queue, staff can retry or send a correction.
- Signed delivery/read callbacks; repeated or late callbacks change nothing.
- Tests: apps/api/test/notification-center.test.ts (13 cases).

## Per provider (owner and legal)
| Step | Email | WhatsApp Business | SMS |
|---|---|---|---|
| Account and contract (DPA, EU data location) | e.g. Postmark, SES, Mailgun | Meta Business verification + a BSP (e.g. 360dialog, Twilio) | Local or EU aggregator |
| Sender identity | Domain with SPF, DKIM, DMARC | Approved display name and phone number | Registered sender ID |
| Templates | Free text allowed | Every outbound template approved by Meta (names go in Notification templates) | Short texts, cost per segment |
| Consent | Recorded at enrollment; unsubscribe link | Explicit WhatsApp opt-in per number | Opt-in per number |
| Callbacks | Delivery/bounce webhook (today `/v1/webhooks/sandbox-messaging`, HMAC; a real driver adds its own route) | Status webhook | Delivery receipts |

## Code needed (small, after the above)
1. A driver implementing `MessagingProvider` with `simulated = false`, reading credentials from the environment.
2. A per-school switch, default off, and a per-channel daily cap.
3. A staging run with test numbers only, then a signed-off first real send.
