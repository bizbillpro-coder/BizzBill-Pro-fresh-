
import { Capacitor } from '@capacitor/core';
import { getApps, initializeApp } from 'firebase/app';
import {
  createUserWithEmailAndPassword,
  deleteUser,
  getAuth,
  initializeAuth,
  indexedDBLocalPersistence,
  GoogleAuthProvider,
  signInWithEmailAndPassword,
  signOut,
  updateProfile,
} from 'firebase/auth';
import { doc, getDocFromServer, getFirestore } from 'firebase/firestore';
import { getFunctions, httpsCallable } from 'firebase/functions';
import firebaseConfig from '../../firebase-applet-config.json';

const app = getApps().find((a) => a.name === '[DEFAULT]') || initializeApp(firebaseConfig);

export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);

export const auth = Capacitor.isNativePlatform()
  ? initializeAuth(app, { persistence: indexedDBLocalPersistence })
  : getAuth(app);

const functions = getFunctions(app, 'us-central1');

export async function resetStaffPasswordForTenant(
  tenantId: string,
  staffUid: string,
  newPassword: string
): Promise<void> {
  const resetPassword = httpsCallable<
    { tenantId: string; staffUid: string; newPassword: string },
    { success: boolean }
  >(functions, 'resetStaffPassword');
  const result = await resetPassword({ tenantId, staffUid, newPassword });
  if (!result.data.success) throw new Error('The staff password could not be reset.');
}

export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

export const CLIENT_AUTH_DOMAIN = 'client.bizbill.pro';
export const FIREBASE_PROJECT_ID = firebaseConfig.projectId;

/**
 * Converts a short Client User ID to a deterministic Firebase Auth email.
 */
export function resolveClientLoginEmail(userIdOrEmail: string): string {
  const cleaned = userIdOrEmail.trim().toLowerCase();
  if (!cleaned) return '';
  if (cleaned.includes('@')) return cleaned;
  const safeHandle = cleaned.replace(/[^a-z0-9._-]/g, '');
  return safeHandle ? `${safeHandle}@${CLIENT_AUTH_DOMAIN}` : '';
}

export function normalizeClientUserId(raw: string): string {
  const cleaned = raw.trim().toLowerCase();
  if (cleaned.includes('@')) return cleaned;
  return cleaned.replace(/[^a-z0-9._-]/g, '').slice(0, 60);
}

/**
 * Signs in a provisioned shop client using their User ID and Password.
 */
export async function signInClientWithUserId(userIdOrEmail: string, password: string) {
  const authEmail = resolveClientLoginEmail(userIdOrEmail);
  if (!authEmail) {
    throw new Error('Enter a valid Client User ID or Email');
  }
  return signInWithEmailAndPassword(auth, authEmail, password);
}

/**
 * Creates a deterministic Firebase email for a staff account scoped to one shop.
 * The visible login remains Shop Code + Staff ID + Password.
 */
export function resolveStaffLoginEmail(shopCode: string, staffId: string): string {
  const shop = shopCode.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '');
  const staff = staffId.trim().toLowerCase().replace(/[^a-z0-9._-]/g, '');
  if (!shop || !staff) return '';
  return `${staff}.${shop}@staff.bizbill.pro`;
}

export async function provisionStaffAuthUser(
  shopCode: string,
  staffId: string,
  password: string,
  staffName: string
): Promise<{ uid: string; authEmail: string; staffCode: string }> {
  const authEmail = resolveStaffLoginEmail(shopCode, staffId);
  const staffCode = staffId.trim().toUpperCase();
  if (!authEmail) throw new Error('Enter a valid Shop Code and Staff ID.');
  if (password.length < 6) throw new Error('Staff password must be at least 6 characters.');
  const secondaryName = 'BizBillStaffProvisioner';
  const secondaryApp = getApps().find((a) => a.name === secondaryName) ||
    initializeApp(firebaseConfig, secondaryName);
  const secondaryAuth = getAuth(secondaryApp);
  try {
    const cred = await createUserWithEmailAndPassword(secondaryAuth, authEmail, password);
    await updateProfile(cred.user, { displayName: staffName.slice(0, 120) }).catch(() => undefined);
    return { uid: cred.user.uid, authEmail, staffCode };
  } finally {
    await signOut(secondaryAuth).catch(() => undefined);
  }
}

/**
 * Rolls back a just-created staff Auth identity if its Firestore records could not be committed.
 */
export async function rollbackProvisionedStaffAuthUser(shopCode: string, staffId: string, password: string): Promise<void> {
  const authEmail = resolveStaffLoginEmail(shopCode, staffId);
  if (!authEmail) return;
  const secondaryName = 'BizBillStaffProvisioner';
  const secondaryApp = getApps().find((a) => a.name === secondaryName) ||
    initializeApp(firebaseConfig, secondaryName);
  const secondaryAuth = getAuth(secondaryApp);
  try {
    const cred = await signInWithEmailAndPassword(secondaryAuth, authEmail, password);
    await deleteUser(cred.user);
  } finally {
    await signOut(secondaryAuth).catch(() => undefined);
  }
}

/**
 * Signs in a shop staff member using the visible three-field login.
 */
export async function signInStaffWithShopCode(shopCode: string, staffId: string, password: string) {
  const authEmail = resolveStaffLoginEmail(shopCode, staffId);
  if (!authEmail) throw new Error('Enter a valid Shop Code and Staff ID.');
  return signInWithEmailAndPassword(auth, authEmail, password);
}

/**
 * Creates a client account using a secondary Firebase App.
 */
export async function provisionClientAuthUser(
  userIdOrEmail: string,
  password: string,
  businessName: string
): Promise<{ uid: string; authEmail: string; clientUserId: string }> {
  const clientUserId = normalizeClientUserId(userIdOrEmail);
  const authEmail = resolveClientLoginEmail(clientUserId);

  if (!clientUserId || !authEmail) {
    throw new Error('Client User ID must contain letters or numbers (e.g. kaverimart01).');
  }

  if (password.length < 6) {
    throw new Error('Password must be at least 6 characters long.');
  }

  const secondaryName = 'BizBillClientProvisioner';
  const secondaryApp =
    getApps().find((a) => a.name === secondaryName) ||
    initializeApp(firebaseConfig, secondaryName);

  const secondaryAuth = getAuth(secondaryApp);

  try {
    const cred = await createUserWithEmailAndPassword(
      secondaryAuth,
      authEmail,
      password
    );

    try {
      await updateProfile(cred.user, {
        displayName: businessName.slice(0, 120),
      });
    } catch {
      // Optional display name update
    }

    return {
      uid: cred.user.uid,
      authEmail,
      clientUserId,
    };
  } finally {
    await signOut(secondaryAuth).catch(() => undefined);
  }
}

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };

  console.error('Firestore Error:', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

async function testConnection() {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}

void testConnection();
