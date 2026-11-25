export type AttendanceAuthState = 'valid' | 'expiring' | 'expired' | 'invalid' | 'missing';
export type AttendanceAuthSource = 'database' | 'env' | 'none';

export interface AttendanceAuthSummary {
  service: 'attendance';
  siteUrl: string;
  apiBase: string;
  status: AttendanceAuthState;
  source: AttendanceAuthSource;
  account: {
    saved: boolean;
    maskedUsername: string | null;
    updatedAt: number | null;
  };
  token: {
    hasToken: boolean;
    hasSecret: boolean;
    dingtalkId: number | null;
    expiresAt: number | null;
    remainingMs: number | null;
    updatedAt: number | null;
    lastVerifiedAt: number | null;
    lastError: string | null;
  };
}

export interface AttendanceCaptchaChallenge {
  challengeId: string;
  imageDataUrl: string;
  expiresAt: number;
}

export const attendanceAuthChangeKey = 'wnc:attendance-auth-updated';
export const attendanceSiteUrl = 'https://iollab.maisblog.cn/';
export const attendanceDefaultApiBase = 'https://backend.maisblog.cn/api';
