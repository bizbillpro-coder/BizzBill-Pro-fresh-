# Firebase deployment for BizBill Pro

The app uses Firebase project `gen-lang-client-0651437619` and the named Firestore
database `ai-studio-6d68a5d9-c785-46e6-9082-bb69635fe20c`. The included
`firebase.json` targets that database. Do not publish rules to the default database
by mistake.

## Deploy Firestore rules and the staff password-reset function

Run these commands from this directory:

```bash
npm install -g firebase-tools
firebase login
firebase use gen-lang-client-0651437619
firebase deploy --only firestore:rules,functions
```

The deploying account must have permission to publish rules and Cloud Functions.
Cloud Functions deployment requires the Firebase project to use the Blaze billing
plan; review any Google Cloud costs before enabling it.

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

## Staff password reset

The callable `resetStaffPassword` function verifies the signed-in shop owner (or
Super Admin), confirms the staff account belongs to that shop, and updates the
Firebase Authentication password using the Admin SDK. Passwords are never written
to Firestore. Deploy the function before using the Reset Password action in the app.

The APK build does not deploy Firestore rules or Cloud Functions. These must be
published to Firebase separately before the new backend security and password-reset
features are active in the live project.
