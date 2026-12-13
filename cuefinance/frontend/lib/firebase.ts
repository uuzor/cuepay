// Firebase client singleton (browser SDK, modular v13).
//
// Config comes from NEXT_PUBLIC_FIREBASE_* env vars (web config values are
// public identifiers, not secrets — the service-account key must NEVER be
// added here or anywhere client-side). Values live in frontend/.env.local
// (see .env.example); the project used for Preprod manual testing is
// whalepay-287d7.
//
// Everything is lazy + window-guarded so SSR/prerender module evaluation
// never initializes Auth/Firestore/Analytics on the server. Optional
// emulator wiring: set NEXT_PUBLIC_FIREBASE_AUTH_EMULATOR_URL /
// NEXT_PUBLIC_FIREBASE_FIRESTORE_EMULATOR_URL (e.g. http://localhost:9099
// and http://localhost:8080 with the Firebase Emulator Suite).

import { getApps, initializeApp, type FirebaseApp } from "firebase/app";
import { getAnalytics, isSupported, type Analytics } from "firebase/analytics";
import { connectAuthEmulator, getAuth, type Auth } from "firebase/auth";
import {
  connectFirestoreEmulator,
  initializeFirestore,
  type Firestore,
} from "firebase/firestore";

const firebaseConfig = {
  apiKey: process.env.NEXT_PUBLIC_FIREBASE_API_KEY,
  authDomain: process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN,
  projectId: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID,
  storageBucket: process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: process.env.NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID,
  appId: process.env.NEXT_PUBLIC_FIREBASE_APP_ID,
  measurementId: process.env.NEXT_PUBLIC_FIREBASE_MEASUREMENT_ID,
};

let appSingleton: FirebaseApp | undefined;
let authSingleton: Auth | undefined;
let dbSingleton: Firestore | undefined;
let authEmulatorConnected = false;
let firestoreEmulatorConnected = false;

export function firebaseConfigured(): boolean {
  return Boolean(firebaseConfig.apiKey && firebaseConfig.projectId && firebaseConfig.appId);
}

export function firebaseApp(): FirebaseApp {
  if (!firebaseConfigured()) {
    throw new Error(
      "Firebase is not configured: set NEXT_PUBLIC_FIREBASE_* in frontend/.env.local (see .env.example).",
    );
  }
  if (!appSingleton) {
    appSingleton = getApps()[0] ?? initializeApp(firebaseConfig);
  }
  return appSingleton;
}

/** Browser Auth instance (wallet custom-token sign-in lands here). */
export function clientAuth(): Auth {
  if (!authSingleton) {
    authSingleton = getAuth(firebaseApp());
    const url = process.env.NEXT_PUBLIC_FIREBASE_AUTH_EMULATOR_URL;
    if (url && !authEmulatorConnected) {
      connectAuthEmulator(authSingleton, url, { disableWarnings: true });
      authEmulatorConnected = true;
    }
  }
  return authSingleton;
}

/** Browser Firestore instance (teams/requests/ceremonies coordination). */
export function clientDb(): Firestore {
  if (!dbSingleton) {
    // ignoreUndefinedProperties: domain objects carry optional fields as
    // explicit undefined (e.g. PaymentRequest.tag) — strip them at the SDK
    // boundary instead of failing every write (F2 review C1).
    dbSingleton = initializeFirestore(firebaseApp(), {
      ignoreUndefinedProperties: true,
    });
    const url = process.env.NEXT_PUBLIC_FIREBASE_FIRESTORE_EMULATOR_URL;
    if (url && !firestoreEmulatorConnected) {
      const u = new URL(url);
      connectFirestoreEmulator(dbSingleton, u.hostname, Number(u.port || 8080));
      firestoreEmulatorConnected = true;
    }
  }
  return dbSingleton;
}

/** Analytics only where supported (browser, measurementId present). */
export async function clientAnalytics(): Promise<Analytics | null> {
  if (typeof window === "undefined") return null;
  if (!firebaseConfigured()) return null;
  try {
    if (!(await isSupported())) return null;
    return getAnalytics(firebaseApp());
  } catch {
    return null;
  }
}
