// Payroll employees + runs on Firestore (teams/{walletHash}/employees,
// .../requests kind=payroll_line). Domain logic from cuefinance-off-chain
// (createPayrollRunRequests / parsePayrollCsv). Employees are DB-only
// directory data (Level 3); payment addresses are validated bech32 and
// re-validated by createPaymentRequest at doc creation.

"use client";

import {
  collection,
  doc,
  onSnapshot,
  query,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  type Unsubscribe,
} from "firebase/firestore";
import { deserializeAddress } from "@meshsdk/core";
import type { Asset } from "@meshsdk/core";
import {
  createPayrollRunRequests,
  type PaymentRequest,
} from "cuefinance-off-chain";

import { clientDb, firebaseConfigured } from "./firebase";
import type { RegistryEntry } from "./deployments-store";
import { memberKeyHashesOf, walletLabelOf, type StoredRequest } from "./requests-store";
import { fetchTeamMemberKeyHashes } from "./teams-store";

export interface EmployeeDoc {
  id: string;
  label: string;
  address: string;
  defaultAmount: Asset[];
  active: boolean;
  memberKeyHashes: string[];
  updatedAt: number;
}

function requireConfigured() {
  if (!firebaseConfigured()) throw new Error("Firebase is not configured");
}

function employeesCol(teamId: string) {
  return collection(clientDb(), "teams", teamId, "employees");
}

export function subscribeEmployees(
  teamId: string,
  keyHash: string,
  cb: (emps: EmployeeDoc[]) => void,
): Unsubscribe {
  requireConfigured();
  const q = query(employeesCol(teamId), where("memberKeyHashes", "array-contains", keyHash));
  return onSnapshot(
    q,
    (snap) =>
      cb(
        snap.docs
          .map((d) => d.data() as EmployeeDoc)
          .sort((a, b) => a.label.localeCompare(b.label)),
      ),
    (e) => console.warn("[payroll-store] subscription error:", e.message),
  );
}

export async function upsertEmployee(
  entry: RegistryEntry,
  emp: { id: string; label: string; address: string; defaultAmount: Asset[]; active?: boolean },
): Promise<void> {
  requireConfigured();
  if (!/^[A-Za-z0-9._-]+$/.test(emp.id)) throw new Error("employee id may only contain letters, digits, dot, underscore, dash");
  if (!emp.label.trim()) throw new Error("employee label is required");
  try {
    deserializeAddress(emp.address.trim());
  } catch {
    throw new Error(`employee ${emp.id}: payout address is not valid bech32`);
  }
  for (const a of emp.defaultAmount) {
    if (!/^\d+$/.test(a.quantity) || BigInt(a.quantity) <= 0n) {
      throw new Error(`employee ${emp.id}: default amount quantity must be a positive integer`);
    }
  }
  const clean: EmployeeDoc = {
    id: emp.id,
    label: emp.label,
    address: emp.address,
    defaultAmount: emp.defaultAmount,
    active: emp.active ?? true,
    memberKeyHashes: await fetchTeamMemberKeyHashes(entry.walletHash, memberKeyHashesOf(entry)),
    updatedAt: Date.now(),
  };
  await setDoc(doc(employeesCol(entry.walletHash), emp.id), clean, { merge: true });
}

export async function setEmployeeActive(
  entry: RegistryEntry,
  employeeId: string,
  active: boolean,
): Promise<void> {
  requireConfigured();
  await updateDoc(doc(employeesCol(entry.walletHash), employeeId), {
    active,
    updatedAt: Date.now(),
  });
}

/**
 * Create a payroll run's request docs (drafts) from lines.
 * Returns the runId and created request ids.
 */
export async function createPayrollRunDocs(
  entry: RegistryEntry,
  lines: { employeeId: string; label: string; address: string; amount: Asset[]; memo?: string }[],
  makerKeyHash: string,
): Promise<{ runId: string; requestIds: string[] }> {
  requireConfigured();
  const runId = `run-${Date.now()}`;
  const domain: PaymentRequest[] = createPayrollRunRequests({
    runId,
    teamId: entry.walletHash,
    walletLabel: walletLabelOf(entry),
    requestedBy: makerKeyHash,
    at: Date.now(),
    lines,
  });
  const col = collection(clientDb(), "teams", entry.walletHash, "requests");
  const memberKeyHashes = await fetchTeamMemberKeyHashes(entry.walletHash, memberKeyHashesOf(entry));
  // Atomic writeBatch: a mid-loop failure cannot leave a partial run.
  const batch = writeBatch(clientDb());
  for (const req of domain) {
    const stored: StoredRequest = {
      ...req,
      memberKeyHashes,
      history: [{ at: Date.now(), by: makerKeyHash, event: "created", detail: runId }],
    };
    batch.set(doc(col, req.id), stored);
  }
  await batch.commit();
  return { runId, requestIds: domain.map((r) => r.id) };
}
