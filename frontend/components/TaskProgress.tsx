"use client";

import { useState } from "react";

export function TaskProgressCircle({
  progress,
  size = 48,
  label = "Task progress",
}: {
  progress: number;
  size?: number;
  label?: string;
}) {
  const value = Math.max(0, Math.min(100, Math.round(progress)));
  const stroke = Math.max(3, Math.round(size / 12));
  const radius = (size - stroke) / 2;
  const circumference = 2 * Math.PI * radius;
  const color = value === 100 ? "#059669" : value >= 60 ? "#4f46e5" : value >= 30 ? "#d97706" : "#64748b";
  return (
    <span
      className="relative inline-grid shrink-0 place-items-center"
      role="img"
      aria-label={`${label}: ${value}%`}
      title={`${value}% complete`}
      style={{ width: size, height: size, color, fontSize: size * 0.22 }}
    >
      <svg aria-hidden="true" className="absolute inset-0" viewBox={`0 0 ${size} ${size}`} width={size} height={size}>
        <circle cx={size / 2} cy={size / 2} r={radius} fill="none" stroke="currentColor" strokeOpacity=".16" strokeWidth={stroke} />
        <circle
          className="transition-[stroke-dashoffset] duration-300 motion-reduce:transition-none"
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke="currentColor"
          strokeWidth={stroke}
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={circumference * (1 - value / 100)}
          transform={`rotate(-90 ${size / 2} ${size / 2})`}
        />
      </svg>
      <span aria-hidden="true" className="relative font-bold leading-none tracking-tight">{value}%</span>
    </span>
  );
}

export function TaskProgressControl({
  progress,
  status,
  disabled = false,
  onSave,
  onChange,
  hideSaveButton = false,
  size = 48,
  label = "Task progress",
}: {
  progress: number;
  status: string;
  disabled?: boolean;
  onSave?: (progress: number) => Promise<boolean>;
  onChange?: (progress: number) => void;
  hideSaveButton?: boolean;
  size?: number;
  label?: string;
}) {
  const [draft, setDraft] = useState<{ value: number; baseline: number } | null>(null);
  const [saving, setSaving] = useState(false);
  const value = hideSaveButton ? progress : draft?.baseline === progress ? draft.value : progress;
  const dirty = !hideSaveButton && value !== progress;
  const save = async () => {
    if (!dirty || saving || !onSave) return;
    setSaving(true);
    try {
      if (await onSave(value)) setDraft(null);
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="flex items-center gap-3 min-w-[150px] w-full" aria-label={`Update ${label.toLowerCase()}`}>
      <TaskProgressCircle progress={status === "Completed" ? 100 : value} size={size} label={label} />
      <div className="min-w-0 flex-1">
        <input
          aria-label={`${label}, ${value}%`}
          type="range"
          min={0}
          max={hideSaveButton ? 100 : 99}
          step={1}
          value={status === "Completed" ? 100 : value}
          disabled={disabled || saving || status === "Completed"}
          onChange={(event) => {
            const nextVal = Number(event.target.value);
            if (hideSaveButton) {
              onChange?.(nextVal);
            } else {
              setDraft({ value: nextVal, baseline: progress });
            }
          }}
          className="w-full accent-indigo-600 disabled:opacity-60"
        />
        {!hideSaveButton && status !== "Completed" && (
          <button
            type="button"
            className="text-xs font-semibold text-indigo-600 hover:text-indigo-800 disabled:opacity-50"
            disabled={disabled || saving || !dirty}
            onClick={() => void save()}
          >
            {saving ? "Saving…" : dirty ? `Save ${value}%` : "Set progress"}
          </button>
        )}
      </div>
    </div>
  );
}
