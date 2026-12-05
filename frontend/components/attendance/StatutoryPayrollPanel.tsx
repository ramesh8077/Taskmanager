"use client";

import { useCallback, useEffect, useState } from "react";
import toast from "react-hot-toast";
import API from "@/lib/axios";
import { useAuth } from "@/context/AuthContext";
import { can } from "@/lib/rbac";

interface PayrollRow {
  userId: number;
  employeeId: string;
  name: string;
  department: string;
  uan: string;
  esicIpNumber: string;
  ptState: string;
  daysInMonth: number;
  paidDays: number;
  lopDays: number;
  overtimeHours: number;
  nightAllowance: number;
  fieldAllowance: number;
  hazardousAllowance: number;
  totalAllowance: number;
  earnedGross: number;
  epfWages: number;
  employeePf: number;
  employerPfTotal: number;
  employeeEsic: number;
  employerEsic: number;
  professionalTax: number;
  netPayable: number;
}

interface AllowanceRow {
  id: number;
  name: string;
  department: string;
  shiftName: string;
  shiftType: string;
  isNightShift: boolean;
  isHazardous: boolean;
  nightDays: number;
  fieldDays: number;
  hazardousDays: number;
  nightAllowance: number;
  fieldAllowance: number;
  hazardousAllowance: number;
  totalAllowance: number;
  overtimeHours: number;
  overtimeMultiplier: number;
}

interface PayrollProfileItem {
  id: number;
  name: string;
  department: string;
  employeeId: string;
  profile: {
    userId: number;
    uan: string;
    pfMemberId: string;
    esicIpNumber: string;
    pan: string;
    ptState: string;
    basicSalary: number;
    daAmount: number;
    hraAmount: number;
    otherAllowances: number;
    pfApplicable: boolean;
    pfCapAtCeiling: boolean;
    esicApplicable: boolean;
    ptApplicable: boolean;
  };
}

