# Deploy BizBill Pro Firestore security rules

The app uses the named Firestore database
`ai-studio-6d68a5d9-c785-46e6-9082-bb69635fe20c` in Firebase project
`gen-lang-client-0651437619`. The included `firebase.json` targets that database.
Do not publish these rules to the default database by mistake.

## Deploy with Firebase CLI

Run these commands from this directory:

```bash
npm install -g firebase-tools
firebase login
firebase use gen-lang-client-0651437619
firebase deploy --only firestore:rules
```

Review the Firebase CLI confirmation and ensure the named database above is the
target. The deployment requires an account with permission to publish Firestore
rules in this Firebase project.

## What the rules enforce

- Tenant data is isolated by tenant ID.
- Staff reads and writes are checked against the staff document's active flag and
  permission map.
- Disabled staff accounts lose Firestore access.
- Tenant business writes are blocked when a plan is inactive, suspended, expired,
  or past its server-enforced subscription timestamp.
- POS billing staff can advance the invoice counter only by one as part of invoice
  creation; they cannot edit unrelated tenant settings.
- Invoice, product, customer, stock movement, and audit operations are constrained
  by the relevant permission.

The APK build does not deploy Firestore rules. Rules must be published to Firebase
separately before the new staff permission and subscription enforcement behaviour
is active in the live database.
