const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { DATA_DIR } = require('./config');

const CREDENTIAL_PATH = path.join(DATA_DIR, 'credentials.dat');
const ENTROPY = 'GZHU Reading Desk v1';

function runDpapi(mode, input, scope = 'CurrentUser') {
  if (process.platform !== 'win32') throw new Error('自动登录凭据加密仅支持 Windows');
  if (!['CurrentUser', 'LocalMachine'].includes(scope)) throw new Error('不支持的加密范围');
  const entropy = ENTROPY.replace(/'/g, "''");
  const scopeExpression = `[Security.Cryptography.DataProtectionScope]::${scope}`;
  const script = mode === 'protect'
    ? `Add-Type -AssemblyName System.Security; $plain=[Console]::In.ReadToEnd(); $bytes=[Text.Encoding]::UTF8.GetBytes($plain); $entropy=[Text.Encoding]::UTF8.GetBytes('${entropy}'); $cipher=[Security.Cryptography.ProtectedData]::Protect($bytes,$entropy,${scopeExpression}); [Console]::Out.Write([Convert]::ToBase64String($cipher))`
    : `Add-Type -AssemblyName System.Security; $encoded=[Console]::In.ReadToEnd(); $cipher=[Convert]::FromBase64String($encoded); $entropy=[Text.Encoding]::UTF8.GetBytes('${entropy}'); $bytes=[Security.Cryptography.ProtectedData]::Unprotect($cipher,$entropy,${scopeExpression}); [Console]::Out.Write([Text.Encoding]::UTF8.GetString($bytes))`;
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], {
    input,
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 1024 * 1024
  });
  if (result.status !== 0 || !result.stdout) throw new Error('Windows 无法加密登录信息，请确认当前用户账户可用');
  return result.stdout.trim();
}

function protectPayload(payload) {
  try { return { scope: 'CurrentUser', cipher: runDpapi('protect', payload, 'CurrentUser') }; }
  catch { return { scope: 'LocalMachine', cipher: runDpapi('protect', payload, 'LocalMachine') }; }
}

function validate(studentId, password) {
  if (!/^\d{5,20}$/.test(String(studentId || '').trim())) throw new Error('请输入有效的学号');
  if (!String(password || '').length) throw new Error('请输入密码');
  if (String(password).length > 256) throw new Error('密码长度异常');
}

function saveCredentials(studentId, password) {
  const normalizedId = String(studentId).trim();
  validate(normalizedId, password);
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const payload = JSON.stringify({ studentId: normalizedId, password: String(password) });
  const protectedValue = protectPayload(payload);
  fs.writeFileSync(CREDENTIAL_PATH, `${protectedValue.scope}:${protectedValue.cipher}\n`, { encoding: 'utf8', mode: 0o600 });
  return credentialStatus();
}

function loadCredentials() {
  if (!fs.existsSync(CREDENTIAL_PATH)) return null;
  try {
    const stored = fs.readFileSync(CREDENTIAL_PATH, 'utf8').trim();
    const separator = stored.indexOf(':');
    if (separator < 0) throw new Error('凭据格式无效');
    const scope = stored.slice(0, separator);
    const encoded = stored.slice(separator + 1);
    const value = JSON.parse(runDpapi('unprotect', encoded, scope));
    validate(value.studentId, value.password);
    return value;
  } catch {
    throw new Error('保存的登录信息无法解密，请删除后重新保存');
  }
}

function deleteCredentials() {
  fs.rmSync(CREDENTIAL_PATH, { force: true });
  return credentialStatus();
}

function maskStudentId(value) {
  const text = String(value || '');
  if (text.length <= 4) return '*'.repeat(text.length);
  return `${text.slice(0, 3)}${'*'.repeat(Math.max(3, text.length - 6))}${text.slice(-3)}`;
}

function credentialStatus() {
  if (!fs.existsSync(CREDENTIAL_PATH)) return { saved: false, maskedStudentId: '' };
  try {
    const value = loadCredentials();
    const scope = fs.readFileSync(CREDENTIAL_PATH, 'utf8').split(':', 1)[0];
    return { saved: true, maskedStudentId: maskStudentId(value.studentId), protection: scope === 'CurrentUser' ? 'current-user' : 'local-machine' };
  } catch (error) {
    return { saved: true, invalid: true, maskedStudentId: '', message: error.message };
  }
}

module.exports = { CREDENTIAL_PATH, saveCredentials, loadCredentials, deleteCredentials, credentialStatus, maskStudentId, runDpapi };
