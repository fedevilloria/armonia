import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  ATTENDANCE_V3_CASES,
  digest,
} from './appointments-attendance-v3-authorization';
import { ATTENDANCE_CASES } from './appointments-attendance-authorization';
import {
  attendanceTarget,
  validateAttendanceTarget,
} from './appointments-attendance-v3-postgres.support';
describe('Attendance V3 independent isolation', () => {
  it('preserves all 22 original scenarios in the same order', () => {
    expect(ATTENDANCE_V3_CASES).toEqual(ATTENDANCE_CASES);
    expect(new Set(ATTENDANCE_V3_CASES).size).toBe(22);
  });
  it.each([
    'armonia',
    'armonia_booking_attendance_test',
    'armonia_booking_attendance_v2_test',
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
      database: 'armonia_booking_attendance_v3_test',
      username: 'armonia_booking_attendance_v3_test_runner',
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
  it('uses exclusively V3 testing, lock and evidence paths', () => {
    const runner = readFileSync(
      join(__dirname, 'run-attendance-v3-postgres.ps1'),
      'utf8',
    );
    const suite = readFileSync(
      join(__dirname, 'appointments-attendance-v3.postgres.e2e-spec.ts'),
      'utf8',
    );
    expect(runner).toContain('ArmoniaAttendanceV3Evidence');
    expect(suite).toContain('ArmoniaAttendanceV3Evidence');
    expect(runner).not.toContain("'ArmoniaAttendanceEvidence'");
    expect(runner).toContain('CreateNew');
    expect(suite).toContain('jest.retryTimes(0)');
    expect(suite).toContain('refuseStoppedCase');
    expect(suite).not.toMatch(/from ['"]\.\/appointments-attendance-(?!v3)/);
  });
});
it('preserves historical V2 authorization and all22 scenario bodies after destination-only renaming', () => {
  expect(
    digest(
      readFileSync(join(__dirname, 'appointments-attendance-v2-code.json')),
    ),
  ).toBe('a655df0ce82b38d38b117dca4d4ba0788e7481c0ea1a71704c0f7c9dc6a97fb5');
  const v3 = readFileSync(
    join(__dirname, 'appointments-attendance-v3.postgres.e2e-spec.ts'),
    'utf8',
  );
  const v2 = readFileSync(
    join(__dirname, 'appointments-attendance-v2.postgres.e2e-spec.ts'),
    'utf8',
  );
  expect(
    v3
      .replaceAll('attendance-v3', 'attendance-v2')
      .replaceAll('attendance_v3', 'attendance_v2')
      .replaceAll('AttendanceV3', 'AttendanceV2')
      .replaceAll('ATTENDANCE_V3', 'ATTENDANCE_V2'),
  ).toBe(v2);
});
