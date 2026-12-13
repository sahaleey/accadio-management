# ACCADIO Factory and receiving branches

ACCADIO, Caramello and Lavanya receive cake orders. A separate **ACCADIO Factory**
produces and packs cakes for all three. Each order records its receiving branch
and the factory. Orders support customer delivery, counter pickup and a recorded
physical handover to the receiving branch.

Owner oversees all branches and the factory. Each branch Admin manages only that
branch's employees, bookings, receipts and cash settlements. Factory Production
and Packing work on incoming orders from every branch. Only Owner appoints Admins
or changes another management account. Factory ingredient inventory and recipes
are restricted to Owner, factory Admin and factory Production as appropriate.

The Next.js frontend and Fastify backend are separate applications. Only the
backend connects to PostgreSQL. The project has not been deployed to Neon.

For the prepared two-project Vercel deployment, private Neon object storage, data
transfer and remaining live checks, follow [the release guide](docs/DEPLOYMENT.md)
and [.env.production.example](.env.production.example). `npm run release:preflight`
reports missing deployment configuration without printing credentials.

## Run locally

Requires Node.js 22.13+ and npm:

```powershell
npm ci
npm run setup:local
npm run dev
```

Open http://localhost:3000. The initial Owner username is `admin` unless specified
during bootstrap. Follow the private `.local/initial-admin.txt` setup link to
choose a password. There is no default password or public registration.

Existing Owner credentials remain unchanged. Owner can add an ordinary Admin
from **Team & access**, by choosing their branch or ACCADIO Factory. Branch Admin manages accounts in its own workplace. Factory Production accounts
can only be assigned to the factory. Only Owner appoints or manages other
management accounts. The last active Owner cannot be removed.

Setup/reset links are single use and expire after 30 minutes. For trusted local
recovery, `npm run admin:recover -- admin` writes a fresh private link. It works
through the running API's private OS-local connection or with the API stopped;
there is no public HTTP recovery endpoint. It cannot activate suspended accounts.
Remove private credential files after use.

## Database and preview

Without DATABASE_URL, PGlite stores PostgreSQL data in `.local/database`. This
local fallback supports only one process at a time. Use Neon for live persistence.
Back up the database and stop the API cleanly before `npm run db:migrate`.
Never remove a live lock or force-reset a database containing business records.
The runner closes the API over IPC on Ctrl+C so PostgreSQL can checkpoint.
A stale lock is reclaimed only after its owner process is confirmed absent.

Frontend port: 3000. API port: 4000. Both bind to loopback. Use the localhost
frontend URL to match the allowed origin. The frontend proxies `/api/v1/*`.
Build with `npm run build`; run the built applications with `npm run preview`.
Production requires DATABASE_URL and an HTTPS APP_ORIGIN.

## Implemented workflows

- Username/password accounts, Argon2id, opaque server sessions, CSRF protection,
  exact-origin checks, common-password rejection and rate limiting.
- Owner, Admin, Production, Packing and Rider roles; company-wide management
  with independent worker identities and sensitive-action reauthentication.
- Staff search, provisioning, account status changes, role changes, private
  credential links and session revocation. Role changes sign staff out.
- Delivery or counter pickup bookings with up to 12 cake lines, exact paise
  amounts, duplicate review, retry-safe writes and private design images.
- Submission snapshots, Production acceptance, per-line maker assignment,
  preparation records, maker quality checks, releases and controlled reopening.
- Packing physical checks and another employee's independent verification;
  holds and rework preserve history.
- Rider assignment, physical custody, trip progress, recipient handover,
  failed delivery, return inspection and fulfilment completion.
- GPS permission at Rider login; explicit on-duty location sharing, fleet
  map and trails using OpenStreetMap. Off-duty movement is not collected.
- Customer handover codes: local simulation for development; persistent keyed
  verification and an HTTPS SMS bridge adapter for deployment. A real provider
  and bridge must be connected and tested before live delivery verification.
- Advance reports and independent customer payment verification.
- Rider cash/UPI/bank collection reports, available balance after pending
  receipts, outstanding cash by rider and immutable cash handover history.
- Admin/Owner cash receipts, partial handovers with explanations, remaining
  cash liability and duplicate/stale request protection. Cash handover and
  customer payment verification are separate. Rejecting a receipt or failing
  a delivery never silently erases reported cash liability.

Digital collection reports are manual records of business-account transactions;
they are not payment processing or automatic bank confirmation. Rider collection
and cash handover do not change delivery status. Maker releases, actual Rider
custody and independent Packing/payment checks remain attributed to employees.

