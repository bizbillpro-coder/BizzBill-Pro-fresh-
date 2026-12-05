const { getApps, initializeApp } = require('firebase-admin/app');
const { getAuth } = require('firebase-admin/auth');
const { getFirestore } = require('firebase-admin/firestore');
const { HttpsError, onCall } = require('firebase-functions/v2/https');

const app = getApps()[0] || initializeApp();
const DATABASE_ID = 'ai-studio-6d68a5d9-c785-46e6-9082-bb69635fe20c';
const db = getFirestore(app, DATABASE_ID);

exports.resetStaffPassword = onCall({ region: 'us-central1' }, async (request) => {
  if (!request.auth) {
    throw new HttpsError('unauthenticated', 'Sign in as the shop owner before resetting a staff password.');
  }

  const { tenantId, staffUid, newPassword } = request.data || {};
  if (typeof tenantId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(tenantId) || typeof staffUid !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(staffUid)) {
    throw new HttpsError('invalid-argument', 'A shop and staff account are required.');
  }
  if (typeof newPassword !== 'string' || newPassword.length < 8 || newPassword.length > 128) {
    throw new HttpsError('invalid-argument', 'Use a password between 8 and 128 characters.');
  }

  const tenantRef = db.doc(`tenants/${tenantId}`);
  const staffRef = db.doc(`tenants/${tenantId}/staff/${staffUid}`);
  const directoryRef = db.doc(`userDirectory/${staffUid}`);
  const adminRef = db.doc(`admins/${request.auth.uid}`);
  const [tenantSnap, staffSnap, directorySnap, adminSnap] = await Promise.all([
    tenantRef.get(),
    staffRef.get(),
    directoryRef.get(),
    adminRef.get(),
  ]);

  if (!tenantSnap.exists) {
    throw new HttpsError('not-found', 'The shop account was not found.');
  }
  const callerEmail = String(request.auth.token.email || '').toLowerCase();
  const isSuperAdmin = (callerEmail === 'bchiranth90@gmail.com' && request.auth.token.email_verified === true) || adminSnap.exists;
  if (!isSuperAdmin && tenantSnap.data().ownerId !== request.auth.uid) {
    throw new HttpsError('permission-denied', 'Only this shop owner can reset its staff passwords.');
  }
  if (!staffSnap.exists || staffSnap.data().role === 'owner' || staffSnap.data().tenantId !== tenantId || staffSnap.data().uid !== staffUid) {
    throw new HttpsError('not-found', 'The staff account was not found.');
  }
  if (!directorySnap.exists || directorySnap.data().tenantId !== tenantId || directorySnap.data().uid !== staffUid) {
    throw new HttpsError('permission-denied', 'The staff account does not belong to this shop.');
  }

  try {
    await getAuth(app).updateUser(staffUid, { password: newPassword });
  } catch (error) {
    throw new HttpsError('internal', 'Firebase could not update this staff password. Please try again.');
  }

  // Best-effort server-side audit entry; a logging outage must not undo a successful reset.
  try {
    await db.collection(`tenants/${tenantId}/auditLogs`).add({
      tenantId,
      actorUid: request.auth.uid,
      actorName: String(request.auth.token.name || request.auth.token.email || 'Shop Owner'),
      action: 'STAFF_PASSWORD_RESET',
      target: String(staffSnap.data().name || staffUid),
      details: 'Staff Authentication password was reset by the shop owner.',
      createdAt: new Date().toISOString(),
    });
  } catch (error) {
    // Password reset already succeeded; do not expose audit-storage failures to the caller.
  }

  return { success: true };
});
