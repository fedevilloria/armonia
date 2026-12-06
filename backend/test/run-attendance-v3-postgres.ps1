param([ValidateSet('ValidateOnly','Http')][string]$Mode='ValidateOnly',[switch]$Authorize)
$ErrorActionPreference='Stop'
$backend=Split-Path -Parent $PSScriptRoot
$database='armonia_booking_attendance_v3_test';$username='armonia_booking_attendance_v3_test_runner'
$secret=$null;$pointer=[IntPtr]::Zero;$child=$null;$start=$null;$exitCode=1;$directory=$null;$runId=$null
try{
 if(@(Get-ChildItem Env:|Where-Object {$_.Name -match '^(NODE_OPTIONS|NODE_PATH|TS_NODE)'}).Count){throw 'UNEXPECTED_NODE_CONFIGURATION'}
 $tsnode=(Join-Path $backend 'node_modules/ts-node').Replace('\','/')
 $auth=(Join-Path $PSScriptRoot 'appointments-attendance-v3-authorization.ts').Replace('\','/')
 $validationScript="require('"+$tsnode+"').register({transpileOnly:true,skipProject:true,compilerOptions:{module:'commonjs',moduleResolution:'node',target:'ES2023'}});console.log(require('"+$auth+"').verifyAttendanceCode());"
 $hashLines=@(& node.exe -e $validationScript)
 $hashExit=$LASTEXITCODE
 $codeSha256=if($hashLines.Count -eq 1){[string]$hashLines[0]}else{''}
 if($hashExit -ne 0 -or $codeSha256 -notmatch '^[a-f0-9]{64}$'){throw 'CODE_AUTHORIZATION_FAILED'}
 $start=New-Object Diagnostics.ProcessStartInfo
 $start.FileName=(Get-Command node.exe).Source;$start.UseShellExecute=$false;$start.CreateNoWindow=$true;$start.WorkingDirectory=$backend;$start.RedirectStandardOutput=$true;$start.RedirectStandardError=$true
 foreach($key in @($start.EnvironmentVariables.Keys)){if($key -match '^(PG|DB_|DOTENV|TS_NODE|NODE_OPTIONS|NODE_PATH|ARMONIA_)'){$start.EnvironmentVariables.Remove($key)}}
 $start.EnvironmentVariables['NO_COLOR']='1';$start.EnvironmentVariables.Remove('FORCE_COLOR')
 $specs=if($Mode -eq 'ValidateOnly'){@('appointments-attendance-v3-safety.spec.ts','appointments-attendance-v3-preflight.spec.ts','appointments-attendance-v3-authorization.spec.ts','appointments-attendance-v3-diagnostics.spec.ts','appointments-attendance-v3-isolation.spec.ts','appointments-attendance-v3-querybuilder.spec.ts')}else{@('appointments-attendance-v3.postgres.e2e-spec.ts')}
 $start.Arguments='--experimental-vm-modules "'+(Join-Path $backend 'node_modules/jest/bin/jest.js')+'" --config "'+(Join-Path $PSScriptRoot 'jest-appointments-attendance-v3.json')+'" --runInBand --runTestsByPath '+(($specs|ForEach-Object {'"'+(Join-Path $PSScriptRoot $_)+'"'}) -join ' ')
 if($Mode -eq 'Http'){
  if(-not $Authorize){throw 'EXPLICIT_AUTHORIZATION_REQUIRED'}
  if(Test-Path -LiteralPath (Join-Path ([IO.Path]::GetTempPath()) 'ArmoniaAttendanceV3Evidence/attendance.lock.json')){throw 'ALREADY_ATTEMPTED_NO_RETRY'}
  if((Read-Host ('Confirme UNA ejecucion escribiendo exactamente '+$database)) -cne $database){throw 'DESTINATION_NOT_CONFIRMED'}
  $secret=Read-Host ('Contrasena de '+$username+' (oculta)') -AsSecureString
  if($secret.Length -eq 0){throw 'PASSWORD_REQUIRED'}
  . (Join-Path $PSScriptRoot 'attendance-v3-directory-security.ps1')
  $base=Join-Path ([IO.Path]::GetTempPath()) 'ArmoniaAttendanceV3Evidence'
  if(-not(Test-Path -LiteralPath $base)){[IO.Directory]::CreateDirectory($base)>$null};Protect-NewDirectory $base
  $runId=[guid]::NewGuid().ToString().ToLowerInvariant();$directory=Join-Path $base $runId
  if(Test-Path -LiteralPath $directory){throw 'RUN_DIRECTORY_EXISTS'}
  [IO.Directory]::CreateDirectory($directory)>$null;Protect-NewDirectory $directory
  $lock=Join-Path $base 'attendance.lock.json'
  $stream=[IO.File]::Open($lock,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write)
  try{$bytes=[Text.Encoding]::UTF8.GetBytes((@{id=$runId;database=$database;username=$username;codeSha256=$codeSha256}|ConvertTo-Json));$stream.Write($bytes,0,$bytes.Length);$stream.Flush()}finally{$stream.Dispose()}
  $pointer=[Runtime.InteropServices.Marshal]::SecureStringToBSTR($secret)
  $start.EnvironmentVariables['ARMONIA_BOOKING_ATTENDANCE_V3_PASSWORD']=[Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer)
  [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer);$pointer=[IntPtr]::Zero
  $start.EnvironmentVariables['ARMONIA_BOOKING_ATTENDANCE_V3_POSTGRES']='RUN_AUTHORIZED_ATTENDANCE_V3_TESTS_ONCE'
  $start.EnvironmentVariables['ARMONIA_BOOKING_ATTENDANCE_V3_RUN_ID']=$runId
  Write-Host ('ATTENDANCE_V3_RUN_ID '+$runId)
 }
 $child=New-Object Diagnostics.Process;$child.StartInfo=$start
 if(-not $child.Start()){throw 'CHILD_START_FAILED'}
 $start.EnvironmentVariables.Remove('ARMONIA_BOOKING_ATTENDANCE_V3_PASSWORD');if($secret){$secret.Dispose();$secret=$null}
 $out=$child.StandardOutput.ReadToEndAsync();$err=$child.StandardError.ReadToEndAsync();if(-not $child.WaitForExit(300000)){throw 'CHILD_TIMEOUT_INSPECT_EVIDENCE'};$exitCode=$child.ExitCode
 foreach($line in (($out.GetAwaiter().GetResult()+[Environment]::NewLine+$err.GetAwaiter().GetResult()) -split '\r?\n')){if($line -match '^\s*(Test Suites:|Tests:|PASS |FAIL |ATTENDANCE_V3_[A-Z0-9_]+(?: |$))'){Write-Host $line}}
 if($Mode -eq 'Http'){
  Assert-ProtectedDirectory $directory
  $journal=Join-Path $directory 'execution.jsonl';$reportFile=Join-Path $directory 'report.json';$verified=$false;$count=0
  if((Test-Path -LiteralPath $journal) -and (Test-Path -LiteralPath $reportFile)){
   $events=@(Get-Content -LiteralPath $journal|ForEach-Object {$_|ConvertFrom-Json});$report=Get-Content -LiteralPath $reportFile -Raw|ConvertFrom-Json
   $cases=@($events|Where-Object {$_.event -eq 'CASE_VERIFIED'});$count=$cases.Count
   $verified=$exitCode -eq 0 -and $count -eq 22 -and @($cases.scenario|Sort-Object -Unique).Count -eq 22 -and $events[-1].event -eq 'RUN_VERIFIED' -and $report.id -eq $runId -and $report.closed -eq $true -and $report.verified -eq $true -and @($events|Where-Object {$_.event -in @('CASE_FAILED','CASE_NOT_EXECUTED','SETUP_FAILED','RUN_FAILED','CLOSE_FAILED')}).Count -eq 0 -and @($events|Where-Object {$_.event -eq 'CONNECTIONS_CLOSED'}).Count -eq 1
  }
  if(-not $verified){$exitCode=1}
  $receipt=@{id=$runId;database=$database;exit=$exitCode;verified=$verified;verifiedCases=$count;codeSha256=$codeSha256}
  if(Test-Path -LiteralPath $journal){$receipt['journalSha256']=(Get-FileHash -LiteralPath $journal -Algorithm SHA256).Hash.ToLowerInvariant()}
  if(Test-Path -LiteralPath $reportFile){$receipt['reportSha256']=(Get-FileHash -LiteralPath $reportFile -Algorithm SHA256).Hash.ToLowerInvariant()}
  $baseline=Join-Path $directory 'baseline.json';if(Test-Path -LiteralPath $baseline){$receipt['baselineSha256']=(Get-FileHash -LiteralPath $baseline -Algorithm SHA256).Hash.ToLowerInvariant()}
  $file=Join-Path $directory 'process-exit.json';$stream=[IO.File]::Open($file,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write)
  try{$bytes=[Text.Encoding]::UTF8.GetBytes(($receipt|ConvertTo-Json));$stream.Write($bytes,0,$bytes.Length);$stream.Flush()}finally{$stream.Dispose()}
 }
 if($exitCode -eq 0){Write-Host 'ATTENDANCE_V3_PROCESS_EXIT_0'}else{Write-Host 'ATTENDANCE_V3_STOPPED_NO_RETRY_INSPECT_EVIDENCE'}
}catch{
 if($child){try{if(-not $child.HasExited){$child.Kill();$child.WaitForExit()}}catch{}}
 Write-Host 'ATTENDANCE_V3_STOPPED_NO_RETRY_INSPECT_EVIDENCE';$exitCode=1
}finally{
 if($pointer -ne [IntPtr]::Zero){[Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer)}
 if($secret){$secret.Dispose()};if($start){$start.EnvironmentVariables.Remove('ARMONIA_BOOKING_ATTENDANCE_V3_PASSWORD')};if($child){$child.Dispose()}
}
exit $exitCode