## ACCADIO-only migration

Migration 012 selects one internal ACCADIO context, retires the generated branch
Admin accounts and disables the unrelated brands. Existing orders, receipts,
preparation records, cash history, credentials and audit records are retained.
Legacy brand/location keys remain internally to preserve foreign-key history;
they are not user-facing configuration or a branch access model. The current branch/factory model is defined by migration 014 below.

## Validation

```powershell
npm run typecheck
npm test
npm run build
npm run test:production-ui
```

API tests run against disposable PostgreSQL engines. Browser QA uses a separate
in-memory API on port 4001 and a built frontend on port 3001, with synthetic
accounts and GPS fixes. It does not modify the persistent development database.

## Ingredients, recipes and stock

Open **Ingredients & recipes** as Owner/Admin to create ingredients and packaging,
set low-stock minimums, receive purchases, record physical counts and wastage,
and create or edit cake recipes. Item units remain fixed after creation. Stock
uses whole grams, millilitres or pieces; entry forms convert kg/litres exactly.
New stock items start at zero. A purchase or opening physical count establishes
actual stock. Purchase references are stock records, not invoice payments.

Recipes define ingredients for one cake at a known weight. Ingredients scale by
cake weight and order quantity, rounding upward to whole base units. Packaging
scales by cake count. Makers explicitly enter the weight in grams; the system
does not guess from free-text cake weight labels.

The assigned Production maker opens **Ingredients & stock usage** on a cake line,
calculates expected ingredients, reviews actual usage and wastage, and confirms
stock deduction. Calculation, booking and cancellation never deduct stock.
Usage plus wastage is deducted atomically; one shortage rolls back the entire
entry. No negative stock is permitted. Additional batches/rework require a reason.
Recipe edits retain versioned snapshots in earlier usage records. Historical
movements cannot be edited; corrections are new purchases, counts or wastage.

Stock tracking is an explicit workflow, separate from quality release. Existing
preparation notes and old orders are not automatically converted into ingredient
deductions. Management can inspect the full paginated stock ledger; Production
can read recipes and stock, and record only its assigned cake-line usage. Packing
and Rider have no inventory access. Migration 013 adds the stock tables without
changing existing orders, credentials, payments or other business records.

## Role dashboards

The home page for Owner, Admin, Production, Packing and Rider is a live dashboard.
Owner/Admin staff administration is now at `/owner/team` and `/admin/team`;
Rider delivery records remain at `/rider/deliveries`.

- Owner/Admin: fulfilled sales, cakes sold, verified payments, delivered-order
  customer balances, kitchen/delivery workload, rider cash, daily sales figures,
  top cake flavours, payment methods, stock health, team status and on-duty riders.
  Admin team counts cover operational employees; Owner also sees management.
- Production: submitted orders, personal open/released cake lines, kitchen
  workload, unassigned lines, the upcoming queue and low stock. No sales data or
  customer contact details are returned by the dashboard endpoint.
- Packing: scheduled orders, released cakes, checks awaiting another employee's
  verification, verified handovers, holds and completed fulfilments.
- Rider: only their current assignments, pickups, progress, confirmed deliveries
  and their outstanding reported cash, including historical collection liability.

Today, Last 7 days and Last 30 days use Asia/Kolkata calendar boundaries. Sales
are counted at the confirmed delivery or counter handover, for orders currently
delivered/completed, including delivery charges and subtracting order discounts.
Top flavour values are item values before those order-level adjustments. Drafts,
unfulfilled orders and returned orders are excluded from fulfilled sales. Verified
payments use their verification date, independently of the sale date. The app
does not calculate profit because purchase costs/expenses are not recorded.

Queues, workflow counts, low-stock alerts, pending reports, customer balances and
cash liability show the current position across all dates, as labelled. Pending
reports do not reduce customer balances. Rejected/pending rider cash remains a
physical liability until a recorded handover reduces it. No data is changed by
opening a dashboard. Read-only summaries refresh every minute while visible and
support manual refresh; the API derives the role and scope from the session.

## Restored branches and central factory (migration 014)

Migration 014 supersedes the earlier single-business access model. It adds
receiving locations for ACCADIO, Caramello and Lavanya, links each to the existing
ACCADIO production location, and makes employee workplace assignment authoritative.
It restores the three generated branch Admin accounts to their correct branches.
Existing order/receipt/stock records, IDs and password hashes are retained.
Historical factory-booked orders keep their recorded location rather than being
silently reassigned. Existing ordinary staff remain assigned to the factory.
All sessions are revoked on migration so staff sign in with the updated access.

