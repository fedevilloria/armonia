import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  ATTENDANCE_V2_CASES,
  digest,
} from './appointments-attendance-v2-authorization';
import { ATTENDANCE_CASES } from './appointments-attendance-authorization';
import {
  attendanceTarget,
  validateAttendanceTarget,
} from './appointments-attendance-v2-postgres.support';
describe('Attendance V2 independent isolation', () => {
  it('preserves all 22 original scenarios in the same order', () => {
    expect(ATTENDANCE_V2_CASES).toEqual(ATTENDANCE_CASES);
    expect(new Set(ATTENDANCE_V2_CASES).size).toBe(22);
  });
  it.each([
    'armonia',
    'armonia_booking_attendance_test',
    'armonia_booking_rescheduling_http_v2_test',
  ])('rejects historical or production database %s', (database) =>
    expect(() =>
      validateAttendanceTarget({ ...attendanceTarget(), database }),
    ).toThrow(),
  );
  it('fixes the new role and rejects V1 credentials target', () => {
    expect(attendanceTarget()).toEqual({
      host: 'localhost',
      port: 5432,
      database: 'armonia_booking_attendance_v2_test',
      username: 'armonia_booking_attendance_v2_test_runner',
    });
    expect(() =>
      validateAttendanceTarget({
        ...attendanceTarget(),
        username: 'armonia_booking_attendance_test_runner',
      }),
    ).toThrow();
  });
  it('keeps the historical authorization byte for byte intact', () =>
    expect(
      digest(
        readFileSync(join(__dirname, 'appointments-attendance-code.json')),
      ),
    ).toBe('807712cf011f71d855c0023ba374955136e09a1fc4fb813a8b2a30a2a6d9f0c3'));
  it('uses exclusively V2 testing, lock and evidence paths', () => {
    const runner = readFileSync(
      join(__dirname, 'run-attendance-v2-postgres.ps1'),
      'utf8',
    );
    const suite = readFileSync(
      join(__dirname, 'appointments-attendance-v2.postgres.e2e-spec.ts'),
      'utf8',
    );
    expect(runner).toContain('ArmoniaAttendanceV2Evidence');
    expect(suite).toContain('ArmoniaAttendanceV2Evidence');
    expect(runner).not.toContain("'ArmoniaAttendanceEvidence'");
    expect(runner).toContain('CreateNew');
    expect(suite).toContain('jest.retryTimes(0)');
    expect(suite).toContain('refuseStoppedCase');
    expect(suite).not.toMatch(/from ['"]\.\/appointments-attendance-(?!v2)/);
  });
});
