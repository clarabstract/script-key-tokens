import { realpathSync } from 'node:fs';
import path from 'node:path';
import type { Machine } from './machine.ts';
import { Refusal, notPrivate } from './refusal.ts';
import { runTool } from './run-tool.ts';
import { refuseSyncedFolder, synced } from './synced-folders.ts';

const SYSTEM = 'S-1-5-18';
const ADMINISTRATORS = 'S-1-5-32-544';
/** Stand for whoever owns or makes a thing, so they give nobody new a right. */
const OWNER_STAND_INS = ['S-1-3-0', 'S-1-3-4'];

/**
 * The rights others may have to the home folder: list, read
 * attributes, traverse, read control, synchronize, and the generic
 * read and execute that stand for those.
 */
const READ_RIGHTS = 0x0001 | 0x0008 | 0x0020 | 0x0080 | 0x20000 | 0x100000 | 0x20000000 | 0x80000000;

export interface WindowsRights {
  readonly path: string;
  readonly link: boolean;
  readonly owner: string | null;
  /** Null when there is no list, which lets everyone do anything. */
  readonly entries: readonly { readonly kind: string; readonly sid: string | null; readonly mask: number }[] | null;
}

export interface WindowsReport {
  readonly me: string;
  readonly driveType: string;
  readonly fileSystem: string;
  /** Whether another volume is mounted on a folder in the path, so the drive says nothing about it. */
  readonly mountedOnFolder: boolean;
  /** Null when the system's record of this account's profile can't be read. */
  readonly profileRoams: boolean | null;
  readonly syncedFolders: readonly string[];
  readonly appData: readonly string[];
  readonly home: WindowsRights;
  readonly folder: WindowsRights | null;
  readonly files: readonly WindowsRights[];
}

// Windows PowerShell, because it is on every Windows and can read an
// access list by SID. Paths come in the environment, never in the
// script's text. Everything outside ASCII goes out as \u escapes, so
// the console's code page can't change a path.
const PRELUDE = `
$ErrorActionPreference = 'Stop'
$me = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
function Write-Report($value) {
  $json = ConvertTo-Json -InputObject $value -Depth 6 -Compress
  [Console]::Out.Write([regex]::Replace($json, '[^\\x20-\\x7e]', { param($m) '\\u{0:x4}' -f [int][char]$m.Value }))
}
`;

