'use strict';
const crypto = require('node:crypto');
function need(v, code) {
  if (!v) throw Object.assign(new Error(code), { safe: true });
}
function equal(a, b) {
  const x = Buffer.from(a),
    y = Buffer.from(b);
  try {
    return x.length === y.length && crypto.timingSafeEqual(x, y);
  } finally {
    x.fill(0);
    y.fill(0);
  }
}
function validatePassword(password) {
  need(
    typeof password === 'string' && password.length > 0,
    'NEW_PASSWORD_EMPTY',
  );
  need(password.length >= 16, 'NEW_PASSWORD_TOO_SHORT');
  need(password.length <= 128, 'NEW_PASSWORD_TOO_LONG');
  need(!/[^\x00-\x7f]/.test(password), 'NEW_PASSWORD_NON_ASCII');
  need(!/[\x00-\x20\x7f]/.test(password), 'NEW_PASSWORD_SPACE_OR_NONPRINTABLE');
}
function validate(admin, password, confirmation) {
  need(
    typeof admin === 'string' && admin.length > 0 && !/[\r\n\0]/.test(admin),
    'ADMIN_PASSWORD_REQUIRED',
  );
  validatePassword(password);
  need(
    typeof confirmation === 'string' && equal(password, confirmation),
    'NEW_PASSWORD_CONFIRMATION_MISMATCH',
  );
  need(!equal(admin, password), 'ADMIN_PASSWORD_REUSE_REJECTED');
}
function verifier(password, salt = crypto.randomBytes(16)) {
  validatePassword(password);
  need(Buffer.isBuffer(salt) && salt.length === 16, 'SCRAM_SALT_INVALID');
  const secret = Buffer.from(password),
    derived = crypto.pbkdf2Sync(secret, salt, 4096, 32, 'sha256');
  let client, stored, server;
  try {
    client = crypto.createHmac('sha256', derived).update('Client Key').digest();
    stored = crypto.createHash('sha256').update(client).digest();
    server = crypto.createHmac('sha256', derived).update('Server Key').digest();
    return (
      'SCRAM-SHA-256$4096:' +
      salt.toString('base64') +
      '$' +
      stored.toString('base64') +
      ':' +
      server.toString('base64')
    );
  } finally {
    secret.fill(0);
    derived.fill(0);
    client?.fill(0);
    stored?.fill(0);
    server?.fill(0);
  }
}
function roleSql(value) {
  need(
    /^SCRAM-SHA-256\$4096:[A-Za-z0-9+/]{22}==\$[A-Za-z0-9+/]{43}=:[A-Za-z0-9+/]{43}=$/.test(
      value,
    ),
    'SCRAM_VERIFIER_INVALID',
  );
  return (
    "CREATE ROLE armonia_booking_final_regression_runner LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '" +
    value +
    "'"
  );
}
module.exports = { validate, validatePassword, verifier, roleSql };
