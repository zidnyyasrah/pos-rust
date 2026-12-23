# QRIS fee (MDR) rules in Indonesia, as of 22 December 2026

Labels: [OFFICIAL] = Bank Indonesia (BI), tax office or regulation text; [PROVIDER] = bank or gateway about its own service; [THIRD-PARTY] = media, blog or legal site. Some pages were read through a summarising fetch tool, so quotes are short; the BI regulation PDFs (PBI 23/6/2021, PBI 10/2025, PADG 32/2025, PADG 21/18/2019, PADG 3/2025) were read as extracted text.

## 1. Exact MDR tiers since 1 October 2026, and is the fee on the full amount?

### Takeaway
UMI (micro) pays 0% up to and including Rp500.000 per sale and 0,3% above it. UKE/UME/UBE pay 0% up to Rp100.000 and 0,7% above it. One third-party source says the fee above the threshold is on the whole amount; no BI page found says so explicitly.

### Cited Findings
- [OFFICIAL, 17 Aug 2026] BI press release No. 28/159/DKom: from 1 October 2026, 0% continues for UMI up to Rp500.000 and is extended to all merchant categories up to Rp100.000 — [BI](https://www.bi.go.id/id/publikasi/ruang-media/news-release/Pages/sp_2815926.aspx)
- [OFFICIAL, published 13 Oct 2026, updated 19 Oct 2026] BI tariff table — [BI Cerita BI](https://www.bi.go.id/id/publikasi/ruang-media/cerita-bi/pages/mdr-qris.aspx):

| Category | Up to threshold | Above threshold |
|---|---|---|
| UMI (micro) | 0% up to Rp500.000 | 0,3% |
| UKE, UME, UBE (small, medium, large) | 0% up to Rp100.000 | 0,7% |
| Education | 0% up to Rp100.000 | 0,6% |
| Fuel stations (SPBU) | 0% up to Rp100.000 | 0,4% |
| BLU, PSO, G2P, P2G and social donations | 0% | 0% |

- [PROVIDER, 1 Sep 2026] BCA publishes the same regular-merchant tiers and says they cover static, dynamic and API-integrated QRIS — [BCA](https://www.bca.co.id/id/informasi/news-and-features/2026/09/01/18/50/informasi-penyesuaian-merchant-discount-rate-mdr-transaksi-qris)
- [OFFICIAL but outdated] BI's general QRIS page, as fetched, still showed a flat 0,7% for UKE/UME/UBE. Use the October 2026 page above instead — [BI QRIS page](https://www.bi.go.id/id/fungsi-utama/sistem-pembayaran/ritel/kanal-layanan/qris/default.aspx)
- [THIRD-PARTY, 14 Dec 2026] "Jika nilai transaksi melewati ambang batas, tarif MDR dikenakan atas seluruh nilai pembayaran, bukan hanya selisihnya." Example: a small business pays Rp0 on Rp100.000 but Rp707 on Rp101.000. The exemption is per transaction, not based on total turnover — [Mekari Jurnal](https://www.jurnal.id/id/blog/blog-mdr-qris/)

### Inferences
- Calculated from the tiers, assuming the whole-amount reading:

| Sale | UMI | UKE/UME/UBE |
|---|---|---|
| Rp50.000 | Rp0 | Rp0 |
| Rp100.000 | Rp0 | Rp0 |
| Rp150.000 | Rp0 | Rp1.050 |
| Rp500.000 | Rp0 | Rp3.500 |
| Rp600.000 | Rp1.800 | Rp4.200 |

- For typical small baskets, category matters mainly for sales between Rp100.001 and Rp500.000: 0% for UMI, 0,7% for the rest.
- BI's wording ("transactions above Rp500.000: 0,3%") fits the whole-amount reading, but this is an interpretation.

### Gaps
- No BI worked example was found confirming whole amount versus excess only. A real settlement line for a sale just above the threshold would settle it.
- Rounding rules were not found.

## 2. Who counts as UMI, who assigns it, and how does it change?

### Takeaway
Unresolved officially. BI's public pages name the categories without a turnover test. The Rp300 million figure comes from the older UU 20/2008 criteria and is still published by a QRIS acquirer alongside the October 2026 tariffs; Rp2 billion is the general MSME test in PP 7/2021. No BI/ASPI/PTEN document was found adopting Rp2 billion for QRIS.

### Cited Findings
- [OFFICIAL] BI's October 2026 MDR page lists UMI/UKE/UME/UBE without size criteria — [BI](https://www.bi.go.id/id/publikasi/ruang-media/cerita-bi/pages/mdr-qris.aspx)
- [PROVIDER, PDF created 7 Aug 2023] Bank Sampoerna says merchant categories follow "spesifikasi QRIS yang sudah dikeluarkan lembaga standar": UMI = assets Rp0–50 million, turnover Rp0–300 million; UKE = turnover above Rp300 million to Rp2,5 billion; UME = above Rp2,5 billion to Rp50 billion — [Bank Sampoerna FAQ](https://www.banksampoerna.com/uploads/img/upload/files/SMM-id.pdf)
- [PROVIDER, undated, but carries the October 2026 tariffs] Another Bank Sampoerna page gives the same limits, names UU No. 20/2008 as the basis, and words the test as net worth up to Rp50 million OR annual sales up to Rp300 million, excluding business land and buildings — [Bank Sampoerna API Merchant QRIS](https://www.banksampoerna.com/article/API-Merchant-QRIS)
- [THIRD-PARTY legal site, 28 Jan 2026] PP 7/2021 Article 35: micro = capital up to Rp1 billion (excluding land and buildings; used for establishing/registering a business), or annual sales up to Rp2 billion (used for MSME facilities, protection and empowerment) — [Hukumonline](https://www.hukumonline.com/klinik/a/kriteria-umkm-terbaru-lt697a59963bdc9/)
- Major acquirers use the labels without publishing a turnover limit — [BCA](https://www.bca.co.id/id/bisnis/produk/penerimaan-bisnis/qris-bisnis), [Bank Mandiri](https://bankmandiri.co.id/en/qris)
- [PROVIDER, 13 Jan 2025] GoPay says a merchant can register its business as Usaha Mikro (UMI) in the GoPay Merchant app to get 0% up to Rp500.000; it gives no criteria — [GoPay](https://gopay.co.id/blog/apakah-transaksi-qris-kena-ppn)
- [THIRD-PARTY, 19 Aug 2026] The policy applies according to the category already registered at each payment provider (PJP). Some small merchants are registered in the wrong category (for example UME instead of UMI) and are advised to check it in the provider's app — [UKM Indonesia](https://ukmindonesia.id/baca-deskripsi-posts/bi-gratiskan-biaya-mdr-qris-ini-alasan-tunggu-oktober-2026)
- [OFFICIAL] BI describes the provider as the party that collects business data, verifies it and creates the Merchant ID — [BI QRIS page](https://www.bi.go.id/id/fungsi-utama/sistem-pembayaran/ritel/kanal-layanan/qris/default.aspx)

### Inferences
- The conflict looks like two different legal tests, not one side misreporting: Rp300 million = UU 20/2008 figures carried into QRIS documentation; Rp2 billion = the later general MSME criteria.
- Safest planning: below Rp300 million a year fits both tests. Between Rp300 million and Rp2 billion, UMI status is uncertain and depends on the provider. Above Rp2 billion fails both on sales.
- Rp300 million a year is only about Rp25 million a month, or about Rp820.000 a day, so an ordinary shop could exceed it.
- The provider assigns the category in practice, from data given at onboarding.

### Gaps
- The QRIS specification itself (ASPI) was not found publicly, so it is unconfirmed whether its criteria were updated after PP 7/2021.
- No official rule was found on how often, when or on what trigger a merchant is reclassified, nor on whether turnover means QRIS sales or all sales.
- GoPay/GoBiz and Midtrans turnover criteria for UMI were not found; ask them in writing.

## 3. May a provider charge a separate fee on 0% transactions, and which category do aggregators use?

### Takeaway
Some providers openly do (DOKU, majoo). Current BI rules (in force since 31 March 2026) let a provider set its own pricing as long as it does not conflict with BI's pricing policy, and require price transparency. No rule was found saying whether a processing fee on a 0% MDR sale conflicts, so legality is not settled.

### Cited Findings
- [PROVIDER, fetched 22 Dec 2026] DOKU: up to Rp100.000, 0% plus "Processing Fee Rp1,000 (ex. VAT), effective 1 November 2026"; above Rp100.000, 0,7% with processing fee Rp0. "Existing merchants remain subject to their respective pricing arrangements" — [DOKU pricing](https://www.doku.com/pricing)
- [PROVIDER, for 1 Oct 2026] majoo: a 0,7% majoo Pay fee still applies on 0% MDR transactions, described as "terpisah dari MDR QRIS" (separate from QRIS MDR), charged to the merchant — [majoo](https://majoo.id/blog/detail/pembaruansyaratketentuanmajoopaymulai1oktober2026)
- [PROVIDER, updated 11 Nov 2025, before the new tariffs] Midtrans lists 0,7% per successful transaction for "regular-type merchants", with no separate UMI rate shown; other merchant types must contact Midtrans — [Midtrans docs](https://docs.midtrans.com/docs/what-is-the-applicable-transaction-fee-for-qris)
- [OFFICIAL] PADG 21/18/PADG/2019 Art. 9(1): BI sets the scheme and fee of QRIS transaction processing; the elucidation gives MDR as an example. Art. 17(b): providers and switching agencies must ensure the BI fee scheme is fulfilled — [BI, English translation](https://www.bi.go.id/en/publikasi/peraturan/Documents/PADG_211819.pdf)
- [OFFICIAL] PADG 3/2025 (19 Feb 2025), the third amendment, does not list Articles 9 or 17 among those it changes — [PADG 3/2025](https://www.bi.go.id/id/publikasi/peraturan/Documents/PADG_032025.pdf)
- [OFFICIAL, issued 24 Dec 2025, in force 31 Mar 2026] PBI 10/2025 Arts. 15-16: BI sets pricing policy, including provider-to-merchant fees (the elucidation names MDR); providers must follow it; where BI has set no policy, a provider may set its own pricing; prices must be transparent — [PBI 10/2025](https://www.bi.go.id/id/publikasi/peraturan/Documents/PBI-102025.pdf)
- [OFFICIAL, in force 31 Mar 2026] PADG 32/2025 Art. 49: parties cooperating with a provider must also comply; "PSP dapat menetapkan skema harga (pricing) sepanjang tidak bertentangan dengan kebijakan skema harga (pricing) Bank Indonesia". The elucidation of Art. 48 names QRIS MDR as an example of BI pricing policy — [PADG 32/2025](https://www.bi.go.id/id/publikasi/peraturan/Documents/PADG-322025-Rev.pdf)
- [OFFICIAL] PBI 23/6/PBI/2021 was not revoked outright: PBI 10/2025 Art. 184 keeps it and its implementing rules in force where they do not conflict — [PBI 10/2025](https://www.bi.go.id/id/publikasi/peraturan/Documents/PBI-102025.pdf)

### Inferences
- Two readings are possible: (a) BI's fixed scheme leaves no room for another per-transaction processing fee; (b) the gateway or software service is separate from MDR, so the provider may price it itself under PADG 32/2025 Art. 49(2), if it is transparent. Nothing found settles it. Public pricing by DOKU and majoo shows the practice exists, not that BI approved it.
- With 11% effective PPN, DOKU's fee is about Rp1.110 per sale: about 3,7% of a Rp30.000 sale and 1,1% of a Rp100.000 sale. For small baskets that costs more than the old 0,7%.
- "MDR 0%" therefore does not guarantee a total cost of 0%. Ask each provider for the total deduction per sale, including platform, processing, payout and PPN.

### Gaps
- The BI decision or letter implementing the October 2026 MDR change was not found publicly; it may answer this question.
- No evidence was found that aggregators typically register merchants under their own category. Midtrans's documented 0,7% default does not prove that; ask whether a merchant can be registered as UMI under its own NMID.
- Whether Midtrans updated its fees after 1 October 2026 is not shown on the page read.

## 4. Is a buyer surcharge prohibited, and is PPN charged on MDR?

### Takeaway
Yes to both. A merchant may not add the provider's fee to the buyer's bill. PPN applies to the MDR, not to the sale amount, so it is Rp0 when the MDR is 0%.

### Cited Findings
- [OFFICIAL] PBI 23/6/PBI/2021 Art. 52(1): "Penyedia Barang dan/atau Jasa dilarang mengenakan biaya tambahan (surcharge) kepada Pengguna Jasa atas biaya yang dikenakan oleh PJP". Art. 52(2): the provider must ensure merchants comply. The elucidation of Art. 51(2) lists surcharging as a harmful act, and Art. 51 allows a provider to propose a merchant for a blacklist — [PBI 23/6/2021](https://www.bi.go.id/elicensing/helps/PBI_230621%20Penyedia%20Jasa%20Pembayaran.pdf)
- [OFFICIAL, in force 31 Mar 2026] The ban still stands under the new framework. PBI 10/2025 Art. 61(a) requires providers to stop or not renew cooperation over harmful acts, and its elucidation lists merchant surcharging as an example — [PBI 10/2025](https://www.bi.go.id/id/publikasi/peraturan/Documents/PBI-102025.pdf). The PADG 32/2025 elucidation also describes compliance as the merchant not charging a surcharge for the provider's fee — [PADG 32/2025](https://www.bi.go.id/id/publikasi/peraturan/Documents/PADG-322025-Rev.pdf). PBI 23/6/2021 stays in force where it does not conflict (Art. 184)
- [OFFICIAL statement via media, Oct 2024] BI Deputy Governor Filianingsih Hendarta cited Art. 52; providers must stop working with merchants that surcharge — [Katadata](https://katadata.co.id/amp/finansial/makro/6710a9787ef30/bank-indonesia-larang-pedagang-bebankan-biaya-qris-ke-konsumen-ini-sanksinya/)
- [OFFICIAL, Oct 2026] MDR "ditanggung oleh merchant dan tidak boleh dibebankan kepada konsumen" — [BI](https://www.bi.go.id/id/publikasi/ruang-media/cerita-bi/pages/mdr-qris.aspx)
- [OFFICIAL statement via media, 23 Dec 2024] Tax office (DJP): the PPN base is the MDR collected from the merchant; set in PMK 69/2022, effective 1 May 2022 — [DDTC](https://news.ddtc.co.id/berita/nasional/1807752/begini-penjelasan-djp-terkait-pembayaran-via-qris-dan-aturan-ppn-nya)
- [OFFICIAL statement via media, 30 Dec 2024] BI: PPN on the MDR of a 0% micro transaction is Rp0 — [DDTC](https://news.ddtc.co.id/berita/nasional/1807874/mdr-nol-persen-bi-jamin-tidak-ada-ppn-atas-qris-usaha-mikro)
- [THIRD-PARTY, 14 Dec 2026] The effective PPN rate for non-luxury services is 11% of the fee: MDR of Rp1.750 gives PPN of about Rp193 — [Mekari Jurnal](https://www.jurnal.id/id/blog/blog-mdr-qris/)

### Inferences
- If PPN is added on top, the effective costs are about 0,333% (UMI above Rp500.000) and 0,777% (others above Rp100.000).
- A separate fee such as DOKU's attracts PPN even when the MDR is 0%; DOKU itself quotes it "ex. VAT".

### Gaps
- Whether GoPay Merchant or Midtrans adds PPN on top of the quoted MDR or includes it was not confirmed.
- The PMK 69/2022 text was not read directly.

## 5. Is there an official rule about turning your own static QRIS into one with the amount filled in?

### Takeaway
No rule was found that names this practice, either to ban or to allow it. The regulations do suggest that QRIS codes are meant to be issued inside the licensed system, so it is a grey area.

### Cited Findings
- [OFFICIAL] PADG 3/2025, elucidation of Art. 3: static and dynamic codes are distinguished by how they are issued. A static code is issued before any transaction, is reusable and generally holds only merchant identity. A dynamic code is issued when a transaction exists, serves that one transaction only and generally includes the amount — [PADG 3/2025](https://www.bi.go.id/id/publikasi/peraturan/Documents/PADG_032025.pdf)
- [OFFICIAL] PADG 21/18/PADG/2019, elucidation of Art. 10(1)(d): the National Merchant Repository (NMR) administrator's duties include to "generate static QRIS to be used in QRIS Merchants". Art. 17(a): providers must ensure all processing follows the QRIS technical and operational specifications. Art. 11: a provider processing QRIS needs BI approval — [BI, English translation](https://www.bi.go.id/en/publikasi/peraturan/Documents/PADG_211819.pdf)
- [OFFICIAL] BI describes dynamic QRIS as issued through a device such as an EDC machine or smartphone, with the merchant entering the amount first — [BI QRIS page](https://www.bi.go.id/id/fungsi-utama/sistem-pembayaran/ritel/kanal-layanan/qris/default.aspx)

### Inferences
- A locally edited static code still points to the same merchant, but no provider issued it as a one-time dynamic code. It gives no transaction ID, expiry or payment confirmation of its own.
- The obligations found fall on providers. The practical risk for a merchant is more likely a breach of provider terms, rejection by some payment apps, or account review than a named penalty. This is not legal advice.
- The absence of a rule in this search is not proof that it is allowed.

### Gaps
- The QRIS specification (ASPI) and provider merchant agreements may address modification; neither was read here. Written confirmation from GoPay Merchant is the best check.

## 6. Documents and tax matters for registering

### Takeaway
An individual can reportedly register for GoPay Merchant with a KTP, selfie, phone number, business data and bank account; NIB and NPWP requirements vary by provider. Individuals pay 0,5% final income tax only on annual turnover above Rp500 million, whether paid by cash or QRIS.

### Cited Findings
- [THIRD-PARTY, 30 Jul 2026] GoPay Merchant sign-up: original KTP, selfie, a phone number not already registered with GoPay Merchant, business data (name, address, type) and a bank account. NIB and NPWP are not listed — [JawaPos](https://www.jawapos.com/ekonomi/2607300412/cara-daftar-qris-online-lewat-gopay-merchant-agar-bisnis-cepat-terhubung)
- [PROVIDER, comparison] BCA QRIS: KTP-el for individuals; NPWP if you have one; for static QRIS, applicants without NIB, TDP or a business licence can submit a photo of the business location — [BCA](https://www.bca.co.id/id/bisnis/produk/penerimaan-bisnis/qris-bisnis)
- [PROVIDER, comparison, 2023] Bank Sampoerna asks merchants for KTP and NPWP plus supporting documents — [Bank Sampoerna](https://www.banksampoerna.com/uploads/img/upload/files/SMM-id.pdf)
- [OFFICIAL] BI does not list fixed documents; the merchant completes whatever the provider requests — [BI QRIS page](https://www.bi.go.id/id/fungsi-utama/sistem-pembayaran/ritel/kanal-layanan/qris/default.aspx)
- [THIRD-PARTY, 19 Nov 2026] PP 20/2026 (effective 22 April 2026): individuals keep the 0,5% final rate with no end date while turnover is at most Rp4,8 billion a year; the first Rp500 million of annual turnover is not taxed — [OnlinePajak](https://www.online-pajak.com/?p=70945)

### Inferences
- Example: Rp600 million annual turnover for an individual gives 0,5% x Rp100 million = Rp500.000 of final income tax for the year.
- The tax limits (Rp500 million and Rp4,8 billion) are separate from the QRIS category limits (Rp300 million or Rp2 billion). They should not be mixed.
- QRIS creates a clear sales record, but the income tax depends on total turnover, not payment method.

### Gaps
- The DJP pages and PDF on PP 20/2026 returned 404 when fetched, so the tax rules above rest on a third-party summary that itself notes sources differ on transition rules.
- Official GoPay/GoBiz and Midtrans document lists were not confirmed here. [GoPay's own registration page](https://gojek.com/merchant/cara-daftar-gopay) lists no documents.
- Whether an NIB is legally mandatory for this shop was not researched to an official source.
