$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot 'directory-security.ps1')
$root=Join-Path $env:TEMP ('armonia-acl-tests-'+[guid]::NewGuid())
[IO.Directory]::CreateDirectory($root)>$null
$count=0
function Check($ok){if(-not $ok){throw 'ACL_TEST_FAILED'}}
$legacy=New-Object Security.AccessControl.FileSystemAccessRule('S-1-5-18','FullControl','ContainerInherit,ObjectInherit','None','Allow')
Check ($legacy.IdentityReference -is [Security.Principal.NTAccount]);$count++
$failed=$false;try{$a=New-Object Security.AccessControl.DirectorySecurity;$a.AddAccessRule($legacy)}catch{$failed=$true};Check $failed;$count++
foreach($name in @('new','preexisting')){
 $d=Join-Path $root $name;[IO.Directory]::CreateDirectory($d)>$null
 Protect-NewDirectory $d;Assert-ProtectedDirectory $d;$count++
 Protect-NewDirectory $d;Assert-ProtectedDirectory $d;$count++
 [IO.File]::WriteAllText((Join-Path $d 'probe.txt'),'non-secret-test')
 Protect-NewDirectory $d;Assert-ProtectedDirectory $d;$count++
}
$d=Join-Path $root 'unsafe-populated';[IO.Directory]::CreateDirectory($d)>$null
[IO.File]::WriteAllText((Join-Path $d 'probe.txt'),'non-secret-test')
$failed=$false;try{Protect-NewDirectory $d}catch{$failed=$true};Check $failed;$count++
Write-Host ('ACL_TESTS_PASSED '+$count)
Write-Host ('ACL_TEST_ARTIFACTS '+$root)