After backing up and stopping the local API, `npm run db:migrate` applies the
migration. `npm run branches:setup -- admin` creates any missing default branch
Admin accounts or renews pending setup links in `.local/branch-admin-setup.txt`.
This command is local-only. Existing passwords and active accounts are preserved;
no shared/default passwords are assigned. Links expire after 30 minutes. Owner
can issue replacements from Team & access and appoint additional Admins there.

Branch Admins cannot appoint Admins, move employees outside their workplace,
manage factory Production/Packing, or access factory stock. Factory staff see
incoming orders from all three receiving branches. Branch Admin order, payment,
asset and dashboard queries use the same backend boundary. A shared factory
rider's complete location trail is not exposed to branch Admins because it can
include other branches' journeys; Owner/factory management can inspect those trails.

## Original-site feature parity audit

The original `D:\accadio-management` source was reviewed against this application.
The detailed checklist is [docs/legacy-feature-parity.txt](docs/legacy-feature-parity.txt),
with source references and hashes in [docs/legacy-feature-parity.json](docs/legacy-feature-parity.json).
It distinguishes working legacy features from placeholders and planned work.
The implemented-reference feature checklist now covers reports/receivables,
Rider payment-reference methods, pre-acceptance design attachments and safe
workspace polling. Original placeholders and planned features remain a separate
future backlog; their presence in the reference does not imply implementation.
The current receiving-branch/central-factory authorization model and stronger
stock, GPS, payment and custody safeguards remain authoritative.

## Invoices, packing slips and handover QR (migration 015)

Open an order's **Documents & handover** section after independent Packing
verification. Owner, authorized Admins and Packing staff can open customer
invoices and internal packing slips in A4 or 76 mm thermal layouts, then choose
**Print / Save as PDF**. Select the matching paper size in the browser/printer
dialog. Physical printer hardware has not been certified.

Each order receives a unique invoice number and a separate packing-slip number
atomically with its first successful independent verification. Reprints retain
those numbers, show the current revision, and refresh the payment summary.
Migration 015 backfills number pairs for existing verified orders without
changing orders, accounts or receipts. Document issuance is not a payment or
fulfilment action. No tax registration details or tax rates are invented.

Customer invoices contain prices, totals and verified/pending payment balances;
they exclude internal cake specifications, batches, makers and handover QR.
Packing slips contain specifications, exact inscriptions, batches, staff,
recipient details and custody status, with no financial totals. Pending payments
do not reduce the invoice balance. Order holds, reopened work, stale maker
releases or invalidated verification block document access. The print button
rechecks current authorization and verification before opening the print dialog.
Previously printed or saved copies cannot be recalled; compare their revision
with the current order before physical handover.

Branch Admins can print only their own receiving branch's orders. Factory
management and factory Packing staff can print eligible incoming work across
ACCADIO, Caramello and Lavanya; Owner oversees all. Production and Rider accounts
cannot retrieve invoice or packing-slip payloads.

Packing QR codes contain only a configured-origin `/handover/:orderId` link,
with no login token or delivery OTP. Staff sign in before the API resolves their
permitted workspace. Production opens the restricted production order, and a
Rider must have the active assignment to open their delivery. Scanning never
accepts custody, marks delivery or records payment. `APP_ORIGIN` must be the
actual reachable site origin when deploying; local `localhost` QR links are
for local testing and cannot open this computer from another device.

Verification includes API authorization/revision/numbering/payment tests, real
QR decoding, and isolated browser coverage of A4/thermal PDF output, phone layout,
the print action and QR sign-in continuation. Browser QA uses disposable data.

## Alerts and inscription revisions (migration 016)

Every role has an **Alerts & reminders** bell button in the header, with an unacknowledged
count. The paginated inbox supports type filters, unacknowledged/all-current
views and order links. Conditions come from current workflow records; per-user
acknowledgements persist in PostgreSQL. Resolving a condition removes it from
the current inbox, while its acknowledgement record is retained. Polling never
changes orders, payments or assignments. A new release occurrence or revision
has a new alert identity, so an older acknowledgement cannot hide it.

