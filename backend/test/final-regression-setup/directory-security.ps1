function Assert-ProtectedDirectory([string]$Directory){
 try{
  $item=Get-Item -LiteralPath $Directory -Force -ErrorAction Stop
  if(-not $item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'ACL_DIRECTORY_INVALID'}
  $acl=Get-Acl -LiteralPath $Directory -ErrorAction Stop
  $sid=[Security.Principal.WindowsIdentity]::GetCurrent().User
  if(-not $acl.AreAccessRulesProtected -or $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -ne $sid.Value){throw 'ACL_OWNER_INVALID'}
  $rules=@($acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier]))
  $expected=@($sid.Value,'S-1-5-18') | Select-Object -Unique
  if($rules.Count -ne $expected.Count){throw 'ACL_RULE_COUNT_INVALID'}
  foreach($identity in $expected){
   $matching=@($rules | Where-Object {$_.IdentityReference.Value -eq $identity})
   if($matching.Count -ne 1){throw 'ACL_IDENTITY_INVALID'}
   $r=$matching[0]
   if($r.IsInherited -or $r.AccessControlType -ne 'Allow' -or $r.FileSystemRights -ne 'FullControl' -or $r.InheritanceFlags -ne 'ContainerInherit, ObjectInherit' -or $r.PropagationFlags -ne 'None'){throw 'ACL_RIGHTS_INVALID'}
  }
 }catch{throw 'ACL_VERIFICATION_FAILED'}
}
function Protect-NewDirectory([string]$Directory){
 try{
  $item=Get-Item -LiteralPath $Directory -Force -ErrorAction Stop
  if(-not $item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'ACL_DIRECTORY_INVALID'}
  if(@(Get-ChildItem -LiteralPath $Directory -Force -ErrorAction Stop).Count -gt 0){Assert-ProtectedDirectory $Directory;return}
  $acl=New-Object Security.AccessControl.DirectorySecurity
  $acl.SetAccessRuleProtection($true,$false)
  $sid=[Security.Principal.WindowsIdentity]::GetCurrent().User
  $acl.SetOwner($sid)
  $identities=@($sid,(New-Object Security.Principal.SecurityIdentifier('S-1-5-18')))
  foreach($identity in $identities){
   $rule=[Security.AccessControl.FileSystemAccessRule]::new($identity,[Security.AccessControl.FileSystemRights]::FullControl,([Security.AccessControl.InheritanceFlags]::ContainerInherit -bor [Security.AccessControl.InheritanceFlags]::ObjectInherit),[Security.AccessControl.PropagationFlags]::None,[Security.AccessControl.AccessControlType]::Allow)
   $acl.AddAccessRule($rule)
  }
  [IO.Directory]::SetAccessControl($Directory,$acl)
 }catch{throw 'ACL_PROTECTION_FAILED'}
 Assert-ProtectedDirectory $Directory
}