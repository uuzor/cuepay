"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import type { Asset } from "@meshsdk/core";
import { deserializeAddress } from "@meshsdk/core";
import { parsePayrollCsv, payrollLinesToCsv } from "cuefinance-off-chain";

import {
  createPayrollRunDocs,
  setEmployeeActive,
  subscribeEmployees,
  upsertEmployee,
  type EmployeeDoc,
} from "@/lib/payroll-store";
import { submitRequestDoc } from "@/lib/requests-store";
import { useRegistry } from "@/lib/use-registry";
import { useSelectedTeam } from "@/lib/team-select";
import { currentWalletKeyHash } from "@/lib/wallet-auth";

const inputCls = "rounded-lg border border-[#d8ddd4] bg-white px-3 py-2 text-sm";

function parseAdaToLovelace(s: string): bigint {
  const t = s.trim();
  if (!/^\d+(\.\d{1,6})?$/.test(t)) throw new Error(`invalid ADA amount: ${s}`);
  const [whole, frac = ""] = t.split(".");
  return BigInt(whole!) * 1_000_000n + BigInt((frac || "0").padEnd(6, "0"));
}

function lovelaceToAdaStr(assets: Asset[]): string {
  const lov = assets
    .filter((a) => a.unit === "lovelace")
    .reduce((s, a) => s + BigInt(a.quantity), 0n);
  if (lov === 0n) return "";
  const whole = lov / 1_000_000n;
  const frac = (lov % 1_000_000n).toString().padStart(6, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : `${whole}`;
}

type CsvLine = { employeeId: string; label: string; address: string; amount: Asset[]; memo?: string };

export default function PayrollPage() {
  const router = useRouter();
  const entries = useRegistry();
  const { team } = useSelectedTeam(entries);
  const [keyHash, setKeyHash] = useState<string | null>(null);
  const [employees, setEmployees] = useState<EmployeeDoc[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Add-employee form
  const [empId, setEmpId] = useState("");
  const [empLabel, setEmpLabel] = useState("");
  const [empAddress, setEmpAddress] = useState("");

  // CSV import
  const [showImport, setShowImport] = useState(false);
  const [csvText, setCsvText] = useState("");
  const [csvPreview, setCsvPreview] = useState<CsvLine[] | null>(null);

  // Run launcher amounts per employee
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  const [submitAll, setSubmitAll] = useState(true);
  const [running, setRunning] = useState(false);

  useEffect(() => {
    void currentWalletKeyHash().then(setKeyHash);
  }, []);

  useEffect(() => {
    if (!team || !keyHash) return;
    return subscribeEmployees(team.walletHash, keyHash, (emps) => {
      setEmployees(emps);
      setAmounts((prev) => {
        const next = { ...prev };
        for (const e of emps) {
          if (!(e.id in next)) next[e.id] = lovelaceToAdaStr(e.defaultAmount);
        }
        return next;
      });
    });
  }, [team, keyHash]);

  const active = useMemo(() => employees.filter((e) => e.active), [employees]);

  async function addEmployee() {
    if (!team) return;
    setError(null);
    try {
      if (!empId.trim() || !empLabel.trim() || !empAddress.trim()) {
        throw new Error("employee id, name and address are required");
      }
      const existing = employees.find((e) => e.id === empId.trim());
      await upsertEmployee(team, {
        id: empId.trim(),
        label: empLabel.trim(),
        address: empAddress.trim(),
        defaultAmount: existing?.defaultAmount ?? [],
      });
      setEmpId("");
      setEmpLabel("");
      setEmpAddress("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "could not add employee");
    }
  }

  function validateCsvLines(lines: CsvLine[]): string[] {
    const errors: string[] = [];
    for (const l of lines) {
      if (!l.label.trim()) errors.push(`${l.employeeId}: label is required`);
      try {
        deserializeAddress(l.address.trim());
      } catch {
        errors.push(`${l.employeeId}: address is not valid bech32`);
      }
      for (const a of l.amount) {
        if (!/^\d+$/.test(a.quantity) || BigInt(a.quantity) <= 0n) {
          errors.push(`${l.employeeId}: quantity must be a positive integer`);
        }
      }
      if (l.amount.length === 0) errors.push(`${l.employeeId}: no amount rows`);
    }
    return errors;
  }

  function previewCsv() {
    setError(null);
    try {
      const lines = parsePayrollCsv(csvText);
      const errs = validateCsvLines(lines);
      if (errs.length > 0) {
        setCsvPreview(null);
        setError(`CSV problems: ${errs.slice(0, 5).join("; ")}${errs.length > 5 ? ` (+${errs.length - 5} more)` : ""}`);
        return;
      }
      setCsvPreview(lines);
    } catch (e) {
      setCsvPreview(null);
      setError(e instanceof Error ? e.message : "CSV parse failed");
    }
  }

  async function confirmImport() {
    if (!team) return;
    setError(null);
    try {
      // Re-parse at confirm time — never trust a stale preview.
      const lines = parsePayrollCsv(csvText);
      const errs = validateCsvLines(lines);
      if (errs.length > 0) throw new Error(`CSV problems: ${errs.slice(0, 3).join("; ")}`);
      for (const line of lines) {
        await upsertEmployee(team, {
          id: line.employeeId,
          label: line.label,
          address: line.address,
          defaultAmount: line.amount,
          active: true,
        });
      }
      setNotice(`Imported ${lines.length} employee(s) from CSV.`);
      setShowImport(false);
      setCsvPreview(null);
      setCsvText("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "import failed");
    }
  }

  function downloadTemplate() {
    const csv = payrollLinesToCsv([
      {
        employeeId: "alice",
        label: "Alice Example",
        address: "addr_test1qz35l6vdqy60nagu5jx5fcpsyht5ll3hwlnk9myfctcdxtly75yqkrdf0fh9d6ckhw8j8z8d42gk5a3rqj0a22d8ql5q62jczw",
        amount: [{ unit: "lovelace", quantity: "2000000000" }],
      },
    ]);
    const blob = new Blob([csv], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "cuefinance-payroll-template.csv";
    a.click();
    URL.revokeObjectURL(url);
  }

  async function createRun() {
    if (!team || !keyHash || running) return;
    setRunning(true);
    setError(null);
    setNotice(null);
    try {
      const lines: CsvLine[] = [];
      for (const emp of active) {
        const raw = (amounts[emp.id] ?? "").trim();
        if (!raw && emp.defaultAmount.length === 0) continue;
        const amount: Asset[] = raw
          ? [{ unit: "lovelace", quantity: parseAdaToLovelace(raw).toString() }]
          : emp.defaultAmount;
        lines.push({ employeeId: emp.id, label: emp.label, address: emp.address, amount });
      }
      if (lines.length === 0) throw new Error("enter an amount for at least one employee");
      const { runId, requestIds } = await createPayrollRunDocs(team, lines, keyHash);
      if (submitAll) {
        let failed = 0;
        for (const id of requestIds) {
          try {
            await submitRequestDoc(team, id, keyHash);
          } catch {
            failed++;
          }
        }
        if (failed > 0) { const msg = `${failed} line(s) could not be auto-submitted — submit them from the run page.`; setNotice(msg); try { sessionStorage.setItem("cuefinance-payroll-flash", msg); } catch {} }
      }
      router.push(`/app/payroll/runs/${runId}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "could not create payroll run");
    } finally {
      setRunning(false);
    }
  }

  if (!team) return <p className="text-sm text-[#737871]">No team selected.</p>;
  if (!keyHash) {
    return (
      <div className="rounded-2xl border border-[#e4e7e2] bg-white p-6 text-sm">
        Connect your wallet and sign in (top right) to manage payroll.
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {error && <p className="rounded-xl border border-[#e8c9c9] bg-[#fdf0f0] px-4 py-2 text-sm text-[#8a2b23]">{error}</p>}
      {notice && <p className="rounded-xl border border-[#cfe3c3] bg-[#f2f8ec] px-4 py-2 text-sm text-[#2e5b1e]">{notice}</p>}

      <div className="rounded-2xl border border-[#e4e7e2] bg-white p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-medium">Employees</h2>
          <span className="flex gap-2">
            <button onClick={downloadTemplate} className="rounded-full border border-[#d8ddd4] px-3 py-1.5 text-xs font-medium">
              CSV template
            </button>
            <button onClick={() => setShowImport((v) => !v)} className="rounded-full bg-[#163300] px-3 py-1.5 text-xs font-medium text-white">
              Import CSV
            </button>
          </span>
        </div>

        {showImport && (
          <div className="mt-4 space-y-3 rounded-xl bg-[#f7f9f4] p-4">
            <p className="text-xs text-[#737871]">
              Columns: employee_id,label,address,unit,quantity,memo — one row per asset (lovelace quantities are integer lovelace). Max 200 rows.
            </p>
            <textarea
              className={`${inputCls} h-32 w-full font-mono text-xs`}
              value={csvText}
              onChange={(e) => { setCsvText(e.target.value); setCsvPreview(null); }}
              placeholder={"employee_id,label,address,unit,quantity\nemp-1,Alice,addr1...,lovelace,2000000000"}
            />
            <input
              type="file"
              accept=".csv,text/csv"
              className="text-sm"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void f.text().then(setCsvText);
              }}
            />
            <div className="flex gap-2">
              <button onClick={previewCsv} className="rounded-full border border-[#163300] px-3 py-1.5 text-xs font-medium">
                Preview
              </button>
              <button
                disabled={!csvPreview}
                onClick={() => void confirmImport()}
                className="rounded-full bg-[#163300] px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
              >
                Confirm import
              </button>
            </div>
            {csvPreview && (
              <ul className="space-y-1 text-sm">
                {csvPreview.map((l) => (
                  <li key={l.employeeId}>
                    <span className="font-medium">{l.label}</span>{" "}
                    <span className="text-[#737871]">
                      ({l.employeeId}) · {l.address.slice(0, 18)}… · {l.amount.map((a) => `${a.quantity} ${a.unit === "lovelace" ? "lovelace" : a.unit.slice(0, 10) + "…"}`).join(", ")}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        <div className="mt-4 grid gap-2 sm:grid-cols-[1fr_1fr_2fr_auto]">
          <input className={inputCls} placeholder="employee_id" value={empId} onChange={(e) => setEmpId(e.target.value)} />
          <input className={inputCls} placeholder="Name" value={empLabel} onChange={(e) => setEmpLabel(e.target.value)} />
          <input className={inputCls} placeholder="addr1… (payout address)" value={empAddress} onChange={(e) => setEmpAddress(e.target.value)} />
          <button onClick={() => void addEmployee()} className="rounded-lg bg-[#163300] px-4 py-2 text-sm font-medium text-white">
            Add
          </button>
        </div>

        {employees.length === 0 ? (
          <p className="mt-4 text-sm text-[#737871]">No employees yet — add one above or import a CSV.</p>
        ) : (
          <ul className="mt-4 divide-y divide-[#eef0ea]">
            {employees.map((emp) => (
              <li key={emp.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
                <span>
                  <span className="font-medium">{emp.label}</span>{" "}
                  <span className="font-mono text-[11px] text-[#737871]">
                    {emp.id} · {emp.address.slice(0, 18)}…
                  </span>
                  {!emp.active && <span className="ml-2 rounded-full bg-[#eef0ea] px-2 py-0.5 text-[11px]">inactive</span>}
                </span>
                {emp.active ? (
                  <button className="text-xs text-[#737871] underline" onClick={() => void setEmployeeActive(team, emp.id, false).catch((e) => setError(e instanceof Error ? e.message : "update failed"))}>
                    deactivate
                  </button>
                ) : (
                  <button className="text-xs text-[#163300] underline" onClick={() => void setEmployeeActive(team, emp.id, true).catch((e) => setError(e instanceof Error ? e.message : "update failed"))}>
                    reactivate
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="rounded-2xl border border-[#e4e7e2] bg-white p-5">
        <h2 className="font-medium">New payroll run</h2>
        <p className="mt-1 text-xs text-[#737871]">
          Amounts default from each employee's saved amounts; override per run in ADA. Lines become payment
          requests needing approval before execution.
        </p>
        {active.length === 0 ? (
          <p className="mt-3 text-sm text-[#737871]">Add or import employees first.</p>
        ) : (
          <>
            <ul className="mt-3 space-y-2">
              {active.map((emp) => (
                <li key={emp.id} className="flex flex-wrap items-center gap-3 text-sm">
                  <span className="w-44 font-medium">{emp.label}</span>
                  <input
                    className={`${inputCls} w-36`}
                    placeholder="ADA"
                    inputMode="decimal"
                    value={amounts[emp.id] ?? ""}
                    onChange={(e) => setAmounts({ ...amounts, [emp.id]: e.target.value })}
                  />
                  <span className="text-xs text-[#737871]">
                    {emp.defaultAmount.length > 0
                      ? `saved: ${emp.defaultAmount.map((a) => `${a.quantity} ${a.unit === "lovelace" ? "lovelace" : "token"}`).join(", ")}`
                      : "no saved amount"}
                  </span>
                </li>
              ))}
            </ul>
            <label className="mt-4 flex items-center gap-2 text-sm">
              <input type="checkbox" checked={submitAll} onChange={(e) => setSubmitAll(e.target.checked)} />
              Submit all lines for approval
            </label>
            <button disabled={running} onClick={() => void createRun()} className="mt-3 rounded-full bg-[#163300] px-5 py-2.5 text-sm font-medium text-white disabled:opacity-50">
              {running ? "Creating…" : "Create payroll run"}
            </button>
          </>
        )}
      </div>
    </div>
  );
}