Readiness alerts go to management and Packing. Design/bulk reminders trigger
exactly two Asia/Kolkata calendar days before the due date. Non-Rider staff see
overdue work; management/Packing see failed deliveries and pending returns.
Riders see follow-up alerts only for their own active assignments. Overdue cash
alerts go to management more than 48 hours after delivery, while actual cash
remains unreceived. Partial cash handovers leave the alert open. Reporting a
payment, rejecting it or acknowledging an alert never clears physical cash owed.

Branch Admins see their own orders; authorized factory staff and Owner retain
their existing visibility. Alert payloads omit customer contacts, private
specifications and financial amounts. The inbox refreshes every 30 seconds while
the tab is visible and after successful workflow actions. It also has manual
refresh. Readiness sound defaults off, requires a user gesture to enable in that
tab, and deduplicates seen readiness identities across refreshes/navigation in
the same browser session. This is an in-app inbox, not an SMS/push service.

On an eligible submitted order, management/Packing can choose **Amend inscription**.
Only the exact inscription is editable, with a mandatory reason and confirmation.
The command locks the order, checks the current version, supports retry-safe
requests, saves old/new text and an immutable revision snapshot, and requires
Production acknowledgement. The affected cake is reopened; unchanged released
lines retain their checks against the new revision. Previous release evidence
remains in activity history. All current Packing checks are invalidated, and
documents remain blocked until fresh independent verification. Reprints retain
their original document numbers and show the new revision.

An active dispatch assignment must first be withdrawn. Orders with custody
history or completed fulfilment cannot be amended. An authorized factory
Production employee must review and acknowledge all pending inscription changes
before assignment, preparation, release, ingredient-usage recording or Packing
can continue. **Acknowledge alert** only marks an inbox entry seen; it does not
perform this Production review. Pricing, quantities, payments and other booked
specifications remain unchanged by the amendment command.

## Private handover photographs and navigation (migration 017)

The recipient-handover and counter/branch-handover forms include an optional
**Handover photo** input. Choose a JPEG, PNG or WebP (up to 3 MB), then select
**Upload handover photo** to preview the private upload before confirming.
No photo is required to complete an otherwise valid handover. Selecting
**Continue without this photo** omits it from that confirmation.

Uploads are staged against the current order revision and, for Rider delivery,
the active assignment. Uploading never changes order progress, payment balance,
GPS state or recipient verification. The existing confirmation transaction links
the selected photo only after its physical checks and, for delivery, fresh GPS
and the recipient code succeed. Only the uploader can attach their staged photo;
expired, already-used, wrong-order, old-revision or different-assignment photos
are rejected. Order versions and request fingerprints protect retries and races.

After confirmation, **Handover photographs** shows the image, uploader, revision
and server-recorded handover time. Owner, authorized branch/factory management
and Packing staff retain the existing order boundary. Riders can view evidence
only through their current own assignment. Production receives no proof metadata
and cannot fetch proof files. Every image read requires an active session and
authorization; no public/static proof URLs or share tokens are created.

Files use the same `PRIVATE_ASSET_DIR` as private design references (local default
`.local/private-assets`) under separate `proof-<uuid>.webp` names. Images are
decoded with a pixel limit, normalized to a static WebP at up to 1600×1600, and
stripped of EXIF/embedded metadata. MIME mismatch, SVG, malformed and oversized
uploads are rejected. Local private files must be backed up along with the
database; hosted deployment uses private Neon object storage (or private Blob)
instead of server disk. `neon deploy` pulls the Neon connection and storage
credentials into root `.env.local`, which the backend and local runner load.

Unlinked uploads expire after 24 hours and are cleaned in bounded batches on
startup and hourly in the standalone API, or by the daily protected Vercel cron.
Confirmed proof records/files are retained and have no edit
or delete endpoint. A photo is supporting evidence; it does not replace the
recipient code or claim that an image independently proves delivery.

