import { useEffect, useState } from "react";

/** A report open longer than this is overdue (HOA-127 Req 3.3). */
export const REPORT_OVERDUE_MS = 24 * 60 * 60 * 1000;

/** True when a report created at `createdAt` has been open more than 24 hours. */
export function isReportOverdue(
  createdAt: string | Date,
  now: number = Date.now(),
): boolean {
  return now - new Date(createdAt).getTime() > REPORT_OVERDUE_MS;
}

/** Compact age such as "5m", "3h" or "2d". */
export function formatReportAge(
  createdAt: string | Date,
  now: number = Date.now(),
): string {
  const minutes = Math.max(
    0,
    Math.floor((now - new Date(createdAt).getTime()) / 60000),
  );
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

/** The current time, refreshed every minute so ages and Overdue stay current. */
export function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(id);
  }, []);
  return now;
}
