import type { Dates } from './dispatch';

export const attendancePeriods = { day: 'Day', week: 'Week', month: 'Month' } as const;
export type AttendancePeriod = keyof typeof attendancePeriods;
export const attendanceSlots = ['Morning in', 'Morning out', 'Afternoon in', 'Afternoon out', 'Evening in', 'Evening out'] as const;
export const attendanceLabels = {
  normal: 'Normal', late: 'Late', early: 'Early leave', unsigned: 'Not signed',
  trip: 'Business trip', leave: 'Leave', rest: 'Rest day', other: 'Other',
} as const;

export interface AttendancePunch {
  time: string | null;
  state: keyof typeof attendanceLabels | null;
}

export interface AttendanceDay {
  date: string;
  punches: AttendancePunch[];
}

export interface AttendanceReport {
  period: AttendancePeriod;
  dates: Dates;
  days: AttendanceDay[];
  source: 'day-detail' | 'query' | 'statistics';
}
