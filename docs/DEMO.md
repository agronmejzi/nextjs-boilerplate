# Demo walkthrough: first delivery workflow

Prereq: `pnpm db:reset`, `pnpm dev:api`, `pnpm dev:web`. Open http://localhost:3000/login.
On the login page, click a demo account to fill it in (password `Demo1234!`). Language switch: SQ / EN / DE (top right).

Automated version of these steps: `pnpm e2e:walkthrough /tmp/walkthrough` (writes a screenshot per step).

1. **Administrator** (`admin@scantech.test`), Studentët: create a student. Re-submitting the same name and date
   of birth shows the duplicate warning with a link to the existing record.
2. Open the student. Add a guardian (e.g. `guardian@scantech.test`, Merita Berisha). The link is
   "Në pritje të verifikimit" and grants nothing yet. Choose a verification method and click "Verifiko lidhjen".
3. Enroll the student in **Python Fillestar A** with 3 installments. The invoice (EUR 300, 3 x 100) appears.
4. Orari: choose today's weekday, a start time around now and an end time 3 hours later, teacher Arben Krasniqi,
   room "Salla 1". Click "Shiko paraprakisht" (dates + conflicts), then "Publiko". Publishing the same slot again
   fails with a room/teacher conflict and publishes nothing.
5. **Teacher** (`teacher@scantech.test`), "Orari im sot": "Fillo orën", confirm attendance, "Pauzë", "Vazhdo",
   "Përfundo orën". The card shows the event times and payable minutes. A very short demo class is flagged
   "Përfundoi herët" and goes to review: this is intended.
6. **Guardian** (`guardian@scantech.test`), "Fëmijët e mi": pick the child. The timeline shows "Mësimi filloi"
   marked as a class event (no attendance claim) and a separate "I/e pranishëm/e" confirmed by the teacher,
   each with its timestamp. "Njoftimet" shows the in-app, email and WhatsApp copies, each labelled SIMULUAR.
7. **Manager** (`manager@scantech.test`), "Miratimet": planned vs payable minutes, break minutes, exceptions and
   the computed amount. Add a note (required when there are exceptions) and approve. Approving again changes nothing.
8. **Finance** (`finance@scantech.test`), "Financat": student balances (billed, paid, outstanding) and teacher
   compensation (approved hours and gross amount) in separate sections. Record a EUR 100 installment on the
   invoice; the outstanding balance drops to EUR 200. "Kthe (reversal)" records a reversal instead of editing.

Tip: for a realistic payable amount, publish a class that started earlier today, start it with a reason (manual
exception route) and end it later; or run `pnpm test`, where a fake clock drives exact 17:00-20:00 classes.

Mobile (Expo): `pnpm --filter @edu/mobile start`, set `extra.apiUrl` in `apps/mobile/app.json` to your computer's
LAN address, sign in as teacher or guardian. School and role switches are at the top.
