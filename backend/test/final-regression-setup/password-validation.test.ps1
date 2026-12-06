$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot 'password-validation.ps1')
function Secure([AllowEmptyString()][string]$Text){$v=New-Object Security.SecureString;foreach($char in $Text.ToCharArray()){$v.AppendChar($char)};return $v}
$good='SYNTHETIC_VALID_123456!'
$cases=@(
 @{name='empty';new='';confirm='';expected='NEW_PASSWORD_EMPTY'},
 @{name='short';new=('a'*15);confirm=('a'*15);expected='NEW_PASSWORD_TOO_SHORT'},
 @{name='long';new=('a'*129);confirm=('a'*129);expected='NEW_PASSWORD_TOO_LONG'},
 @{name='nonascii';new=('a'*16+[char]0x00e9);confirm=$good;expected='NEW_PASSWORD_NON_ASCII'},
 @{name='space';new=('a'*16+' ');confirm=$good;expected='NEW_PASSWORD_SPACE_OR_NONPRINTABLE'},
 @{name='tab';new=('a'*16+[char]9);confirm=$good;expected='NEW_PASSWORD_SPACE_OR_NONPRINTABLE'},
 @{name='nul';new=('a'*16+[char]0);confirm=$good;expected='NEW_PASSWORD_SPACE_OR_NONPRINTABLE'},
 @{name='del';new=('a'*16+[char]127);confirm=$good;expected='NEW_PASSWORD_SPACE_OR_NONPRINTABLE'},
 @{name='confirmation';new=$good;confirm=($good+'x');expected='NEW_PASSWORD_CONFIRMATION_MISMATCH'},
 @{name='adminreuse';admin=$good;new=$good;confirm=$good;expected='ADMIN_PASSWORD_REUSE_REJECTED'},
 @{name='minimum';new=('a'*16);confirm=('a'*16);expected=$null},
 @{name='maximum';new=('a'*128);confirm=('a'*128);expected=$null},
 @{name='punctuation';new=('A1!@#$%^&*()_+-=[]{};:'+"'"+'"'+',.<>/?\|');confirm=('A1!@#$%^&*()_+-=[]{};:'+"'"+'"'+',.<>/?\|');expected=$null}
)
$script:reserved=0;$count=0
foreach($case in $cases){
 $a=$null;$n=$null;$c=$null
 try{
  $a=Secure $(if($case.ContainsKey('admin')){$case.admin}else{'synthetic-admin'});$n=Secure $case.new;$c=Secure $case.confirm
  $before=$script:reserved;$result=New-ValidatedAttempt $a $n $c { $script:reserved++;return 'SYNTHETIC_ATTEMPT_ID' }
  if($result.Code -cne $case.expected){throw ('CODE_MISMATCH_'+$case.name)}
  $expectedCount=if($case.expected){$before}else{$before+1};if($script:reserved -ne $expectedCount){throw ('RESERVATION_ORDER_'+$case.name)}
  if($case.expected -and $null -ne $result.Attempt){throw 'INVALID_INPUT_RESERVED_ATTEMPT'}
  $count++
 }finally{foreach($v in @($a,$n,$c)){if($v){$v.Dispose()}}}
}
Write-Output ('POWERSHELL_PASSWORD_CASES_PASSED '+$count)
