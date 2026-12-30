import { addDays } from '../common/time.js';
import type { DayStatus } from '../generated/prisma/client.js';

export const MILESTONES = [3, 7, 14, 21, 30, 60, 90, 180, 365, 730, 1095];

export interface Day {
  day: string;
  status: DayStatus;
}

// A streak is unbroken days without a relapse. Resisting temptation counts. An unmarked today does not break it yet.
export function stats(days: Day[], today: string) {
  const byDay = new Map(days.map((d) => [d.day, d.status]));
  const kept = (day: string) => byDay.get(day) === 'CLEAN' || byDay.get(day) === 'TEMPTED';

  let cursor = byDay.has(today) ? today : addDays(today, -1);
  let current = 0;
  let since: string | null = null;
  while (kept(cursor)) {
    current += 1;
    since = cursor;
    cursor = addDays(cursor, -1);
  }

  let best = 0;
  let run = 0;
  let previous = '';
  for (const { day, status } of [...days].sort((a, b) => a.day.localeCompare(b.day))) {
    if (status === 'RELAPSED') run = 0;
    else run = run && addDays(previous, 1) === day ? run + 1 : 1;
    previous = day;
    best = Math.max(best, run);
  }

  return {
    current,
    since,
    best,
    // Never goes down: a relapse does not erase the days someone turned up.
    shownUp: days.length,
    milestone: [...MILESTONES].reverse().find((m) => m <= current) ?? null,
    next: MILESTONES.find((m) => m > current) ?? null,
  };
}
