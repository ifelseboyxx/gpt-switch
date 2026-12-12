import { defaultCommandRunner } from '../core/command-runner.ts';
import { hasControlChars, sanitizeDiagnosticText } from '../core/guards.ts';
import type { KeyringBackend, KeyringHealth, WindowsKeyringOptions } from '../types.ts';

const POWERSHELL_BIN = 'powershell.exe';
const SAFE_WIN_NAME_RE = /^[A-Za-z0-9._:@+#| /-]+$/;

const WIN_CRED_CSHARP = `
using System;
using System.Runtime.InteropServices;

public static class GptSwitchCredInterop {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public struct CREDENTIAL {
    public uint Flags;
    public uint Type;
    public string TargetName;
    public string Comment;
    public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
    public uint CredentialBlobSize;
    public IntPtr CredentialBlob;
    public uint Persist;
    public uint AttributeCount;
    public IntPtr Attributes;
    public string TargetAlias;
    public string UserName;
  }

  [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  public static extern bool CredRead(string target, uint type, uint flags, out IntPtr credentialPtr);

  [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  public static extern bool CredWrite(ref CREDENTIAL credential, uint flags);

  [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  public static extern bool CredDelete(string target, uint type, uint flags);

  [DllImport("advapi32.dll", SetLastError = false)]
  public static extern void CredFree(IntPtr buffer);
}
`;

function assertSafeWindowsIdentifier(label: string, value: string): void {
  if (value.length === 0 || value.trim() !== value || hasControlChars(value) || !SAFE_WIN_NAME_RE.test(value)) {
    throw new Error(`Unsafe Windows Credential Manager ${label} identifier.`);
  }
}

function buildTargetName(service: string, account: string): string {
  assertSafeWindowsIdentifier('service', service);
  assertSafeWindowsIdentifier('account', account);
  return `${service}:${account}`;
}

function wrapPowerShell(body: string): string {
  return [
    "$ErrorActionPreference = 'Stop'",
    `$def = @'\n${WIN_CRED_CSHARP}\n'@`,
    "if (-not ([System.Management.Automation.PSTypeName]'GptSwitchCredInterop').Type) { Add-Type -TypeDefinition $def }",
    body,
  ].join('\n');
}

export function createWindowsKeyring(options: WindowsKeyringOptions = {}): KeyringBackend {
  const runCommand = options.runCommand ?? defaultCommandRunner;

  const execPs = (script: string) =>
    runCommand(POWERSHELL_BIN, ['-NoProfile', '-NonInteractive', '-Command', '-'], { stdin: script });

  return {
    platform: 'win32',

    async get(service: string, account: string): Promise<string | null> {
      const target = buildTargetName(service, account);
      const script = wrapPowerShell(`
$ptr = [IntPtr]::Zero
if ([GptSwitchCredInterop]::CredRead('${target}', 1, 0, [ref]$ptr) -and $ptr -ne [IntPtr]::Zero) {
  try {
    $cred = [System.Runtime.InteropServices.Marshal]::PtrToStructure($ptr, [type][GptSwitchCredInterop+CREDENTIAL])
    $bytes = New-Object byte[] $cred.CredentialBlobSize
    if ($cred.CredentialBlobSize -gt 0) {
      [System.Runtime.InteropServices.Marshal]::Copy($cred.CredentialBlob, $bytes, 0, $cred.CredentialBlobSize)
    }
    Write-Output ('FOUND:' + [Convert]::ToBase64String($bytes))
  } finally {
    [GptSwitchCredInterop]::CredFree($ptr)
  }
} else {
  $err = [System.Runtime.InteropServices.Marshal]::GetLastWin32Error()
  if ($err -eq 1168) {
    Write-Output 'NOT_FOUND'
  } else {
    throw ('CredRead failed with Win32 error ' + $err)
  }
}
`);
      const res = await execPs(script);
      if (res.code !== 0) {
        const detail = sanitizeDiagnosticText(res.stderr, `exit ${res.code}`);
        throw new Error(`Windows Credential Manager read failed (exit ${res.code}): ${detail}`);
      }
      const line = res.stdout.trim();
      if (line === 'NOT_FOUND') return null;
      if (!line.startsWith('FOUND:')) {
        throw new Error('Unexpected response from Windows Credential Manager read.');
      }
      return Buffer.from(line.slice('FOUND:'.length), 'base64').toString('utf8');
    },

    async set(service: string, account: string, secret: string): Promise<void> {
      const target = buildTargetName(service, account);
      const payloadB64 = Buffer.from(secret, 'utf8').toString('base64');
      const script = wrapPowerShell(`
$bytes = [Convert]::FromBase64String('${payloadB64}')
$blobPtr = [System.Runtime.InteropServices.Marshal]::AllocHGlobal($bytes.Length)
try {
  [System.Runtime.InteropServices.Marshal]::Copy($bytes, 0, $blobPtr, $bytes.Length)
  $cred = New-Object GptSwitchCredInterop+CREDENTIAL
  $cred.Type = 1
  $cred.TargetName = '${target}'
  $cred.UserName = '${account}'
  $cred.CredentialBlobSize = [uint32]$bytes.Length
  $cred.CredentialBlob = $blobPtr
  $cred.Persist = 2
  $ok = [GptSwitchCredInterop]::CredWrite([ref]$cred, 0)
  if (-not $ok) {
    throw ('CredWrite failed with Win32 error ' + [System.Runtime.InteropServices.Marshal]::GetLastWin32Error())
  }
  Write-Output 'OK'
} finally {
  [System.Runtime.InteropServices.Marshal]::FreeHGlobal($blobPtr)
}
`);
      const res = await execPs(script);
      if (res.code !== 0 || !res.stdout.includes('OK')) {
        const win32Match = /CredWrite failed with Win32 error (\d+)/i.exec(res.stderr);
        const detail = win32Match !== null ? `CredWrite failed with Win32 error ${win32Match[1]}` : `exit ${res.code}`;
        throw new Error(`Windows Credential Manager write failed (exit ${res.code}): ${detail}`);
      }
    },

    async delete(service: string, account: string): Promise<boolean> {
      const target = buildTargetName(service, account);
      const script = wrapPowerShell(`
if ([GptSwitchCredInterop]::CredDelete('${target}', 1, 0)) {
  Write-Output 'DELETED'
} else {
  $err = [System.Runtime.InteropServices.Marshal]::GetLastWin32Error()
  if ($err -eq 1168) { Write-Output 'NOT_FOUND' } else { throw ('CredDelete failed with Win32 error ' + $err) }
}
`);
      const res = await execPs(script);
      if (res.code !== 0) {
        const detail = sanitizeDiagnosticText(res.stderr, `exit ${res.code}`);
        throw new Error(`Windows Credential Manager delete failed (exit ${res.code}): ${detail}`);
      }
      return res.stdout.includes('DELETED');
    },

    async deleteMany(service: string, accounts: readonly string[]): Promise<void> {
      if (accounts.length === 0) return;
      const targets = accounts.map((account) => `'${buildTargetName(service, account)}'`).join(',\n');
      const script = wrapPowerShell(`
$failed = $null
foreach ($target in @(
${targets}
)) {
  if (-not [GptSwitchCredInterop]::CredDelete($target, 1, 0)) {
    $err = [System.Runtime.InteropServices.Marshal]::GetLastWin32Error()
    if ($err -ne 1168) { $failed = $err }
  }
}

if ($null -eq $failed) { Write-Output 'OK' } else { Write-Output "ERROR:$failed" }
`);
      const res = await execPs(script);
      if (res.code !== 0 || res.stdout.trim() !== 'OK' || res.stderr.trim().length > 0) {
        const errorCode = /^ERROR:(\d+)$/.exec(res.stdout.trim())?.[1];
        const detail = errorCode === undefined ? `exit ${res.code}` : `Win32 error ${errorCode}`;
        throw new Error(`Windows Credential Manager batch delete failed (${detail}).`);
      }
    },

    async checkHealth(): Promise<KeyringHealth> {
      try {
        const res = await runCommand(POWERSHELL_BIN, ['-NoProfile', '-NonInteractive', '-Command', 'Write-Output OK']);
        if (res.code === 0 && res.stdout.includes('OK')) {
          return {
            ok: true,
            backend: 'Windows Credential Manager (advapi32.dll)',
            detail: 'PowerShell P/Invoke backend is available.',
          };
        }
        return {
          ok: false,
          backend: 'Windows Credential Manager (advapi32.dll)',
          detail: sanitizeDiagnosticText(res.stderr, `PowerShell exited with code ${res.code}.`),
        };
      } catch (err: unknown) {
        return {
          ok: false,
          backend: 'Windows Credential Manager (advapi32.dll)',
          detail: sanitizeDiagnosticText(err instanceof Error ? err.message : String(err), 'PowerShell check failed.'),
        };
      }
    },
  };
}
