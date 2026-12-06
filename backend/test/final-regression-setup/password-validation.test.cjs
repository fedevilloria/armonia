'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict'),
  fs = require('node:fs'),
  path = require('node:path'),
  cp = require('node:child_process'),
  P = require('./credentials.cjs');
const good = 'SYNTHETIC_VALID_123456!';
const invalid = [
  ['', 'NEW_PASSWORD_EMPTY'],
  ['a'.repeat(15), 'NEW_PASSWORD_TOO_SHORT'],
  ['a'.repeat(129), 'NEW_PASSWORD_TOO_LONG'],
  ['a'.repeat(16) + '\u00e9', 'NEW_PASSWORD_NON_ASCII'],
  ['a'.repeat(16) + ' ', 'NEW_PASSWORD_SPACE_OR_NONPRINTABLE'],
  ['a'.repeat(16) + '\n', 'NEW_PASSWORD_SPACE_OR_NONPRINTABLE'],
  ['a'.repeat(16) + '\t', 'NEW_PASSWORD_SPACE_OR_NONPRINTABLE'],
  ['a'.repeat(16) + '\0', 'NEW_PASSWORD_SPACE_OR_NONPRINTABLE'],
  ['a'.repeat(16) + '\x7f', 'NEW_PASSWORD_SPACE_OR_NONPRINTABLE'],
];
for (const [value, code] of invalid)
  test('Node precise rejection ' + code, () =>
    assert.throws(
      () => P.validate('synthetic-admin', value, value),
      (e) => e.safe === true && e.message === code,
    ),
  );
test('confirmation mismatch has its own code', () =>
  assert.throws(
    () => P.validate('synthetic-admin', good, good + 'x'),
    /NEW_PASSWORD_CONFIRMATION_MISMATCH/,
  ));
test('admin reuse has its own code', () =>
  assert.throws(
    () => P.validate(good, good, good),
    /ADMIN_PASSWORD_REUSE_REJECTED/,
  ));
for (const value of [
  'a'.repeat(16),
  'a'.repeat(128),
  good,
  'A1!@#$%^&*()_+-=[]{};:\'",.<>/?\\|',
])
  test('accepts valid synthetic ASCII boundary or symbols', () =>
    assert.doesNotThrow(() => P.validate('synthetic-admin', value, value)));
test('PowerShell validates real SecureString cases and reservation ordering without any network', () => {
  const output = cp.execFileSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      path.join(__dirname, 'password-validation.test.ps1'),
    ],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
  );
  assert.equal(output.trim(), 'POWERSHELL_PASSWORD_CASES_PASSED 13');
});
test('launcher validates before evidence and child', () => {
  const s = fs.readFileSync(
    path.join(__dirname, 'run-final-regression-setup.ps1'),
    'utf8',
  );
  assert.ok(
    s.indexOf('Get-PasswordValidationCode $admin $new $confirm') <
      s.indexOf('[IO.Directory]::CreateDirectory($evidence)'),
  );
  assert.ok(
    s.indexOf('Get-PasswordValidationCode $admin $new $confirm') <
      s.indexOf('$child.Start()'),
  );
  assert.ok(s.includes('Write-Host $validation'));
});
