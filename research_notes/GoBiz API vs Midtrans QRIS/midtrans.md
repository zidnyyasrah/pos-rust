# Midtrans for automatic QRIS payment confirmation in a self-built cashier app

Research date: 2026-12-22. "(upd. DATE)" is the `updatedAt` date Midtrans' own docs page carries; it marks the last edit, not proof every line was re-checked then. "Accessed" means the page shows no date. All sources are official Midtrans/GoPay/Bank Indonesia pages unless marked third-party. Nothing was tested: no signup, no API call.

## How does the API flow work (charge, QR, status, webhook, expiry, cancel, refund, late payment)?

### Takeaway
The backend charges a fixed amount, shows a dynamic QR, and gets a webhook when the customer pays (stated: up to 20 s for settlement). A get-status call is the fallback, not faster than about every 10 s. This fully covers automatic confirmation.

### Cited Findings
**Charge and QR**
- `POST https://api.midtrans.com/v2/charge`, Basic auth with the Server Key. Minimum body: `payment_type: "qris"` plus `transaction_details` (`order_id`, `gross_amount`). Response: `status_code` 201, `transaction_id`, `transaction_status: "pending"`, `actions[].url` (QR image) and `qr_string` for drawing the QR yourself (upd. 2026-10-24) — [POS integration](https://docs.midtrans.com/docs/gopay-qris-pos-integration)
- Acquirer can be GoPay or ShopeePay (`qris.acquirer`). `generate-qr-code` gives a borderless PNG; `generate-qr-code-v2` gives the ASPI-format QR. The sample on this page omits `qr_string` (upd. 2025-11-10) — [QRIS reference](https://docs.midtrans.com/reference/qris)
- QRIS amount: minimum Rp1, maximum Rp10,000,000; Midtrans may set a lower merchant limit (upd. 2026-03-30) — [Min/max](https://docs.midtrans.com/docs/is-there-a-minimum-and-maximum-transaction-value-that-i-can-charge-with-midtrans)
- Server Key must stay on a backend, never in frontend code — [Technical FAQ](https://docs.midtrans.com/docs/technical-faq)

**Statuses**
- QRIS reference lists `pending`, `settlement`, `expire`, `deny` — [QRIS reference](https://docs.midtrans.com/reference/qris). The POS page adds `cancel` — [POS integration](https://docs.midtrans.com/docs/gopay-qris-pos-integration)
- Full list across all methods: `authorize`, `capture`, `settlement`, `deny`, `pending`, `cancel`, `refund`, `partial_refund`, `chargeback`, `partial_chargeback`, `expire`, `failure`; authorize and chargeback are card-only (upd. 2025-11-11) — [Transaction status](https://docs.midtrans.com/reference/transaction-status)
- Treat as paid only when `transaction_status` = `settlement`, `fraud_status` = `accept`, `status_code` = 200. The customer's success screen is not proof — [POS integration](https://docs.midtrans.com/docs/gopay-qris-pos-integration), [Best practices](https://docs.midtrans.com/reference/best-practices-to-handle-notification)
- A failed attempt inside the payer's app is not reported; status stays `pending` so the customer can retry — [POS integration](https://docs.midtrans.com/docs/gopay-qris-pos-integration)

**Get status and rate limits**
- `GET /v2/{order_id or transaction_id}/status` (upd. 2026-12-07) — [Get status](https://docs.midtrans.com/docs/get-status-api-requests)
- "Not overly use the check status API, for example only retry check status after 10 second"; rely on the webhook first — [POS integration](https://docs.midtrans.com/docs/gopay-qris-pos-integration)
- HTTP 429 exists: "global rate limit is applied to Create Pay Account API and Charge API". No number is given (upd. 2025-11-11) — [Code 4xx](https://docs.midtrans.com/reference/code-4xx)

**Webhooks** (upd. 2026-12-07)
- Expected delivery: settlement up to 20 s, expiry up to 90 s. Timeout 15 s; answer within 5 s. Use HTTPS, a valid (not self-signed) certificate, port 80/443 — [Best practices](https://docs.midtrans.com/reference/best-practices-to-handle-notification)
- Retries by response: 2xx none; 500 once; 503 four times; 400/404 twice; 301/302/303 none; others five times. Intervals 2 min, 10 min, 30 min, 1.5 h, 3.5 h. Duplicates and out-of-order messages are possible — same page
- Verify `signature_key` = SHA512(order_id + status_code + gross_amount + Signature Secret Key) — [Webhooks](https://docs.midtrans.com/docs/https-notification-webhooks). The older QRIS reference (2025-11-10) names `server_key` as the last part instead — [QRIS reference](https://docs.midtrans.com/reference/qris)

**Expiry, cancel, late payment**
- Default QRIS expiry: GoPay 15 min, ShopeePay 5 min, others 15 min (table image, page upd. 2025-11-11) — [Default expiry](https://docs.midtrans.com/docs/default-expiry-time-for-each-payment-method)
- `custom_expiry` works for QRIS; maximum 7 days for GoPay, 5 days for ShopeePay — [Charge](https://docs.midtrans.com/reference/charge-transactions-1). Below 15 min is "not recommended": the expiry scheduler is only reliable from 15 min. Call cancel or expire for faster closing — [POS integration](https://docs.midtrans.com/docs/gopay-qris-pos-integration)
- `POST /v2/{id}/expire` or cancel works on `pending`; a settled payment cannot be cancelled, only refunded — [Expire](https://docs.midtrans.com/reference/expire-transaction), [Cancel](https://docs.midtrans.com/docs/how-can-i-cancel-a-transaction)
- After expiry the transaction "cannot be paid". In the "very rare case" that GoPay deducted the balance but status is `expire`, GoPay refunds the customer automatically; the Midtrans status is final — [POS integration](https://docs.midtrans.com/docs/gopay-qris-pos-integration)

**Refund**
- "For POS transaction, by default refund online via API/dashboard are not allowed"; ask the Midtrans sales PIC or support (upd. 2026-10-24) — [POS integration](https://docs.midtrans.com/docs/gopay-qris-pos-integration)
- General QRIS refunds are supported, full or partial. GoPay acquirer: up to 45 days after settlement on-us (GoPay payer), only 7 days off-us (other apps). Money arrives within 24 h on-us, 15-20 days off-us. ShopeePay: 365 days, not refundable for off-us BCA, BNI, BRI (upd. 2026-04-01) — [Refundable methods](https://docs.midtrans.com/docs/what-payment-method-that-have-refund-feature)
- Refunds need `settlement` status and enough payable balance; the button/API may need activation by support — [How to refund](https://docs.midtrans.com/docs/how-can-i-refund-transaction)

### Inferences
- The cashier app needs a public HTTPS backend for webhooks. With no such server, polling get-status about every 10 s is a documented fallback, not the recommended primary design.
- On a cancelled sale, call cancel/expire, then check status once more, since the customer may have paid in between.
- Plan to refund by cash or transfer until Midtrans confirms API refunds for the account.

### Gaps
- Numeric rate limits: not stated.
- A payment racing with a merchant-triggered cancel/expire on QRIS from other apps: not stated. The auto-refund statement covers GoPay balance only.

## How do the general QRIS API and the "GoPay QRIS POS integration" differ, and who may use the latter?

### Takeaway
They use the same endpoint and request. The POS page is an in-store guide written for "Partners", with one real difference: refunds are off by default. No eligibility rule is published.

### Cited Findings
- The POS page covers "GoPay / QRIS with custom software/hardware/POS/IoT". It calls the integrator "Partner" and says the Server Key is "given by Midtrans Business PIC" (upd. 2026-10-24) — [POS integration](https://docs.midtrans.com/docs/gopay-qris-pos-integration)
- Normal merchants read their own keys in the dashboard under Settings > Access Keys (upd. 2026-12-07) — [Production mode](https://docs.midtrans.com/docs/switching-to-production-mode)
- A Partner account manages several merchant IDs; a Merchant account manages one — [Merchant vs Partner](https://docs.midtrans.com/docs/perbedaan-antara-akun-merchant-dan-akun-partner)
- Prohibited: POS providers "collecting payments on behalf of merchants" and processing for unregistered sub-merchants (upd. 2026-06-04) — [Prohibited businesses](https://docs.midtrans.com/docs/can-all-types-of-businesses-accept-payments-through-midtrans)
- Alternative, GoPay Static QRIS: one printed QR for "bazaars, offline stores", with webhook and email per payment. The customer types the amount; the system sets the order ID. Activation 1 working day, no extra documents, needs GoPay active first (upd. 2025-11-10) — [Static QRIS](https://docs.midtrans.com/docs/gopay-static-qris). An older FAQ says static QRIS cannot be refunded and takes 3-7 working days (upd. 2025-11-11) — [Pengenalan QRIS Statis](https://docs.midtrans.com/docs/pengenalan-qris-statis). The two pages conflict.

### Inferences
- One owner using his own cashier app for his own shop is not the banned "POS provider" case, since he collects only his own sales. The page does not say this explicitly.
- The general API on a normal merchant account is technically enough; a partner account looks unnecessary for one outlet.

### Gaps
- Who may use the POS integration, and whether a normal merchant's in-store use triggers the POS refund block: not stated.

## What does the sandbox offer?

### Takeaway
Free, created at signup, usable before activation, and it has a QRIS simulator.

### Cited Findings
- Sandbox is created automatically at signup and is free (upd. 2026-05-21) — [Sandbox testing](https://docs.midtrans.com/docs/testing-payment-on-sandbox)
- First login opens Sandbox; Production opens only after activation — [Passport](https://midtrans.com/id/passport) (accessed 2026-12-22)
- To test QRIS, paste the QR image URL into the [QRIS Simulator](https://simulator.sandbox.midtrans.com/v2/qris/index) — [Sandbox testing](https://docs.midtrans.com/docs/testing-payment-on-sandbox)
- Never pay a sandbox QR with a real app: Midtrans may be unable to recover the money — same page
- In-app payment failures cannot be simulated; status stays `pending` — [Technical FAQ](https://docs.midtrans.com/docs/technical-faq)

### Inferences
- Signup needs business name, full name, email, phone and password, so the owner can test before sending a KTP.

### Gaps
- Sandbox rate or volume limits: not stated.

## Is an individual shop owner with one physical outlet, a self-built app and no website eligible?

### Takeaway
Individuals are accepted and get QRIS, and a website is not required: a social media page or product catalogue works. Whether Midtrans accepts a purely in-store shop using a private cashier app is not confirmed, and the published contract text is worded around a registered site or mobile app.

### Cited Findings
- Individual documents for the starter pack (bank transfer, GoPay, QRIS): KTP only. NPWP is added only for card payments — [Passport](https://midtrans.com/id/passport) (accessed 2026-12-22). The docs list KTP and NPWP for individuals without that split (upd. 2025-11-11) — [Legal documents](https://docs.midtrans.com/docs/what-are-the-legal-documents-required-for-midtrans-account-registration)
- The new PT Dompet Anak Bangsa terms list for individuals: KTP, a selfie, and a business location photo that is mandatory if the merchant confirms having a physical store. NPWP is not in that list (file dated 2026-12-17) — [New terms PDF, Lampiran A](https://static-assets.midtrans.com/fusion/%5BMerchant%5D%20DAB%20-%20Syarat%20dan%20Ketentuan.pdf)
- No website: a business Facebook/Instagram page, marketplace link or product catalogue is accepted. With only a catalogue, methods are limited to Permata/BNI/BRI VA, Mandiri Bill, QRIS and GoPay (upd. 2025-11-11) — [Website needed?](https://docs.midtrans.com/docs/apakah-saya-harus-memiliki-situs-web-untuk-aktivasi-akun-midtrans)
- The link must open and show goods with rupiah prices — [Website criteria](https://docs.midtrans.com/docs/apa-saja-kriteria-situs-web-atau-aplikasi-untuk-melakukan-registrasi-akun-midtrans), [How to register](https://docs.midtrans.com/docs/bagaimana-cara-mendaftar-menjadi-merchant-midtrans)
- Individuals can use cards, BNI/BRI/Permata VA, Mandiri Bill, GoPay, ShopeePay, QRIS, Alfamart, Akulaku, Kredivo. Not BCA VA, Indomaret, or several online-banking methods (table image, upd. 2025-11-11) — [Individual vs business](https://docs.midtrans.com/docs/perbedaan-metode-pembayaran-yang-tersedia-antara-perorangan-dan-badan-usaha)
- New terms, Pasal 3(5): transactions "hanya dapat dilakukan melalui situs Merchant, dengan alamat URL/mobile apps" named in the merchant form — [New terms PDF](https://static-assets.midtrans.com/fusion/%5BMerchant%5D%20DAB%20-%20Syarat%20dan%20Ketentuan.pdf)
- In-store use is contemplated elsewhere: the POS guide above, and static QRIS printed for the cashier desk (2025-05-28) — [Static QRIS launch](https://midtrans.com/id/blog/lebih-praktis-merchant-kini-bisa-terima-pembayaran-lewat-static-qris-midtrans). The sitemap still lists an "in-store payment" product page, but it returns 404 — [link](https://midtrans.com/id/produk/in-store-payment) (checked 2026-12-22)
- The business email and phone must not already be registered with Midtrans, GoBiz, GoFood or GoPay partner accounts — [Avoiding activation problems](https://docs.midtrans.com/docs/hal-yang-perlu-diperhatikan-untuk-menghindari-kendala-saat-proses-aktivasi-akun), [How to register](https://docs.midtrans.com/docs/bagaimana-cara-mendaftar-menjadi-merchant-midtrans)
- Bank account name should match the KTP — same pages
- Steps: sign up, verify email, open the activation form, enter business data, upload documents, accept the terms, submit. Payments possible "hanya dalam beberapa hari sejak pendaftaran" (within a few days) — [Passport](https://midtrans.com/id/passport)
- If documents are incomplete, Midtrans contacts the merchant within 3 working days. Card activation: 10 working days — [Payout timing](https://docs.midtrans.com/docs/kapan-saya-menerima-dana-transaksi-dari-midtrans), [Passport](https://midtrans.com/id/passport)
- If the same KTP already has QRIS elsewhere, some payments to a Midtrans static QRIS may be routed to the other acquirer and will not appear in Midtrans (upd. 2025-11-11) — [Pengenalan QRIS Statis](https://docs.midtrans.com/docs/pengenalan-qris-statis)

### Inferences
- An owner who already has a GoPay Merchant/GoBiz account needs a different email and phone for Midtrans.
- Best question for support before building: "individual, one physical shop, own cashier app, dynamic QRIS through Core API: accepted, and which URL do I register?"

### Gaps
- Explicit acceptance of an in-store-only individual with a private app: unconfirmed.
- Exact activation time for dynamic QRIS: not stated. Whether the routing warning also affects dynamic QRIS: not stated.

## What does it cost, and is the 0% passed on?

### Takeaway
Midtrans advertises 0.7% per successful QRIS payment with no setup, monthly or API fee. Bank Indonesia's 0% up to Rp100.000 has applied since 1 October 2026 to every merchant category, but no Midtrans page found mentions it, so pass-through on Midtrans is unconfirmed.

### Cited Findings
- Pricing page: QRIS 0.7% per transaction, free setup, fee only on successful payments. Prices exclude PPN "kecuali untuk QRIS, GoPay, dan ShopeePay" (accessed 2026-12-22, undated, still no 0% tier) — [Biaya](https://midtrans.com/id/biaya)
- QRIS fee FAQ: 0.7% for regular merchants, contact Midtrans for special types; last edited 2025-11-10, before the change — [Biaya QRIS](https://docs.midtrans.com/docs/berapa-biaya-transaksi-untuk-qris)
- No implementation or maintenance fee and no extra Core API fee. This older page says all fees exclude PPN (upd. 2025-11-11) — [Harga](https://docs.midtrans.com/docs/berapa-harga-midtrans-payment-service)
- Bank Indonesia from 1 October 2026: micro (UMI) 0% up to Rp500.000, then 0.3%; small/medium/large 0% up to Rp100.000, then 0.7%. The merchant bears MDR and may not charge it to customers (article 2026-10-13, updated 2026-10-19) — [Bank Indonesia](https://www.bi.go.id/id/publikasi/ruang-media/cerita-bi/Pages/mdr-QRIS.aspx)
- GoPay (Midtrans' sister company and QRIS acquirer) applies the new rates to GoPay Merchant — [GoPay help](https://gopay.co.id/bantuan-merchant/qris-merchant/berapa-potongan-biaya-qris) (accessed 2026-12-22). Its article says the change is automatic for registered QRIS merchants, by category (2026-09-01) — [GoPay article](https://gopay.co.id/blog/mdr-qris-0-persen-baru)
- Neither page names Midtrans. The Midtrans deployment notices show nothing on MDR (upd. 2026-04-28) — [Deployment notice](https://docs.midtrans.com/reference/deployment)
- Midtrans shows how to add a "Biaya Transaksi" line for customers, but the example is generic, not QRIS-specific — [Service fees](https://docs.midtrans.com/docs/can-i-charge-service-fees-to-my-customers). For QRIS this conflicts with the Bank Indonesia rule above.
- Refunding carries no extra fee — [Refund fee](https://docs.midtrans.com/docs/will-i-be-charged-for-chargebacks-or-refunds)

**Payout**
- Withdrawing the balance: "Tidak terdapat biaya tambahan" (no extra fee). Minimum Rp10.000 manual, Rp50.000 automatic (upd. 2025-11-10) — [Withdrawal](https://docs.midtrans.com/docs/bagaimana-cara-mencairkan-dana-saya)
- Conflicts: the pricing page lists "Tarik Dana" Rp5.000 per bank transfer, while its English version's text calls that fee "Payouts atau disbursement", a separate product — [Pricing](https://midtrans.com/pricing). An older page lists a "Bank Transfer Fee" if the payout bank differs from Midtrans' (upd. 2025-11-11) — [Receive your fund](https://docs.midtrans.com/docs/receive-your-fund)
- Schedule: manual, or automatic daily/weekly/monthly, working days only. Requests before 11:00 WIB are processed the same day (upd. 2026-04-28) — [Balance page](https://docs.midtrans.com/docs/balance-page-manage-withdraw-your-funds)
- When QRIS money becomes withdrawable: 3 working days after success in the general FAQ (upd. 2025-11-11) — [Payout timing](https://docs.midtrans.com/docs/kapan-saya-menerima-dana-transaksi-dari-midtrans); 2 working days for static QRIS — [Pengenalan QRIS Statis](https://docs.midtrans.com/docs/pengenalan-qris-statis); about H+1 calendar day in the new terms (2026-12-17) — [New terms PDF, Lampiran D](https://static-assets.midtrans.com/fusion/%5BMerchant%5D%20DAB%20-%20Syarat%20dan%20Ketentuan.pdf)
- During the May 2026 holiday, payouts stopped 14-15 May and resumed 18 May — [Notice](https://midtrans.com/id/blog/jadwal-operasional-selama-libur-kenaikan-yesus-kristus-dan-cuti-bersama-2026)

### Inferences
- At 0.7%, Rp100.000 costs Rp700. If Bank Indonesia's rate is applied it costs Rp0. The rule covers every merchant category, so pass-through is likely, but only a written answer or a real settled transaction proves it.
- PPN wording: the current pricing page implies no PPN on top of 0.7%; older docs and the new terms say fees exclude PPN.

### Gaps
- Midtrans' treatment of the 0% tier, and of the UMI rate for individuals: not stated on any page found.
- Any processing fee on top of 0%: none stated, not explicitly ruled out.

## What do the contract terms say?

### Takeaway
Midtrans' service is moving to a new legal entity, PT Dompet Anak Bangsa, with new terms. Those terms allow payouts to be held after a proven breach or on suspicious activity, allow suspension, and allow immediate termination for illegality, fraud or regulator orders. No fixed reserve percentage was found.

### Cited Findings
**How I found the terms**
- No public merchant terms page was found. The terms are emailed at activation and downloadable for only 24 hours — [Passport](https://midtrans.com/id/passport)
- The document below is a 66-page public PDF hosted by Midtrans (server date 2026-12-17). It is linked in the public code of the [dashboard login page](https://dashboard.midtrans.com/register), in a consent screen for existing merchants — [New terms PDF](https://static-assets.midtrans.com/fusion/%5BMerchant%5D%20DAB%20-%20Syarat%20dan%20Ketentuan.pdf)

**Entity change (from that code, read 2026-12-22)**
- Text: all services "will be provided and managed by PT Dompet Anak Bangsa"; "this change will not affect your existing fees, services, or integration". Configured dates: reply by 31 March 2027, effective 1 April 2027 — [dashboard code](https://dashboard.midtrans.com/assets/index-YaXnW7Fd.js)
- If a merchant does not respond: terms signed from November 2019 on continue, and silence counts as acceptance; terms signed up to October 2019 lead to deactivation. Declining ends the agreement — same source
- Searches found no public announcement, so dates may change.

**Main clauses (all from the [New terms PDF](https://static-assets.midtrans.com/fusion/%5BMerchant%5D%20DAB%20-%20Syarat%20dan%20Ketentuan.pdf))**
- Holding funds, Pasal 4(1)(b): if its investigation proves a breach, and with notice, the provider may hold, suspend, cancel, refuse or deduct payouts, including for refund, chargeback, fraud or cash-out cases.
- Suspicious activity, Lampiran D 4(e): payouts may be held on suspicion. The merchant must supply proof; otherwise funds may be returned, held or placed in escrow.
- Suspension, Pasal 7: the provider can stop the system temporarily with notice, for maintenance, legal or compliance concerns, or its own risk policy. Reselling, white labelling or processing for third parties is also a cause.
- Refusal or closure, Pasal 3(7): includes failed due diligence, blacklists, doubtful identity, prohibited business, or other clear risk reasons.
- Term, Pasal 11: one year, renewed automatically unless either side gives 30 days' notice. Curable breaches get 30 days. Immediate termination for illegality, suspected laundering or fraud, or orders from Bank Indonesia or banks. Obligations are settled within 7 working days.
- Merchant duties, Pasal 5: keep transaction proof for at least 24 months. Complaints are handled within 20 working days, extendable by 20.
- Changed business data must be reported within 5 working days, Pasal 3(8).

**Prohibited business**
- 15 categories, including adult goods and nightclubs, gambling, counterfeits, illegal drugs, weapons, cash-out (gestun), Ponzi schemes, and payment collection for unregistered sub-merchants (upd. 2026-06-04) — [Prohibited businesses](https://docs.midtrans.com/docs/can-all-types-of-businesses-accept-payments-through-midtrans)

### Inferences
- A new merchant today probably signs with PT Midtrans, then moves to the new entity around April 2027. Which text a new signup sees now is unknown.
- Letting other shops use the same Midtrans account through the cashier app would breach these rules.

### Gaps
- The current PT Midtrans terms: not public, so not read. The clauses above may differ from them.
- Reserve percentage or maximum hold time: none found in the clauses read (I read the main sections, not all 66 pages closely).
- Reliable third-party reports of held funds or suspensions at Midtrans: one search, none found.
