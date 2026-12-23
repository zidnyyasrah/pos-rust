# GoBiz API (GoPay Merchant / Gojek) for automatic QRIS confirmation

Accessed 2026-12-22 for every source. "Official" = developer.gobiz.com, app.gobiz.com, gopay.co.id. Documentation pages carry no date unless one is given. No API was called and no account was opened, so nothing here is tested. Indonesian text is translated; key phrases are quoted.

## 1. API flow, statuses, webhooks, missing features

### Takeaway
The documented flow fits a cashier app: create a QRIS transaction with an amount, show the QR, then receive a signed `payment.transaction.settlement` webhook or read the transaction. The payment API is only two endpoints, with no documented cancel, refund, list or custom-expiry call.

### Cited Findings
**Create and read (official, undated)**
- Two endpoints only: `POST /integrations/payment/outlets/{outlet_id}/v2/transactions` and `GET /integrations/payment/outlets/{outlet_id}/v1/transactions/{id}`. QRIS is the supported method, and "Transaction expiry for QRIS is one week". Customers can pay with any QRIS-compatible app. — [Payment Integration](https://developer.gobiz.com/docs/api/payment-integration/)
- Create needs `payment_type: "qris"` and `transaction_details` (order_id, gross_amount, currency). Items and customer are optional. An `Idempotency-Key` header is required, max 32 characters; keys are recycled after a month. — [Create Payment Transaction](https://developer.gobiz.com/docs/api/payment-integration/create-transaction)
- The 201 response has transaction `id`, `status: "pending"`, `qris_string`, `order_id`, `gross_amount`, `created_at`, `settlement_at: null`, and a `generate-qr-code` image URL. — [Create Payment Transaction](https://developer.gobiz.com/docs/api/payment-integration/create-transaction)
- Documented statuses are only `Pending` and `Settlement`. `settlement_at` is when the "transaction is successful". — [Objects Glossary](https://developer.gobiz.com/docs/api/objects-glossary)
- The intended use is showing the QR on "your cashier monitor" or printing it; "Each QR will associate with each transaction that you create". — [Pay integration pre-requisite](https://developer.gobiz.com/docs/docs/pay-integration/intro)
- OAuth2 client credentials; token lasts 3600 seconds. Scopes needed: `payment:transaction:read` and `payment:transaction:write`. — [Direct Integration auth](https://developer.gobiz.com/docs/api/auth/direct-integration)

**Webhook (official, undated)**
- A payment event IS in the event list: `payment.transaction.settlement`, "triggered when the payment transaction is completed". It is the only payment event; the rest are `gofood.*`. The body has outlet id, transaction id, order_id, gross_amount, settlement_at, `status: "settlement"`. — [Event List](https://developer.gobiz.com/docs/api/event-list)
- Subscribe with `POST /integrations/partner/v1/notification-subscriptions` (event, url, active). `payment:transaction:read` is among the accepted scopes. — [General subscriptions](https://developer.gobiz.com/docs/api/notification-subscriptions/general)
- An outlet-specific version exists. — [Outlet-specific subscriptions](https://developer.gobiz.com/docs/api/notification-subscriptions/outlet-specific)
- Signature: header `X-Go-Signature` = HMAC-SHA256 of the raw body using the notification secret key. — [Receiving Notifications](https://developer.gobiz.com/docs/api/webhooks/receiving-notifications)
- Webhook URL: HTTPS, port 80/443, no self-signed certificate. Timeout 15 s, aim for under 5 s. Duplicates and out-of-order delivery are possible in "extremely rare cases". Retries: 2xx none; 500 once; 400/404 twice; 503 four times; 301/302/303 none; 307/308 followed; others five times; interval one minute. — [Best Practices](https://developer.gobiz.com/docs/api/webhooks/best-practices-to-handle-notifications)
- Delivery history can be read at `GET /integrations/partner/notifications?entity_id={transaction_id}`, and the docs cover payment ids explicitly. — [Get Notification Details](https://developer.gobiz.com/docs/api/troubleshooting/get-notification-details)

**Changelog**
- All listed entries (2026-09-30, 2026-10-19, 2026-11-20, 2026-12-09) concern GoFood; none concerns payments. The 2026-12-09 rate limit (2 requests/second/client, HTTP 429) is stated for GoFood outlet-properties APIs only. — [Changelog](https://developer.gobiz.com/docs/api/changelog)

### Inferences
- Polling the GET endpoint is technically possible as a fallback, and avoids needing a public webhook URL. The docs neither recommend nor forbid it.
- With no cancel call and a one-week expiry, an abandoned QR could be paid days later. The app must handle late payment of a cancelled sale.
- Here "settlement" means the customer's payment succeeded, not that money reached the bank.

### Gaps
- Not stated: a payment polling rate limit; an expired/failed/cancelled status or event; custom expiry; cancel, refund or list-transactions APIs. Absence from docs does not prove the features do not exist.
- Not stated: how a direct merchant obtains the notification secret key.

## 2. Static QRIS or only API-created QRIS?

### Takeaway
Unconfirmed for static QRIS. Everything documented is about transactions you create through the API; no page says payments to the existing printed QR trigger the webhook.

### Cited Findings
- Docs tie each QR to a transaction "that you create". — [Pay integration pre-requisite](https://developer.gobiz.com/docs/docs/pay-integration/intro)
- The settlement event marks `order_id` as required and defines the event only as a payment transaction completing. It does not mention static or dynamic QR. Its sample also has an unexplained `terminal_label` field. — [Event List](https://developer.gobiz.com/docs/api/event-list)
- The GET endpoint needs a known transaction ID, and no list endpoint is documented. — [Payment Integration](https://developer.gobiz.com/docs/api/payment-integration/)

### Inferences
- Plan as if only API-created QRs are reported. Static-QR payments have no order_id from the cashier, so could not be matched to a sale reliably even if events were sent.

### Gaps
- Needs a direct answer from GoPay/GoBiz: "Does payment.transaction.settlement fire for our printed static QRIS?"

## 3. Hosts, credentials, sandbox

### Takeaway
Hosts are published, and sandbox credentials are self-serve, but the portal says it currently supports only GoFood. Self-serve QRIS testing is therefore not confirmed. This is the biggest obstacle found.

### Cited Findings
- Sandbox: API `https://api.partner-sandbox.gobiz.co.id/`, OAuth `https://integration-goauth.gojekapi.com`. Production: API `https://api.gobiz.co.id/`, OAuth `https://accounts.go-jek.com`. — [API intro](https://developer.gobiz.com/docs/api/intro/)
- CONFLICT: payment samples use a different sandbox host, `https://api.sandbox.gobiz.co.id`. — [Create Payment Transaction](https://developer.gobiz.com/docs/api/payment-integration/create-transaction)
- "Currently, GoBiz Developer Portal only support GoFood API for GoFood merchants who want to integrate host-to-host... (Direct Integration)". Login needs an existing GoBiz account with the owner role. Generated credentials have "all scopes required for your GoFood direct integration". The test outlet is built from the main outlet's menu and requires an active GoFood product and menu to fetch it. — [Introducing the portal](https://developer.gobiz.com/docs/docs/introducing-to-gobiz-developer-portal)
- CONFLICT: the same site markets payment APIs ("Create dynamic QR codes", "Auto-sync transactions") and invites in-house tech teams to work with its integration specialist. — [Payment product page](https://developer.gobiz.com/payment)
- Portal terms (v01.2022) say registered GoBiz users can self-serve sandbox credentials and a sandbox webhook URL. The demonstrations they list are content sync and order management, not payments. — [Portal terms](https://app.gobiz.com/files/terms-and-condition/gobiz-developer-portal-v01.2022)
- Production credentials are used after sandbox testing is completed successfully. — [Getting Started](https://developer.gobiz.com/docs/docs/getting-started)

### Inferences
- Prefer `api.partner-sandbox.gobiz.co.id`, the host in both general pages, and ask support about the other. On 2026-12-22 both names resolved in DNS to the same address (own lookup, no request sent), which does not prove they behave the same.
- A QRIS-only shop probably needs GoBiz staff to enable payment scopes.

### Gaps
- Not stated: whether QRIS works in sandbox, how to simulate a payment there, or how production credentials are issued and by whom.

## 4. Eligibility, documents, approval, contacts

### Takeaway
On paper an individual owner can integrate directly, and GoPay Merchant accepts individuals. Whether GoBiz will enable the payment API for a single small outlet is not stated.

### Cited Findings
- Direct Integration is for "a GoBiz merchant" accessing features "directly from your own system". Facilitator is for POS providers or order aggregators. — [API intro](https://developer.gobiz.com/docs/api/intro/)
- Portal terms define Merchant as an individual or business entity ("individu atau badan usaha") using the API with its own device; "Mitra Usaha" is a POS/aggregator business. — [Portal terms v01.2022](https://app.gobiz.com/files/terms-and-condition/gobiz-developer-portal-v01.2022)
- Integration is allowed only via the portal's activation page or MAM's official team, on phones, tablets, POS devices, secure web apps or other devices they specify. — [Portal terms v01.2022](https://app.gobiz.com/files/terms-and-condition/gobiz-developer-portal-v01.2022)
- GoPay terms also cover "badan hukum atau perorangan" (legal entity or individual). — [GoPay Merchant terms](https://gopay.co.id/terms-and-condition/qris-gopay-merchant)
- GoPay Merchant QRIS sign-up needs an active phone number, owner's KTP, business name/address/type, and an active bank account. (undated) — [GoPay help](https://gopay.co.id/bantuan-merchant/qris-merchant/syarat-mendaftar-qris)
- An outlet not registered for integration gets an error: "The outlet is not yet registered for integration. Please contact the support team." — [API intro](https://developer.gobiz.com/docs/api/intro/)
- The self-link API with product name `payment` is in a section meant for facilitators; direct integrators "may proceed without" it. — [Linking Outlets](https://developer.gobiz.com/docs/docs/food-integration/steps-on-linking-outlets)
- Integration duration "will vary depending on your specific business requirements, technical infrastructure, and commitment". — [Payment product page](https://developer.gobiz.com/payment)
- Integration contact: a web form. — [Contact Us](https://developer.gobiz.com/contact-us)
- GoPay Merchant support: merchant@gopay.co.id, call center 1500729, in-app Help. — [GoPay Merchant support](https://gopay.co.id/support-merchant)

### Inferences
- No website requirement was found in the pages read. A webhook still needs a public HTTPS address; polling would not.

### Gaps
- Not stated: API-specific documents, minimum size/volume, approval steps, approval time, or whether a GoPay Merchant account without GoFood can log in to the developer portal.

## 5. Cost, MDR and payout

### Takeaway
No API, setup or monthly fee is published, but no page says the API is free either. MDR is 0% up to Rp500,000 for micro businesses and 0.3% above that; whether this applies identically to API-created QRIS is not stated outright.

### Cited Findings
- No price or fee appears on the payment product page or in the payment docs. — [Payment product page](https://developer.gobiz.com/payment), [Payment Integration](https://developer.gobiz.com/docs/api/payment-integration/)
- Micro (UMI): 0% up to Rp500,000, 0.3% above. Small, medium and large: 0% up to Rp100,000 from 2026-10-01, 0.7% above. Merchants may not pass MDR on to customers. (dated 2026-09-18) — [GoPay MDR article](https://gopay.co.id/blog/mdr-0-persen-untuk-transaksi-qris-usaha-mikro)
- GoPay's landing page dates the micro 0% rate from 2024-12-01. — [GoPay Merchant](https://gopay.co.id/merchant)
- Micro criteria CONFLICT: terms v01.2024 say net assets up to Rp50 million or annual sales up to Rp300 million; the MDR applies to each transaction at the registered outlet, and DAB (the GoPay company) may review the status and change the rate without prior consent. — [Micro MDR terms](https://app.s.gobiz.com/files/terms-and-condition/gopay-merchant-qris-mdr-tnc-v01.2024). The 2026-09-18 article instead cites business capital up to Rp1 billion, and says income above Rp300 million a year does not qualify. — [GoPay MDR article](https://gopay.co.id/blog/mdr-0-persen-untuk-transaksi-qris-usaha-mikro)
- Payout (dated 2026-10-12): no extra payout fee; minimum Rp10,000 for all methods. — [GoPay payout article](https://gopay.co.id/blog/pencairan-uang-qris)
- Payout timing: hourly automatic (except 00:00-03:00, including weekends and holidays), which the search summary of this page ties to GoPay or GoPay Tabungan Usaha accounts; same day at a chosen time for partner banks; next day or next working day at 04:00 WIB for other banks. — [GoPay payout article](https://gopay.co.id/blog/pencairan-uang-qris)
- An older article (2025-07-07) says payouts are not processed on weekends and public holidays. The newer article is preferred. — [New merchant guide](https://gopay.co.id/blog/panduan-lengkap-untuk-mitra-gopay-merchant-baru)
- DAB may introduce other fees or change MDR with prior written notice. — [GoPay Merchant terms](https://gopay.co.id/terms-and-condition/qris-gopay-merchant)

### Inferences
- The micro MDR terms cover every transaction at the registered outlet with no exception for API-created QRIS, so the same rate probably applies. Get this in writing.
- The sample `qris_string` contains the text "UMI", which is consistent with micro merchants using the API. It is sample data, not proof.

### Gaps
- Not stated: API fee (or a promise of none), and MDR or free payout specifically for API-created QRIS.

## 6. Contract terms and risk

### Takeaway
GoPay can hold funds or stop service at its own discretion. Bots, scraping, reverse engineering and certain unofficial access are prohibited. The terms read do not mention reading phone notifications or converting a static QR to dynamic, so those are a risk, not an expressly named violation.

### Cited Findings
**GoPay Merchant terms** (page sections published 2023-10-03 per page data; app.gobiz.com copy is labelled [v12.2021](https://app.gobiz.com/files/terms-and-condition/gopay-v12.2021))
- DAB may hold, suspend, refuse or deduct settlement funds, including for breaches or at the request of other payment issuers for fraud, refund or chargeback. — [GoPay Merchant terms, s.8](https://gopay.co.id/terms-and-condition/qris-gopay-merchant)
- On indicated or proven fraud, including "suspicious transactions", DAB may at its own discretion immediately hold funds, stop service temporarily or permanently, and charge damages. Appeal evidence is due within 7 calendar days of being required. — [s.16](https://gopay.co.id/terms-and-condition/qris-gopay-merchant)
- DAB may stop the service temporarily or permanently, immediately, at its own discretion. — [s.21](https://gopay.co.id/terms-and-condition/qris-gopay-merchant)
- No surcharge and no minimum payment amount may be imposed on customers. The merchant handles refund claims first, must have a refund policy, and must keep transaction proof for at least 9 months. — [ss.6, 9](https://gopay.co.id/terms-and-condition/qris-gopay-merchant)
- Prohibited (s.14): copying, modifying or reverse engineering any part of the GoPay system; automated programs or scripts "that may" make several server requests per second or burden the system; scraping or data mining; and unofficial access to (a) damage or endanger the system or (b) build a competing product. — [s.14](https://gopay.co.id/terms-and-condition/qris-gopay-merchant)
- Transaction data may be used only to complete transactions. — [s.14](https://gopay.co.id/terms-and-condition/qris-gopay-merchant)

**Developer portal terms (v01.2022, PT Multi Adiprakarsa Manunggal)**
- Integrating GoBiz API other than through the portal activation page or official team is a breach. MAM may refuse or limit access. — [Portal terms, arts. 2-3](https://app.gobiz.com/files/terms-and-condition/gobiz-developer-portal-v01.2022)
- Provided "as is", with no liability for delays or delivery failures. Similar bans on bots, scraping and reverse engineering apply. — [Portal terms, arts. 4-5](https://app.gobiz.com/files/terms-and-condition/gobiz-developer-portal-v01.2022)

### Inferences
- Calling the private endpoints of the GoPay Merchant app or dashboard, or scraping them, is clearly risky under s.14.
- Reading the owner's own phone notification makes no request to GoPay's servers, so the bot/scraping wording fits it poorly. It remains unsupported, and GoPay's broad discretion to suspend still applies.
- Editing the static QR payload to add an amount is not named. It could arguably fall under "modifying" the GoPay system. This is a reading of the text, not legal advice.

### Gaps
- No official statement found on notification readers or static-to-dynamic conversion, and one search found no report of account blocks for them. The separate operating procedure (SOP) that the terms make binding was not found publicly and may contain such rules.
- No newer GoPay Merchant terms were found; the in-app version could differ.

## 7. Questions to send GoBiz / GoPay

### Takeaway
Six answers decide whether this route is usable.

### Cited Findings
- Channels: [integration form](https://developer.gobiz.com/contact-us) and [merchant support](https://gopay.co.id/support-merchant).

### Inferences
1. Can an individual with one outlet and no GoFood get `payment:transaction:read/write` by direct integration?
2. Any setup, monthly or per-transaction API fee?
3. Do our current MDR and free payout apply to API-created QRIS?
4. Does the settlement webhook also fire for our printed static QRIS?
5. Which sandbox host is correct, and how is a QRIS payment simulated?
6. Are there cancel/refund/shorter-expiry options, and what is the GET polling limit?

### Gaps
- None beyond those listed above.
