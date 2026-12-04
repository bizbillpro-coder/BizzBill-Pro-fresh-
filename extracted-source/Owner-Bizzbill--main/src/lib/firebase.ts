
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
import firebaseConfig from '../../firebase-applet-config.json';

const app = getApps().find((a) => a.name === '[DEFAULT]') || initializeApp(firebaseConfig);

export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);

export const auth = Capacitor.isNativePlatform()
  ? initializeAuth(app, { persistence: indexedDBLocalPersistence })
  : getAuth(app);

export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

export const CLIENT_AUTH_DOMAIN = 'client.bizbill.pro';
export const STAFF_AUTH_DOMAIN = 'staff.bizbill.pro';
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
export function normalizeStaffLoginId(raw: string): string {
  return raw.trim().toLowerCase().replace(/[^a-z0-9._-]/g, '').slice(0, 60);
}

export function normalizeShopCode(raw: string): string {
  return raw.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 60);
}

export function resolveStaffLoginEmail(shopCode: string, userId: string): string {
  const shop = normalizeShopCode(shopCode);
  const staff = normalizeStaffLoginId(userId);
  return shop && staff ? `${shop}.${staff}@${STAFF_AUTH_DOMAIN}` : '';
}

export async function signInStaffWithUserId(shopCode: string, userId: string, password: string) {
  const authEmail = resolveStaffLoginEmail(shopCode, userId);
  if (!authEmail) {
    throw new Error('Enter a valid Staff User ID');
  }
  return signInWithEmailAndPassword(auth, authEmail, password);
}

export async function signInClientWithUserId(userIdOrEmail: string, password: string) {
  const authEmail = resolveClientLoginEmail(userIdOrEmail);
  if (!authEmail) {
    throw new Error('Enter a valid Client User ID or Email');
  }
  return signInWithEmailAndPassword(auth, authEmail, password);
}

/**
 * Creates a staff account in a separate login namespace so staff IDs cannot
 * collide with shop-owner Client User IDs.
 */
export async function provisionStaffAuthUser(
  shopCode: string,
  userIdOrEmail: string,
  password: string,
  staffName: string
): Promise<{
  uid: string;
  authEmail: string;
  loginUserId: string;
  complete: () => Promise<void>;
  rollback: () => Promise<void>;
}> {
  const loginUserId = normalizeStaffLoginId(userIdOrEmail);
  const authEmail = resolveStaffLoginEmail(shopCode, loginUserId);
  if (!loginUserId || !authEmail) {
    throw new Error('Staff Login ID must contain letters or numbers (e.g. cashier01).');
  }
  if (password.length < 6) {
    throw new Error('Password must be at least 6 characters long.');
  }

  const secondaryName = 'BizBillStaffProvisioner';
  const secondaryApp =
    getApps().find((a) => a.name === secondaryName) ||
    initializeApp(firebaseConfig, secondaryName);
  const secondaryAuth = getAuth(secondaryApp);
  const cred = await createUserWithEmailAndPassword(secondaryAuth, authEmail, password);
  try {
    await updateProfile(cred.user, { displayName: staffName.slice(0, 120) });
  } catch {
    // Optional profile metadata; account creation remains valid.
  }

  let finished = false;
  const complete = async () => {
    if (finished) return;
    finished = true;
    await signOut(secondaryAuth).catch(() => undefined);
  };
  const rollback = async () => {
    if (finished) return;
    finished = true;
    await deleteUser(cred.user).catch(() => undefined);
    await signOut(secondaryAuth).catch(() => undefined);
  };

  return { uid: cred.user.uid, authEmail, loginUserId, complete, rollback };
}

/**
 * Creates a client account using a secondary Firebase App.
 */
export async function provisionClientAuthUser(
  userIdOrEmail: string,
  password: string,
  businessName: string
): Promise<{
  uid: string;
  authEmail: string;
  clientUserId: string;
  complete: () => Promise<void>;
  rollback: () => Promise<void>;
}> {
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

  let cred;
  try {
    cred = await createUserWithEmailAndPassword(
      secondaryAuth,
      authEmail,
      password
    );
  } catch (error) {
    await signOut(secondaryAuth).catch(() => undefined);
    throw error;
  }

  try {
    await updateProfile(cred.user, {
      displayName: businessName.slice(0, 120),
    });
  } catch {
    // Optional display name update
  }

  let finished = false;
  const complete = async () => {
    if (finished) return;
    finished = true;
    await signOut(secondaryAuth).catch(() => undefined);
  };
  const rollback = async () => {
    if (finished) return;
    finished = true;
    await deleteUser(cred.user).catch(() => undefined);
    await signOut(secondaryAuth).catch(() => undefined);
  };

  return {
    uid: cred.user.uid,
    authEmail,
    clientUserId,
    complete,
    rollback,
  };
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
