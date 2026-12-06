param([ValidateSet('ValidateOnly','InventoryReadOnly','PrepareDatabase','InstallBtreeGist','PrepareMigrations','PreflightReadOnly')][string]$Mode='ValidateOnly',[switch]$Authorize)
$ErrorActionPreference='Stop'
$admin=$null;$new=$null;$confirm=$null;$child=$null;$start=$null;$result=1
try{
 if(@(Get-ChildItem Env:|Where-Object {$_.Name -match '^(NODE_OPTIONS|NODE_PATH|TS_NODE)'}).Count){throw 'UNEXPECTED_NODE_CONFIGURATION'}
 $runner=Join-Path $PSScriptRoot 'runner.cjs';$target='armonia_booking_final_regression_test'
 & node.exe $runner ValidateOnly;if($LASTEXITCODE -ne 0){throw 'VALIDATION_FAILED'}
 if($Mode -eq 'ValidateOnly'){exit 0}
 if($Mode -in @('PrepareDatabase','InstallBtreeGist','PrepareMigrations') -and -not $Authorize){throw 'EXPLICIT_AUTHORIZATION_REQUIRED'}
 if((Read-Host ('Confirme '+$Mode+' escribiendo exactamente '+$target)) -cne $target){throw 'TARGET_CONFIRMATION_INVALID'}
 . (Join-Path $PSScriptRoot 'directory-security.ps1')
 . (Join-Path $PSScriptRoot 'password-validation.ps1')
 $evidence=Join-Path ([IO.Path]::GetTempPath()) 'ArmoniaFinalRegressionSetupEvidence'
 if(Test-Path -LiteralPath (Join-Path $evidence ($Mode+'.lock.json'))){throw 'ALREADY_ATTEMPTED_NO_RETRY'}
 if($Mode -in @('InventoryReadOnly','PrepareDatabase')){$admin=Read-Host 'Contrasena administrativa de postgres para localhost5432/postgres (oculta)' -AsSecureString}else{$new=Read-Host 'Contrasena EXISTENTE de armonia_booking_final_regression_runner (oculta; NO postgres)' -AsSecureString;if($new.Length -eq 0){throw 'PASSWORD_REQUIRED'}}
 if($Mode -eq 'PrepareDatabase'){
  $new=Read-Host 'Contrasena NUEVA del rol armonia_booking_final_regression_runner: 16 a 128 caracteres ASCII imprimibles sin espacios (oculta)' -AsSecureString
  $confirm=Read-Host 'Confirme la contrasena NUEVA del rol limitado (oculta)' -AsSecureString
  $validation=Get-PasswordValidationCode $admin $new $confirm;if($validation){Write-Host $validation;throw 'CREDENTIAL_INPUT_INVALID'}
 }
 if(-not (Test-Path -LiteralPath $evidence)){[IO.Directory]::CreateDirectory($evidence)>$null};Protect-NewDirectory $evidence
 $start=New-Object Diagnostics.ProcessStartInfo;$start.FileName=(Get-Command node.exe).Source;$start.Arguments='"'+$runner+'" '+$Mode;$start.UseShellExecute=$false;$start.CreateNoWindow=$true;$start.RedirectStandardOutput=$true;$start.RedirectStandardError=$true
 foreach($key in @($start.EnvironmentVariables.Keys)){if($key -match '^(PG|DB_|DOTENV|TS_NODE|NODE_OPTIONS|NODE_PATH|ARMONIA_|FINAL_REGRESSION_)'){$start.EnvironmentVariables.Remove($key)}}
 $secrets=@{};if($admin){$secrets['FINAL_REGRESSION_SETUP_ADMIN_PASSWORD']=$admin};if($Mode -notin @('ValidateOnly','InventoryReadOnly','PrepareDatabase')){$secrets['FINAL_REGRESSION_SETUP_PASSWORD']=$new};if($Mode -eq 'PrepareDatabase'){$secrets['FINAL_REGRESSION_SETUP_PASSWORD']=$new;$secrets['FINAL_REGRESSION_SETUP_NEW_CONFIRM']=$confirm}
 foreach($entry in $secrets.GetEnumerator()){$ptr=[IntPtr]::Zero;try{$ptr=[Runtime.InteropServices.Marshal]::SecureStringToBSTR($entry.Value);$start.EnvironmentVariables[$entry.Key]=[Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr)}finally{if($ptr -ne [IntPtr]::Zero){[Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr)}}}
 $start.EnvironmentVariables['FINAL_REGRESSION_SETUP_CONFIRM']=$target;if($Authorize){$start.EnvironmentVariables['FINAL_REGRESSION_SETUP_AUTHORIZATION']=$Mode}
 Assert-ProtectedDirectory $evidence;$child=New-Object Diagnostics.Process;$child.StartInfo=$start;if(-not $child.Start()){throw 'CHILD_START_FAILED'}
 foreach($key in @('FINAL_REGRESSION_SETUP_ADMIN_PASSWORD','FINAL_REGRESSION_SETUP_PASSWORD','FINAL_REGRESSION_SETUP_NEW_CONFIRM')){$start.EnvironmentVariables.Remove($key)}
 $out=$child.StandardOutput.ReadToEndAsync();$err=$child.StandardError.ReadToEndAsync();if(-not $child.WaitForExit(300000)){throw 'CHILD_TIMEOUT_INSPECT_EVIDENCE'};$code=$child.ExitCode
 foreach($line in (($out.GetAwaiter().GetResult()+[Environment]::NewLine+$err.GetAwaiter().GetResult()) -split '\r?\n')){if($line -match '^FINAL_REGRESSION_SETUP_[A-Z0-9_]+(?: |$)'){Write-Host $line}}
 Write-Host ('FINAL_REGRESSION_SETUP_CHILD_EXIT '+$code);Assert-ProtectedDirectory $evidence
 & node.exe $runner Finalize $Mode ([string]$code);if($LASTEXITCODE -ne 0 -or $code -ne 0){throw 'INSPECT_EVIDENCE_NO_RETRY'};$result=0
}catch{Write-Host 'FINAL_REGRESSION_SETUP_STOPPED_NO_RETRY_INSPECT_EVIDENCE'}finally{
 if($start){foreach($key in @('FINAL_REGRESSION_SETUP_ADMIN_PASSWORD','FINAL_REGRESSION_SETUP_PASSWORD','FINAL_REGRESSION_SETUP_NEW_CONFIRM','FINAL_REGRESSION_SETUP_CONFIRM','FINAL_REGRESSION_SETUP_AUTHORIZATION')){$start.EnvironmentVariables.Remove($key)}}
 foreach($s in @($admin,$new,$confirm)){if($s){$s.Dispose()}}
 if($child){try{if(-not $child.HasExited){$child.Kill();$child.WaitForExit()}}finally{$child.Dispose()}}
}
exit $result