export default function StatutoryPayrollPanel({ month }: { month: string }) {
  const { user } = useAuth();
  const [subTab, setSubTab] = useState<"muster" | "allowances" | "profiles">("muster");
  const [rows, setRows] = useState<PayrollRow[]>([]);
  const [totals, setTotals] = useState<Record<string, number> | null>(null);
  const [allowanceMatrix, setAllowanceMatrix] = useState<AllowanceRow[]>([]);
  const [profiles, setProfiles] = useState<PayrollProfileItem[]>([]);
  const [editingProfile, setEditingProfile] = useState<PayrollProfileItem | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const canExport = can(user, "payroll:export");
  const canManage = can(user, "payroll:manage");

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [payRes, allowRes, profRes] = await Promise.all([
        API.get<{ success: boolean; data: { rows: PayrollRow[]; totals: Record<string, number> } }>(
          "/attendance/payroll/summary",
          { params: { month } }
        ),
        API.get<{ success: boolean; data: { matrix: AllowanceRow[] } }>(
          "/attendance/allowances/matrix",
          { params: { month } }
        ),
        API.get<{ success: boolean; data: { profiles: PayrollProfileItem[] } }>(
          "/attendance/payroll/profiles"
        ),
      ]);
      setRows(payRes.data.data.rows || []);
      setTotals(payRes.data.data.totals || null);
      setAllowanceMatrix(allowRes.data.data.matrix || []);
      setProfiles(profRes.data.data.profiles || []);
    } catch {
      toast.error("Unable to load statutory payroll & shift allowance data.");
    } finally {
      setLoading(false);
    }
  }, [month]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadData();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [loadData]);

  async function downloadFile(format: "muster" | "ecr" | "esic" | "pt", filename: string) {
    try {
      const resp = await API.get("/attendance/payroll/export", {
        params: { month, format },
        responseType: "blob",
      });
      const url = window.URL.createObjectURL(new Blob([resp.data]));
      const link = document.createElement("a");
      link.href = url;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.URL.revokeObjectURL(url);
      toast.success(`Downloaded ${filename}`);
    } catch {
      toast.error("Export failed (requires payroll export permission).");
    }
  }

  async function saveProfile(e: React.FormEvent) {
    e.preventDefault();
    if (!editingProfile) return;
    setSaving(true);
    try {
      await API.put("/attendance/payroll/profiles", {
        ...editingProfile.profile,
        userId: editingProfile.id,
      });
      toast.success(`Statutory profile saved for ${editingProfile.name}.`);
      setEditingProfile(null);
      await loadData();
    } catch {
      toast.error("Failed to save statutory profile.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-3.5">
      <div className="rounded-xl border t-border-subtle t-bg-card p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold t-text-primary">
              PF, ESIC, PT Statutory Export &amp; Shift Allowance Matrix ({month})
            </h2>
            <p className="text-[11px] t-text-muted">
              Auto-computed from attendance muster roll, LOP days, overtime, and night/hazardous/field shift allowances.
            </p>
          </div>
          {canExport && (
            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                onClick={() => void downloadFile("muster", `muster-roll-${month}.csv`)}
                className="work-item-create-button is-primary !min-h-[30px] !text-xs"
              >
                Muster Roll (.csv)
              </button>
              <button
                type="button"
                onClick={() => void downloadFile("ecr", `epfo-ecr-${month}.txt`)}
                className="work-item-create-button !min-h-[30px] !text-xs"
              >
                EPFO ECR (.txt)
              </button>
              <button
                type="button"
                onClick={() => void downloadFile("esic", `esic-challan-${month}.csv`)}
                className="work-item-create-button !min-h-[30px] !text-xs"
              >
                ESIC (.csv)
              </button>
              <button
                type="button"
                onClick={() => void downloadFile("pt", `pt-challan-${month}.csv`)}
                className="work-item-create-button !min-h-[30px] !text-xs"
              >
                PT Challan (.csv)
              </button>
            </div>
          )}
        </div>

        {totals && (
          <div className="grid gap-2 sm:grid-cols-5">
            <div className="rounded-lg border t-border-subtle p-2.5">
              <p className="text-[10px] t-text-muted">Earned Gross</p>
              <p className="text-sm font-bold t-text-primary">₹{Math.round(totals.totalEarnedGross || 0).toLocaleString("en-IN")}</p>
            </div>
            <div className="rounded-lg border t-border-subtle p-2.5">
              <p className="text-[10px] t-text-muted">Shift Allowances</p>
              <p className="text-sm font-bold text-emerald-500">₹{Math.round(totals.totalShiftAllowances || 0).toLocaleString("en-IN")}</p>
            </div>
            <div className="rounded-lg border t-border-subtle p-2.5">
              <p className="text-[10px] t-text-muted">Total EPF (EE+ER)</p>
              <p className="text-sm font-bold t-text-primary">
                ₹{Math.round((totals.totalEmployeePf || 0) + (totals.totalEmployerPf || 0)).toLocaleString("en-IN")}
              </p>
            </div>
            <div className="rounded-lg border t-border-subtle p-2.5">
              <p className="text-[10px] t-text-muted">ESIC + PT</p>
              <p className="text-sm font-bold t-text-primary">
                ₹{Math.round((totals.totalEmployeeEsic || 0) + (totals.totalEmployerEsic || 0) + (totals.totalPt || 0)).toLocaleString("en-IN")}
              </p>
            </div>
            <div className="rounded-lg border t-border-subtle p-2.5">
              <p className="text-[10px] t-text-muted">Net Payable</p>
              <p className="text-sm font-bold text-[var(--accent)]">₹{Math.round(totals.totalNetPayable || 0).toLocaleString("en-IN")}</p>
            </div>
          </div>
        )}

        <div className="flex flex-wrap gap-1.5 border-b t-border-subtle pb-2">
          <button
            type="button"
            onClick={() => setSubTab("muster")}
            className={`work-item-create-button !min-h-[28px] !px-2.5 !text-xs ${subTab === "muster" ? "is-primary" : ""}`}
          >
            Muster Roll &amp; Statutory
          </button>
          <button
            type="button"
            onClick={() => setSubTab("allowances")}
            className={`work-item-create-button !min-h-[28px] !px-2.5 !text-xs ${subTab === "allowances" ? "is-primary" : ""}`}
          >
            Shift Allowance &amp; Night-Shift Matrix
          </button>
          {canManage && (
            <button
              type="button"
              onClick={() => setSubTab("profiles")}
              className={`work-item-create-button !min-h-[28px] !px-2.5 !text-xs ${subTab === "profiles" ? "is-primary" : ""}`}
            >
              Employee Statutory Profiles ({profiles.length})
            </button>
          )}
        </div>

        {loading ? (
          <p className="text-xs t-text-muted py-4">Computing muster roll &amp; allowances…</p>
        ) : subTab === "muster" ? (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b t-border-subtle t-text-muted">
                  <th className="py-2 pr-3">Employee</th>
                  <th className="py-2 pr-3">Paid / LOP</th>
                  <th className="py-2 pr-3">Allowances</th>
                  <th className="py-2 pr-3">Earned Gross</th>
                  <th className="py-2 pr-3">EE EPF / ER EPF</th>
                  <th className="py-2 pr-3">ESIC (EE/ER)</th>
                  <th className="py-2 pr-3">PT</th>
                  <th className="py-2">Net Payable</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)]">
                {rows.map((r) => (
                  <tr key={r.userId}>
                    <td className="py-2 pr-3">
                      <p className="font-semibold t-text-primary">{r.name}</p>
                      <p className="text-[10px] t-text-muted">
                        {r.employeeId} · UAN: {r.uan || "Not set"} · {r.ptState}
                      </p>
                    </td>
                    <td className="py-2 pr-3 t-text-secondary">
                      {r.paidDays}d / <span className={r.lopDays > 0 ? "text-red-500 font-semibold" : ""}>{r.lopDays}d LOP</span>
                    </td>
                    <td className="py-2 pr-3 text-emerald-500">₹{r.totalAllowance}</td>
                    <td className="py-2 pr-3 font-medium t-text-primary">₹{r.earnedGross.toLocaleString("en-IN")}</td>
                    <td className="py-2 pr-3 t-text-secondary">₹{r.employeePf} / ₹{r.employerPfTotal}</td>
                    <td className="py-2 pr-3 t-text-secondary">₹{r.employeeEsic} / ₹{r.employerEsic}</td>
                    <td className="py-2 pr-3 t-text-secondary">₹{r.professionalTax}</td>
                    <td className="py-2 font-bold t-text-primary">₹{r.netPayable.toLocaleString("en-IN")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : subTab === "allowances" ? (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b t-border-subtle t-text-muted">
                  <th className="py-2 pr-3">Member &amp; Shift</th>
                  <th className="py-2 pr-3">Night Duty</th>
                  <th className="py-2 pr-3">Field Duty</th>
                  <th className="py-2 pr-3">Hazardous</th>
                  <th className="py-2 pr-3">OT (Multiplier)</th>
                  <th className="py-2">Total Allowance</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)]">
                {allowanceMatrix.map((m) => (
                  <tr key={m.id}>
                    <td className="py-2 pr-3">
                      <p className="font-semibold t-text-primary">{m.name}</p>
                      <p className="text-[10px] t-text-muted">
                        {m.shiftName} ({m.shiftType})
                      </p>
                    </td>
                    <td className="py-2 pr-3 t-text-secondary">{m.nightDays}d · ₹{m.nightAllowance}</td>
                    <td className="py-2 pr-3 t-text-secondary">{m.fieldDays}d · ₹{m.fieldAllowance}</td>
                    <td className="py-2 pr-3 t-text-secondary">{m.hazardousDays}d · ₹{m.hazardousAllowance}</td>
                    <td className="py-2 pr-3 t-text-secondary">{m.overtimeHours}h ({m.overtimeMultiplier}x)</td>
                    <td className="py-2 font-bold text-emerald-500">₹{m.totalAllowance}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b t-border-subtle t-text-muted">
                  <th className="py-2 pr-3">Employee</th>
                  <th className="py-2 pr-3">UAN / ESIC IP / PAN</th>
                  <th className="py-2 pr-3">Basic + DA / HRA</th>
                  <th className="py-2 pr-3">PT State &amp; Flags</th>
                  <th className="py-2">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)]">
                {profiles.map((item) => (
                  <tr key={item.id}>
                    <td className="py-2 pr-3">
                      <p className="font-semibold t-text-primary">{item.name}</p>
                      <p className="text-[10px] t-text-muted">{item.department} · {item.employeeId}</p>
                    </td>
                    <td className="py-2 pr-3 t-text-secondary">
                      UAN: {item.profile.uan || "—"} · ESIC: {item.profile.esicIpNumber || "—"} · PAN: {item.profile.pan || "—"}
                    </td>
                    <td className="py-2 pr-3 t-text-secondary">
                      ₹{Number(item.profile.basicSalary) + Number(item.profile.daAmount)} + ₹{item.profile.hraAmount}
                    </td>
                    <td className="py-2 pr-3 t-text-secondary">
                      {item.profile.ptState} · {[item.profile.pfApplicable && "PF", item.profile.esicApplicable && "ESIC", item.profile.ptApplicable && "PT"].filter(Boolean).join(", ")}
                    </td>
                    <td className="py-2">
                      <button
                        type="button"
                        onClick={() => setEditingProfile(JSON.parse(JSON.stringify(item)))}
                        className="work-item-create-button !min-h-[26px] !px-2 !text-[11px]"
                      >
                        Edit Statutory
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {editingProfile && (
        <div className="work-item-dialog-backdrop" role="dialog" aria-modal="true">
          <form
            onSubmit={(e) => void saveProfile(e)}
            className="w-full max-w-lg rounded-xl border t-border-subtle bg-[var(--modal-bg)] p-4 shadow-xl space-y-3 text-xs"
          >
            <h3 className="text-sm font-semibold t-text-primary">
              Statutory &amp; Salary Profile · {editingProfile.name}
            </h3>
            <div className="grid gap-2.5 sm:grid-cols-2">
              <label className="t-text-secondary">
                EPFO UAN
                <input
                  type="text"
                  value={editingProfile.profile.uan || ""}
                  onChange={(e) =>
                    setEditingProfile({ ...editingProfile, profile: { ...editingProfile.profile, uan: e.target.value } })
                  }
                  className="mt-1 w-full rounded-lg border t-border-subtle bg-[var(--surface-input)] px-2.5 py-1.5 t-text-primary"
                />
              </label>
              <label className="t-text-secondary">
                ESIC IP Number
                <input
                  type="text"
                  value={editingProfile.profile.esicIpNumber || ""}
                  onChange={(e) =>
                    setEditingProfile({ ...editingProfile, profile: { ...editingProfile.profile, esicIpNumber: e.target.value } })
                  }
                  className="mt-1 w-full rounded-lg border t-border-subtle bg-[var(--surface-input)] px-2.5 py-1.5 t-text-primary"
                />
              </label>
              <label className="t-text-secondary">
                PAN
                <input
                  type="text"
                  value={editingProfile.profile.pan || ""}
                  onChange={(e) =>
                    setEditingProfile({ ...editingProfile, profile: { ...editingProfile.profile, pan: e.target.value.toUpperCase() } })
                  }
                  className="mt-1 w-full rounded-lg border t-border-subtle bg-[var(--surface-input)] px-2.5 py-1.5 t-text-primary"
                />
              </label>
              <label className="t-text-secondary">
                Professional Tax State
                <select
                  value={editingProfile.profile.ptState}
                  onChange={(e) =>
                    setEditingProfile({ ...editingProfile, profile: { ...editingProfile.profile, ptState: e.target.value } })
                  }
                  className="mt-1 w-full rounded-lg border t-border-subtle bg-[var(--surface-input)] px-2.5 py-1.5 t-text-primary"
                >
                  <option value="MH">Maharashtra (MH)</option>
                  <option value="KA">Karnataka (KA)</option>
                  <option value="GJ">Gujarat (GJ)</option>
                  <option value="TN">Tamil Nadu (TN)</option>
                  <option value="WB">West Bengal (WB)</option>
                  <option value="TS">Telangana (TS)</option>
                  <option value="AP">Andhra Pradesh (AP)</option>
                  <option value="DL">Delhi / Exempt (DL)</option>
                </select>
              </label>
              <label className="t-text-secondary">
                Basic Salary (₹)
                <input
                  type="number"
                  min={0}
                  value={editingProfile.profile.basicSalary}
                  onChange={(e) =>
                    setEditingProfile({ ...editingProfile, profile: { ...editingProfile.profile, basicSalary: Number(e.target.value) } })
                  }
                  className="mt-1 w-full rounded-lg border t-border-subtle bg-[var(--surface-input)] px-2.5 py-1.5 t-text-primary"
                />
              </label>
              <label className="t-text-secondary">
                HRA (₹)
                <input
                  type="number"
                  min={0}
                  value={editingProfile.profile.hraAmount}
                  onChange={(e) =>
                    setEditingProfile({ ...editingProfile, profile: { ...editingProfile.profile, hraAmount: Number(e.target.value) } })
                  }
                  className="mt-1 w-full rounded-lg border t-border-subtle bg-[var(--surface-input)] px-2.5 py-1.5 t-text-primary"
                />
              </label>
              <label className="t-text-secondary">
                DA (₹)
                <input
                  type="number"
                  min={0}
                  value={editingProfile.profile.daAmount}
                  onChange={(e) =>
                    setEditingProfile({ ...editingProfile, profile: { ...editingProfile.profile, daAmount: Number(e.target.value) } })
                  }
                  className="mt-1 w-full rounded-lg border t-border-subtle bg-[var(--surface-input)] px-2.5 py-1.5 t-text-primary"
                />
              </label>
              <label className="t-text-secondary">
                Other Allowances (₹)
                <input
                  type="number"
                  min={0}
                  value={editingProfile.profile.otherAllowances}
                  onChange={(e) =>
                    setEditingProfile({ ...editingProfile, profile: { ...editingProfile.profile, otherAllowances: Number(e.target.value) } })
                  }
                  className="mt-1 w-full rounded-lg border t-border-subtle bg-[var(--surface-input)] px-2.5 py-1.5 t-text-primary"
                />
              </label>
            </div>
            <div className="flex flex-wrap gap-3 pt-1">
              <label className="flex items-center gap-1.5 t-text-secondary">
                <input
                  type="checkbox"
                  checked={editingProfile.profile.pfApplicable}
                  onChange={(e) =>
                    setEditingProfile({ ...editingProfile, profile: { ...editingProfile.profile, pfApplicable: e.target.checked } })
                  }
                />
                PF Applicable
              </label>
              <label className="flex items-center gap-1.5 t-text-secondary">
                <input
                  type="checkbox"
                  checked={editingProfile.profile.pfCapAtCeiling}
                  onChange={(e) =>
                    setEditingProfile({ ...editingProfile, profile: { ...editingProfile.profile, pfCapAtCeiling: e.target.checked } })
                  }
                />
                Cap EPF at ₹15,000
              </label>
              <label className="flex items-center gap-1.5 t-text-secondary">
                <input
                  type="checkbox"
                  checked={editingProfile.profile.esicApplicable}
                  onChange={(e) =>
                    setEditingProfile({ ...editingProfile, profile: { ...editingProfile.profile, esicApplicable: e.target.checked } })
                  }
                />
                ESIC Applicable
              </label>
              <label className="flex items-center gap-1.5 t-text-secondary">
                <input
                  type="checkbox"
                  checked={editingProfile.profile.ptApplicable}
                  onChange={(e) =>
                    setEditingProfile({ ...editingProfile, profile: { ...editingProfile.profile, ptApplicable: e.target.checked } })
                  }
                />
                PT Applicable
              </label>
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setEditingProfile(null)} className="work-item-dialog-cancel !min-h-[30px] !text-xs">
                Cancel
              </button>
              <button type="submit" disabled={saving} className="work-item-create-button is-primary !min-h-[30px] !text-xs">
                {saving ? "Saving…" : "Save Profile"}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
