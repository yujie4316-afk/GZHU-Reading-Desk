const { spawn } = require('child_process');

function notify(title, message) {
  if (process.platform !== 'win32') return;
  const safeTitle = String(title).replace(/'/g, "''");
  const safeMessage = String(message).replace(/'/g, "''");
  const script = `Add-Type -AssemblyName System.Windows.Forms; Add-Type -AssemblyName System.Drawing; $n=New-Object System.Windows.Forms.NotifyIcon; $n.Icon=[System.Drawing.SystemIcons]::Information; $n.BalloonTipTitle='${safeTitle}'; $n.BalloonTipText='${safeMessage}'; $n.Visible=$true; $n.ShowBalloonTip(10000); Start-Sleep -Seconds 8; $n.Dispose()`;
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  const child = spawn('powershell.exe', ['-NoProfile', '-WindowStyle', 'Hidden', '-EncodedCommand', encoded], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true
  });
  child.unref();
}

module.exports = { notify };
