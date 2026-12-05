# Windows Credential Manager helper for the live text-run key (owner decision D-036).
# The key is stored as a Generic credential named "capy-company/text-run-key" for this Windows user only.
# Windows encrypts it with the user's login (DPAPI). It is never written to the repository, a log or the screen.

$CapyCredentialTarget = "capy-company/text-run-key"

if (-not ("CapyCred" -as [type])) {
  Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class CapyCred {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct CREDENTIAL {
    public int Flags; public int Type; public string TargetName; public string Comment;
    public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
    public int CredentialBlobSize; public IntPtr CredentialBlob; public int Persist;
    public int AttributeCount; public IntPtr Attributes; public string TargetAlias; public string UserName;
  }
  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool CredReadW(string target, int type, int flags, out IntPtr cred);
  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool CredWriteW(ref CREDENTIAL cred, int flags);
  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool CredDeleteW(string target, int type, int flags);
  [DllImport("advapi32.dll")]
  static extern void CredFree(IntPtr cred);
  const int GENERIC = 1;
  const int PERSIST_LOCAL_MACHINE = 2;
  public static string Read(string target) {
    IntPtr p;
    if (!CredReadW(target, GENERIC, 0, out p)) return null;
    try {
      CREDENTIAL c = (CREDENTIAL)Marshal.PtrToStructure(p, typeof(CREDENTIAL));
      if (c.CredentialBlobSize <= 0 || c.CredentialBlob == IntPtr.Zero) return null;
      return Marshal.PtrToStringUni(c.CredentialBlob, c.CredentialBlobSize / 2);
    } finally { CredFree(p); }
  }
  public static void Write(string target, string secret) {
    byte[] bytes = System.Text.Encoding.Unicode.GetBytes(secret);
    CREDENTIAL c = new CREDENTIAL();
    c.Type = GENERIC; c.TargetName = target; c.Persist = PERSIST_LOCAL_MACHINE; c.UserName = "owner";
    c.CredentialBlobSize = bytes.Length;
    c.CredentialBlob = Marshal.AllocHGlobal(bytes.Length);
    try {
      Marshal.Copy(bytes, 0, c.CredentialBlob, bytes.Length);
      if (!CredWriteW(ref c, 0)) throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
    } finally {
      for (int i = 0; i < bytes.Length; i++) { Marshal.WriteByte(c.CredentialBlob, i, 0); bytes[i] = 0; }
      Marshal.FreeHGlobal(c.CredentialBlob);
    }
  }
  public static bool Delete(string target) { return CredDeleteW(target, GENERIC, 0); }
}
"@
}

function Get-CapyStoredKey { [CapyCred]::Read($CapyCredentialTarget) }
function Set-CapyStoredKey([string]$key) { [CapyCred]::Write($CapyCredentialTarget, $key) }
function Remove-CapyStoredKey { [CapyCred]::Delete($CapyCredentialTarget) }

# Phone notices (D-070): the Telegram bot token, stored the same way under its own name.
$CapyNotifyTarget = "capy-company/notify-bot-token"
function Get-CapyNotifyToken { [CapyCred]::Read($CapyNotifyTarget) }
function Set-CapyNotifyToken([string]$token) { [CapyCred]::Write($CapyNotifyTarget, $token) }
function Remove-CapyNotifyToken { [CapyCred]::Delete($CapyNotifyTarget) }

# Auto-upload (D-080): the YouTube OAuth client and refresh token, and the Facebook Page token, the same way.
function Get-CapySecret([string]$name) { [CapyCred]::Read("capy-company/" + $name) }
function Set-CapySecret([string]$name, [string]$value) { [CapyCred]::Write("capy-company/" + $name, $value) }
function Remove-CapySecret([string]$name) { [CapyCred]::Delete("capy-company/" + $name) }

# company\data\publish-settings.json: changes one part (youtube, youtubeMy, facebook, tiktok) and keeps the
# rest as it is (D-081). Example: Update-PublishSettings $repo "tiktok" @{ enabled = $true }
function Update-PublishSettings([string]$repoRoot, [string]$key, [hashtable]$value) {
  $file = Join-Path $repoRoot "company\data\publish-settings.json"
  $settings = [ordered]@{}
  if (Test-Path $file) {
    try {
      $old = Get-Content -Raw -Encoding UTF8 $file | ConvertFrom-Json
      foreach ($p in $old.PSObject.Properties) {
        $part = [ordered]@{}
        foreach ($q in $p.Value.PSObject.Properties) { $part[$q.Name] = $q.Value }
        $settings[$p.Name] = $part
      }
    } catch { }
  }
  if (-not $settings.Contains($key)) { $settings[$key] = [ordered]@{} }
  foreach ($k in $value.Keys) { $settings[$key][$k] = $value[$k] }
  ($settings | ConvertTo-Json -Depth 4) | Set-Content -Path $file -Encoding UTF8
}
