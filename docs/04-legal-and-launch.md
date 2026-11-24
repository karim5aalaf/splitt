# Splitt — Legal documents, consent and launch checklist

## The documents (English + Arabic, in `backend/src/legal/`)

| Document | Who accepts | File |
|----------|-------------|------|
| Terms of Use (29 sections) | Passengers and drivers | `terms.js` |
| Privacy Policy (12 sections, Egypt's Personal Data Protection Law No. 151/2020) | Passengers and drivers | `privacy.js` |
| Driver Partner Agreement (14 sections) | Drivers | `driverAgreement.js` |

What the Terms cover:
- Splitt is a technology platform and drivers are independent.
- Eligibility (18+), identity verification, the previous-day booking rule, matching by consent, fixed checkpoints and seating.
- Fares (50/50, no passenger fee, fixed EGP 5 driver fee), cash and wallet payment, holds and refunds.
- Cancellations and the owner's **no-show rule**, and rides with no driver.
- Conduct and a zero-tolerance harassment policy, SOS and trip sharing, ratings.
- Prohibited use, suspension, lost items, insurance.
- A liability limit (with consumer-law carve-out), indemnity, intellectual property, communications consent, force majeure, changes to the Terms.
- Egyptian law, Cairo courts and a complaints process.

## How consent works in the app

- **At sign-up**, the user ticks "I have read and accept the Terms of Use and the Privacy Policy". Drivers also tick the Driver Partner Agreement. Each document can be read from that screen, and the server refuses registration without the ticks.
- **Evidence**: each acceptance is saved in `legal_acceptances` with the document, version, date and time, IP address and device.
- **Updates**: when you change a document, bump its `version` in `backend/src/legal/index.js` (also update `config.termsVersion` for the Terms).
  - Every user then sees "We have updated our terms" and must accept before booking or driving.
  - The server enforces this too, with the error `LEGAL_ACCEPTANCE_REQUIRED`.
- **Profile → Legal** shows which versions the user accepted and when.

## Before launch — the company must

1. **Fill in the placeholders** marked `[...]` in all three documents: legal name, commercial registration, tax card, address, support and privacy contacts, effective date, and the drivers' minimum age.
2. **Have an Egyptian lawyer review the documents.** They are a solid draft, not legal advice.
3. **Get the licences.** Terms alone don't make the business legal:
   - an operating licence for passenger transport via apps under **Law No. 87 of 2018** and its executive regulations;
   - registration and licensing with the **Personal Data Protection Center** under Law No. 151 of 2020;
   - drivers' licences and permits as that law requires;
   - a contract with a licensed **payment provider** before turning off sandbox payments.
4. Register the company for tax and keep ride and payment records (the app already keeps them).
