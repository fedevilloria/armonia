param([ValidateSet('ValidateOnly','Fresh','Upgrade','HttpSchema','Http')][string]$Mode='ValidateOnly',[switch]$Authorize)
$ErrorActionPreference='Stop'
$backend=Split-Path -Parent $PSScriptRoot
$targets=@{
 Fresh=@('armonia_booking_rescheduling_migrations_test','armonia_booking_rescheduling_migrations_test_runner')
 Upgrade=@('armonia_booking_rescheduling_upgrade_test','armonia_booking_rescheduling_upgrade_test_runner')
 HttpSchema=@('armonia_booking_rescheduling_http_test','armonia_booking_rescheduling_http_test_runner')
 Http=@('armonia_booking_rescheduling_http_test','armonia_booking_rescheduling_http_test_runner')
}
$secret=$null;$pointer=[IntPtr]::Zero;$process=$null;$start=$null;$exitCode=1;$runId=$null
try{
 $start=New-Object Diagnostics.ProcessStartInfo
 $start.FileName=(Get-Command node.exe -ErrorAction Stop).Source
 $start.UseShellExecute=$false;$start.CreateNoWindow=$true;$start.WorkingDirectory=$backend
 $start.RedirectStandardOutput=$true;$start.RedirectStandardError=$true
 $start.EnvironmentVariables.Remove('FORCE_COLOR');$start.EnvironmentVariables['NO_COLOR']='1'
 foreach($key in @($start.EnvironmentVariables.Keys)){if($key -match '^(PG|DB_|DOTENV|TS_NODE|NODE_OPTIONS|NODE_PATH|ARMONIA_RESCHEDULING_)'){$start.EnvironmentVariables.Remove($key)}}
 $spec=if($Mode -eq 'ValidateOnly'){'appointments-rescheduling-safety.spec.ts'}elseif($Mode -eq 'Http'){'appointments-rescheduling-http.postgres.e2e-spec.ts'}else{'appointments-rescheduling-schema.postgres.e2e-spec.ts'}
 $start.Arguments='--experimental-vm-modules "'+(Join-Path $backend 'node_modules\jest\bin\jest.js')+'" --config "'+(Join-Path $PSScriptRoot 'jest-appointments-rescheduling.json')+'" --runInBand --runTestsByPath "'+(Join-Path $PSScriptRoot $spec)+'"'
 if($Mode -ne 'ValidateOnly'){
  if(-not $Authorize){throw 'EXPLICIT_AUTHORIZATION_REQUIRED'}
  $database=$targets[$Mode][0];$username=$targets[$Mode][1]
  if((Read-Host ('Escriba exactamente '+$database+' para autorizar UN intento '+$Mode)) -cne $database){throw 'DESTINATION_NOT_CONFIRMED'}
  $runId=[Guid]::NewGuid().ToString().ToLowerInvariant()
  $secret=Read-Host ('Contrasena de '+$username+' (oculta)') -AsSecureString
  $pointer=[Runtime.InteropServices.Marshal]::SecureStringToBSTR($secret)
  $start.EnvironmentVariables['ARMONIA_RESCHEDULING_PASSWORD']=[Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer)
  $start.EnvironmentVariables['ARMONIA_RESCHEDULING_MODE']=$Mode
  $start.EnvironmentVariables['ARMONIA_RESCHEDULING_AUTHORIZATION']='RUN_AUTHORIZED_RESCHEDULING_'+$Mode.ToUpperInvariant()+'_ONCE'
  $start.EnvironmentVariables['ARMONIA_RESCHEDULING_RUN_ID']=$runId
  Write-Host ('RESCHEDULING_RUN_ID '+$runId)
 }
 $process=New-Object Diagnostics.Process;$process.StartInfo=$start
 if(-not $process.Start()){throw 'TEST_PROCESS_NOT_STARTED'}
$stdoutTask=$process.StandardOutput.ReadToEndAsync();$stderrTask=$process.StandardError.ReadToEndAsync()
 $start.EnvironmentVariables.Remove('ARMONIA_RESCHEDULING_PASSWORD')
 if($pointer -ne [IntPtr]::Zero){[Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer);$pointer=[IntPtr]::Zero}
 if($secret){$secret.Dispose();$secret=$null}
 $process.WaitForExit();$exitCode=$process.ExitCode
 $stdoutText=$stdoutTask.GetAwaiter().GetResult();$stderrText=$stderrTask.GetAwaiter().GetResult()
 foreach($line in (($stdoutText+[Environment]::NewLine+$stderrText) -split '\r?\n')){if($line -match '^\s*(Test Suites:|Tests:|Time:|PASS |FAIL |RESCHEDULING_[A-Z0-9_]+(?: |$))'){Write-Host $line}}
 $stdoutText=$null;$stderrText=$null;$stdoutTask=$null;$stderrTask=$null
 if($Mode -ne 'ValidateOnly'){
  $directory=Join-Path ([IO.Path]::GetTempPath()) ('ArmoniaReschedulingEvidence\'+$runId)
  $journal=Join-Path $directory 'execution.jsonl';$verified=$false;$count=0
  if(Test-Path -LiteralPath $journal){
   $events=@(Get-Content -LiteralPath $journal | ForEach-Object {$_|ConvertFrom-Json})
   $count=@($events|Where-Object{$_.event -eq 'CASE_VERIFIED'}).Count
   $expectedCount=if($Mode -eq 'Fresh'){2}elseif($Mode -eq 'Http'){15}else{1}
   $last=$events[-1]
   $verified=$exitCode -eq 0 -and $last.event -eq 'RUN_VERIFIED' -and $last.id -eq $runId -and $last.mode -eq $Mode -and $last.target.database -eq $database -and $count -eq $expectedCount -and @($events|Where-Object{$_.event -eq 'CONNECTIONS_CLOSED'}).Count -gt 0
  }
  if(-not $verified){$exitCode=1}
  if(Test-Path -LiteralPath $directory){
   $value=@{runId=$runId;mode=$Mode;database=$database;exit=$exitCode;verified=$verified;verifiedCases=$count}|ConvertTo-Json
   $file=Join-Path $directory 'process-exit.json'
   $stream=[IO.File]::Open($file,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write)
   try{$bytes=[Text.Encoding]::UTF8.GetBytes($value);$stream.Write($bytes,0,$bytes.Length);$stream.Flush()}finally{$stream.Dispose()}
  }
 }
 if($exitCode -ne 0){Write-Host 'RESCHEDULING_STOPPED_NO_RETRY_INSPECT_EVIDENCE'}else{Write-Host 'RESCHEDULING_PROCESS_EXIT_0'}
}catch{
 if($process){try{if(-not $process.HasExited){$process.Kill();$process.WaitForExit()}}catch{}}
 Write-Host 'RESCHEDULING_STOPPED_NO_RETRY_INSPECT_EVIDENCE';$exitCode=1
}finally{
 if($pointer -ne [IntPtr]::Zero){[Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer)}
 if($secret){$secret.Dispose()}
 if($start){$start.EnvironmentVariables.Remove('ARMONIA_RESCHEDULING_PASSWORD')}
 if($process){$process.Dispose()}
}
exit $exitCode