const CHECK = `${PRELUDE}
function Read-Rights($path) {
  $attributes = [IO.File]::GetAttributes($path)
  if ($attributes -band [IO.FileAttributes]::Directory) { $item = New-Object IO.DirectoryInfo $path }
  else { $item = New-Object IO.FileInfo $path }
  $bytes = $item.GetAccessControl([Security.AccessControl.AccessControlSections]'Owner, Access').GetSecurityDescriptorBinaryForm()
  $descriptor = New-Object Security.AccessControl.RawSecurityDescriptor $bytes, 0
  $entries = $null
  if ($null -ne $descriptor.DiscretionaryAcl) {
    $entries = @(foreach ($ace in $descriptor.DiscretionaryAcl) {
      if ($ace -is [Security.AccessControl.QualifiedAce]) {
        @{ kind = [string]$ace.AceQualifier; sid = $ace.SecurityIdentifier.Value; mask = $ace.AccessMask }
      } else { @{ kind = 'unknown'; sid = $null; mask = 0 } }
    })
  }
  $owner = $null
  if ($null -ne $descriptor.Owner) { $owner = $descriptor.Owner.Value }
  @{
    path = $path
    link = [bool]($attributes -band [IO.FileAttributes]::ReparsePoint)
    owner = $owner
    entries = $entries
  }
}
$paths = ConvertFrom-Json $env:SCRIPT_KEY_PATHS
$machine = [Microsoft.Win32.RegistryKey]::OpenBaseKey('LocalMachine', 'Registry64')
$user = [Microsoft.Win32.RegistryKey]::OpenBaseKey('CurrentUser', 'Registry64')

# Bit 2 of Status is the documented sign of a roaming profile. The
# registry's CentralProfile, where it roams to, only adds to it.
$roams = $null
try {
  $record = [wmi]"root\\cimv2:Win32_UserProfile.SID='$me'"
  $central = $machine.OpenSubKey("SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\ProfileList\\$me").GetValue('CentralProfile', '')
  if ($null -ne $record.Status) { $roams = [bool](($record.Status -band 2) -or $central) }
} catch { }

$synced = New-Object Collections.Generic.List[string]
function Add-Values($key, $names) {
  foreach ($name in $names) {
    $value = $key.GetValue($name)
    if ($value -is [string] -and $value) { $synced.Add($value) }
  }
}
$base = 'SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Explorer\\SyncRootManager'
$providers = $machine.OpenSubKey($base)
if ($providers) {
  foreach ($id in $providers.GetSubKeyNames()) {
    $roots = $machine.OpenSubKey("$base\\$id\\UserSyncRoots")
    if ($roots) { Add-Values $roots $roots.GetValueNames() }
  }
}
foreach ($place in @(@('Software\\Microsoft\\OneDrive\\Accounts', 'UserFolder'), @('Software\\SyncEngines\\Providers\\OneDrive', 'MountPoint'))) {
  $accounts = $user.OpenSubKey($place[0])
  if ($accounts) {
    foreach ($id in $accounts.GetSubKeyNames()) { Add-Values $accounts.OpenSubKey($id) @($place[1]) }
  }
}

$drive = New-Object IO.DriveInfo $paths.drive
$mounted = $false
for ($up = [IO.Path]::GetDirectoryName($paths.home); $up; $up = [IO.Path]::GetDirectoryName($up)) {
  if ($up -ne $paths.drive -and ([IO.File]::GetAttributes($up) -band [IO.FileAttributes]::ReparsePoint)) { $mounted = $true }
}

$folder = $null
if ($paths.folder) { $folder = Read-Rights $paths.folder }
Write-Report @{
  me = $me
  driveType = [string]$drive.DriveType
  fileSystem = [string]$drive.DriveFormat
  mountedOnFolder = $mounted
  profileRoams = $roams
  syncedFolders = $synced.ToArray()
  appData = @([Environment]::GetFolderPath('ApplicationData'), [Environment]::GetFolderPath('LocalApplicationData'))
  home = Read-Rights $paths.home
  folder = $folder
  files = @(foreach ($file in $paths.files) { Read-Rights $file })
}
`;

const MAKE_FOLDER = `${PRELUDE}
$security = New-Object Security.AccessControl.DirectorySecurity
$security.SetSecurityDescriptorSddlForm("D:P(A;OICI;FA;;;$me)(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)")
$result = @{ outcome = 'made'; why = '' }
try { [void][IO.Directory]::CreateDirectory((ConvertFrom-Json $env:SCRIPT_KEY_PATHS).folder, $security) }
catch [UnauthorizedAccessException] { $result.outcome = 'denied' }
catch [IO.IOException] { $result.outcome = 'failed'; $result.why = $_.Exception.Message }
Write-Report $result
`;

export const windowsMachine: Omit<Machine, 'home'> = {
  async check({ home, folder, folderIsThere, files }) {
    const drive = /^[a-z]:\\/i.exec(home)?.[0];
    if (!drive) throw synced(folder, `${home} isn't on a drive of this machine`);
    let report: WindowsReport;
    try {
      report = await runPowerShell<WindowsReport>(CHECK, { home, folder: folderIsThere ? folder : null, files, drive });
    } catch {
      throw new Refusal('not-private', `Windows PowerShell couldn't read who has rights to ${folder}, so the key can't be shown to be this account's alone.`);
    }
    refuseWindowsReport(report, folder);
    await refuseSyncedFolder(folder, {
      folders: report.syncedFolders,
      dropboxInfoFiles: report.appData.map((data) => path.join(data, 'Dropbox', 'info.json')),
      googleDriveDatabases: report.appData.map((data) => path.join(data, 'Google', 'DriveFS', 'root_preference_sqlite.db')),
    });
  },

  async makeFolder(folder) {
    let result: { outcome: 'made' | 'denied' | 'failed'; why: string };
    try {
      result = await runPowerShell(MAKE_FOLDER, { folder });
    } catch {
      throw new Refusal('not-private', `Windows PowerShell couldn't make ${folder} for this account alone.`);
    }
    if (result.outcome === 'denied') {
      throw new Refusal('no-home', `This account can't write to its home folder, so ${folder} can't be made.`);
    }
    if (result.outcome === 'failed') throw new Error(`${folder} can't be made: ${result.why}`);
  },
};