Riders also have **Open directions · Apple Maps** next to the booked address.
This opens external driving directions in a separate tab/app using Apple's
[documented map URL format](https://developer.apple.com/documentation/mapkit/unified-map-urls).
Only the address is included; no order ID, customer phone, code or internal
details are sent in the link. The existing OSM fleet tracker stays separate.

## Rider-reported cash handovers (migration 018)

Open **Collections & cash**. Riders can choose **Report cash handover** on their
own cash collections, enter the amount and notes, and confirm that cash is being
handed over. The report remains pending until an authorized, independent receiver
counts and confirms the cash. Riders may cancel their own pending reports with
a reason. No new reports can be made against digital payment collections.

The screen separates cash reported, actual cash received, cash still owed and
handover amounts awaiting receipt. Each cash collection shows the pending amount,
the amount available for another handover, and its report/review history. The
**Handover awaiting receipt** filter finds collections with pending reports.
Branch Admins stay within their receiving branch; authorized factory management
and Owner retain their existing scope. Other Riders, Production and Packing
cannot inspect or review this financial ledger.

Management chooses **Review handover**, confirms the amount physically counted
or rejects the report with a reason. Partial receipts require an explanation.
Only the confirmed amount is written to the actual cash-settlement ledger; the
unreceived remainder stays owed. Rejection and cancellation release the pending
reservation without recording receipt. The collecting employee cannot approve
their own handover even if their role is later changed to management. Management
must have recent password confirmation for a review.

Pending reports reserve availability against duplicate reports and direct cash
receipts. Existing **Receive cash** controls remain available for unreserved
cash, including historical collections with no Rider proposal. Direct receipts
cannot consume cash reserved by pending reports. Locked collection/order rows,
fresh scope checks, expected balances/versions and per-actor request fingerprints
protect simultaneous reports, conflicting decisions and network retries.

Rider handovers do not verify customer receipts, alter fulfilment or change an
invoice's customer balance. Rejecting a customer payment report does not erase
the Rider's reported physical-cash liability. Confirmed, rejected and cancelled
handover records retain their amounts, notes, reviewer and timestamps; there is
no edit/delete action for this history. Migration 018 adds tables without changing
existing accounts, collections, settlements, orders or password hashes.

## Customer receivables, reports and restored workspace filters

Owner and branch/factory Admins have **Customer receivables** in the sidebar;
the dashboard's **Customer balances** metric opens that screen. It lists current
unpaid delivered/completed orders, including orders without any Rider collection.
Search by order, customer, phone or flavour; optionally narrow receiving branch,
order type and scheduled dates. Each row shows verified receipts, pending reports
and balance due. Pending reports never reduce that balance. Fully paid,
unfulfilled and returned orders are excluded from this receivables view. Open an
order to use the existing payment-report and independent verification controls.

All roles have **Reports**. Custom scheduled-date ranges use inclusive
Asia/Kolkata days; date, receiving branch, type, status, exact weight-label and
daily due-by-time filters are enforced by the API. Filters select whole orders;
unit/release totals include all lines on those matching orders. Aggregates cover
every matching record, independently of 20-row pagination. Opening a report is
read-only and uses a consistent database transaction snapshot.

Operational totals include matching/fulfilled/completed orders, cake units and
currently released cake lines. Only Owner/Admin management receives booked order
value, fulfilled order value and current verified/pending receipt totals. Booked
value excludes drafts and unpriced orders; fulfilled value includes only currently
delivered/completed orders. These are values for the selected scheduled orders,
not sales or payment activity grouped by the transaction date. No profit, tax,
refund or accounting-compliance calculation is implied.

Production and Packing reports omit customer financial totals. Production does
not receive customer names/phones or private booking notes. Rider reports include
only current own assignments, with own collection-report and cash-handover counts;
the full personal monetary ledger remains in **Collections & cash**. Financial
report totals and other Riders' assignments are not returned to Rider accounts.
Existing branch/factory access boundaries are applied to every row and aggregate.

Order queues now expose receiving branch, type, exact weight and daily due-by
filters. Production also has a **Branch production sheet** shortcut. Date ranges
and daily time cutoffs are distinct: due-by `14:30` includes orders scheduled at
or before 2:30 pm IST on each selected date.

Visible order and Rider delivery queues refresh every 30 seconds and on returning
to a tab. Order/delivery details refresh only when no modal, busy operation,
unsaved booking, selected upload or active input would be disturbed. A response
is applied only while those checks still pass; newer saved revisions are fetched
without replacing open preparation, custody, payment or handover forms.

Management/Packing can append private design references to submitted orders until
Production acceptance. Upload and acceptance serialize on the same order, so a
late upload cannot slip past acceptance. Original submission snapshots remain
unchanged; the upload has its own timestamped asset/event and order version.
Submitted references cannot be removed, and no design uploads are accepted after
Production takes responsibility. Draft upload/removal rules remain unchanged.

Riders can additionally report existing **Card payment reference** and **Prepaid
payment reference** receipts. Both require a unique business reference and stay
pending independent verification. They do not charge a card, create prepaid
credit, or generate physical cash eligible for handover. All five receipt methods
use the existing balance limits and retry protections. This batch requires no
database migration or changes to existing records/passwords.
