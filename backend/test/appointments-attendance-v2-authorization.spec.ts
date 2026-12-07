import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  verifyAttendanceCode,
  verifyAttendancePins,
  digest,
  attendanceMigrations,
} from './appointments-attendance-v2-authorization';
const branch = 'integracion-clinica-back2-back3',
  head = '988ca77abbe4a65d7c2d24485381dda64ead6c91';
describe('Attendance code authorization independent of preflight and PostgreSQL', () => {
  it('preserves historical V2 authorization and rejects newly corrected unapproved testing', () => {
    expect(
      digest(
        readFileSync(join(__dirname, 'appointments-attendance-v2-code.json')),
      ),
    ).toBe('a655df0ce82b38d38b117dca4d4ba0788e7481c0ea1a71704c0f7c9dc6a97fb5');
    expect(() => verifyAttendanceCode()).toThrow('ATTENDANCE_V2_CODE_CHANGED');
    expect(attendanceMigrations()).toHaveLength(20);
  });
  it('rejects a changed source file', () =>
    expect(() =>
      verifyAttendancePins(
        { branch, head, files: { 'backend/src/fixture.ts': digest('before') } },
        () => Buffer.from('after'),
        { branch, head },
      ),
    ).toThrow('ATTENDANCE_V2_CODE_CHANGED'));
  it('rejects branch or HEAD drift', () =>
    expect(() =>
      verifyAttendancePins({ branch, head, files: {} }, () => Buffer.from(''), {
        branch: 'other',
        head,
      }),
    ).toThrow('ATTENDANCE_V2_GIT_CHANGED'));
  it('rejects empty and out-of-scope manifests', () => {
    expect(() =>
      verifyAttendancePins({ branch, head, files: {} }, () => Buffer.from(''), {
        branch,
        head,
      }),
    ).toThrow();
    expect(() =>
      verifyAttendancePins(
        { branch, head, files: { '.env': digest('x') } },
        () => Buffer.from('x'),
        { branch, head },
      ),
    ).toThrow();
  });
  it('defines all 22 scenarios and postcommit checks precede protective abort', () => {
    const s = readFileSync(
      join(__dirname, 'appointments-attendance-v2.postgres.e2e-spec.ts'),
      'utf8',
    );
    expect(s).toContain('FOR_UPDATE_BLOCK_OBSERVED');
    expect(s).toContain(
      'completedScenarios.size !== ATTENDANCE_V2_CASES.length',
    );
    const start = s.indexOf('async function concurrent('),
      end = s.indexOf("guarded('BLOCKING_STATUSES'");
    const part = s.slice(start, end);
    expect(part.indexOf('await remember(')).toBeLessThan(
      part.indexOf('p.abort()'),
    );
    expect(s).not.toMatch(
      /AppModule|AppDataSource|runMigrations|\.synchronize\(/,
    );
  });
  it('launcher captures all authorization output before checking exit, and defaults to offline', () => {
    const s = readFileSync(
      join(__dirname, 'run-attendance-v2-postgres.ps1'),
      'utf8',
    );
    expect(s).toContain('$hashLines=@(& node.exe -e $validationScript)');
    expect(s).not.toContain('Select-Object -First 1');
    expect(s).toContain("$Mode='ValidateOnly'");
    expect(s).toContain('-AsSecureString');
    expect(s).toContain('CreateNew');
    expect(s).toContain('WaitForExit(300000)');
    expect(s).toContain('EXPLICIT_AUTHORIZATION_REQUIRED');
  });
});