/** Throws a `Refusal` for what the report shows about the place and the rights. */
export function refuseWindowsReport(report: WindowsReport, folder: string): void {
  if (report.driveType !== 'Fixed') {
    throw synced(folder, `Windows reports its drive as ${report.driveType}, not as a fixed one`);
  }
  // Only these two are Windows' own and keep rights. WinFsp and Dokan,
  // the FUSE of Windows, can report a drive as fixed too.
  if (!['NTFS', 'ReFS'].includes(report.fileSystem)) {
    throw synced(folder, `its drive has the file system ${report.fileSystem}, not NTFS or ReFS`);
  }
  if (report.mountedOnFolder) {
    throw synced(folder, "it is on a volume mounted on a folder, and what kind can't be told");
  }
  if (report.profileRoams === null) {
    throw synced(folder, "Windows can't tell whether this account's profile roams");
  }
  if (report.profileRoams) throw synced(folder, "this account's profile roams, so Windows copies it to a server");

  const trusted = [report.me, SYSTEM, ADMINISTRATORS];
  const { home } = report;
  if (home.link) throw notPrivate(`${home.path} is a link`);
  if (!home.owner || !trusted.includes(home.owner)) throw notPrivate(`${home.path} belongs to ${home.owner ?? 'nobody'}`);
  if (!home.entries) throw notPrivate(`${home.path} has no access list, so anyone can change it`);
  for (const { kind, sid, mask } of home.entries) {
    if (kind === 'AccessDenied') continue;
    if (kind === 'AccessAllowed' && sid) {
      if (trusted.includes(sid) || OWNER_STAND_INS.includes(sid)) continue;
      // Bit operations give signed numbers, so compare with zero only.
      if ((mask & ~READ_RIGHTS) === 0) continue;
    }
    throw notPrivate(`${sid ?? 'someone'} can change what is in ${home.path}`);
  }

  for (const item of report.folder ? [report.folder, ...report.files] : report.files) {
    if (item.link) throw notPrivate(`${item.path} is a link`);
    if (!item.owner || !trusted.includes(item.owner)) throw notPrivate(`${item.path} belongs to ${item.owner ?? 'nobody'}`);
    if (!item.entries) throw notPrivate(`${item.path} has no access list, so anyone can read it`);
    for (const { kind, sid } of item.entries) {
      if (kind === 'AccessDenied') continue;
      if (kind === 'AccessAllowed' && sid && (trusted.includes(sid) || OWNER_STAND_INS.includes(sid))) continue;
      throw notPrivate(`${sid ?? 'someone'} has rights to ${item.path}`);
    }
  }
}

async function runPowerShell<Result>(script: string, paths: object): Promise<Result> {
  // The Windows folder as the system knows it. SystemRoot in the
  // environment could name another, with another powershell.exe in it.
  const windows = realpathSync.native('\\\\?\\GLOBALROOT\\SystemRoot');
  const home = path.join(windows, 'System32', 'WindowsPowerShell', 'v1.0');
  const output = await runTool(
    path.join(home, 'powershell.exe'),
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script],
    {
      cwd: windows,
      env: {
        SystemRoot: windows,
        // PowerShell 7 puts its own modules in this, and Windows
        // PowerShell then fails to load them.
        PSModulePath: path.join(home, 'Modules'),
        SCRIPT_KEY_PATHS: JSON.stringify(paths),
      },
    },
  );
  return JSON.parse(output) as Result;
}
