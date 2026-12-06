function Test-SecretEqual([string]$Left,[string]$Right){
 if($Left.Length -ne $Right.Length){return $false}
 $difference=0;for($i=0;$i -lt $Left.Length;$i++){$difference=$difference -bor ([int][char]$Left[$i] -bxor [int][char]$Right[$i])};return $difference -eq 0
}
function Get-PasswordValidationCode([Security.SecureString]$Admin,[Security.SecureString]$New,[Security.SecureString]$Confirmation){
 $pointers=New-Object 'System.Collections.Generic.List[System.IntPtr]';$texts=New-Object 'System.Collections.Generic.List[string]'
 try{
  foreach($value in @($Admin,$New,$Confirmation)){if($null -eq $value){$texts.Add('')}else{$ptr=[Runtime.InteropServices.Marshal]::SecureStringToBSTR($value);$pointers.Add($ptr);$texts.Add([Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr))}}
  $adminText=$texts[0];$newText=$texts[1];$confirmText=$texts[2]
  if($adminText.Length -eq 0 -or $adminText -match '[\r\n\x00]'){return 'ADMIN_PASSWORD_REQUIRED'}
  if($newText.Length -eq 0){return 'NEW_PASSWORD_EMPTY'}
  if($newText.Length -lt 16){return 'NEW_PASSWORD_TOO_SHORT'}
  if($newText.Length -gt 128){return 'NEW_PASSWORD_TOO_LONG'}
  if($newText -match '[^\x00-\x7f]'){return 'NEW_PASSWORD_NON_ASCII'}
  if($newText -match '[\x00-\x20\x7f]'){return 'NEW_PASSWORD_SPACE_OR_NONPRINTABLE'}
  if(-not (Test-SecretEqual $newText $confirmText)){return 'NEW_PASSWORD_CONFIRMATION_MISMATCH'}
  if(Test-SecretEqual $newText $adminText){return 'ADMIN_PASSWORD_REUSE_REJECTED'}
  return $null
 }finally{foreach($ptr in $pointers){[Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr)};$texts.Clear();$adminText=$null;$newText=$null;$confirmText=$null}
}
function New-ValidatedAttempt([Security.SecureString]$Admin,[Security.SecureString]$New,[Security.SecureString]$Confirmation,[scriptblock]$Reserve){
 $code=Get-PasswordValidationCode $Admin $New $Confirmation
 if($code){return [pscustomobject]@{Code=$code;Attempt=$null}}
 return [pscustomobject]@{Code=$null;Attempt=(& $Reserve)}
}
