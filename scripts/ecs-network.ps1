param([ValidateSet('inspect','enable-https')][string]$Mode='inspect')
$ErrorActionPreference='Stop'
$configuration=Get-Content -LiteralPath (Join-Path $env:USERPROFILE '.workbench/config.json') -Raw | ConvertFrom-Json
$credential=$configuration.profiles.($configuration.current)
if($credential.mode -ne 'AK'){throw 'This helper requires the existing Workbench AK profile'}
function Invoke-EcsApi([string]$Action,[hashtable]$Parameters) {
  $query=@{Action=$Action;Version='2014-05-26';Format='JSON';RegionId='cn-hangzhou';AccessKeyId=$credential.access_key_id;SignatureMethod='HMAC-SHA1';SignatureVersion='1.0';SignatureNonce=[Guid]::NewGuid().ToString();Timestamp=[DateTime]::UtcNow.ToString("yyyy-MM-dd'T'HH:mm:ss'Z'")}
  foreach($key in $Parameters.Keys){$query[$key]=$Parameters[$key]}
  $canonical=($query.Keys | Sort-Object -CaseSensitive | ForEach-Object { [Uri]::EscapeDataString($_)+'='+[Uri]::EscapeDataString([string]$query[$_]) }) -join '&'
  $signer=[Security.Cryptography.HMACSHA1]::new([Text.Encoding]::UTF8.GetBytes($credential.access_key_secret+'&'))
  try{$signature=[Convert]::ToBase64String($signer.ComputeHash([Text.Encoding]::UTF8.GetBytes('GET&%2F&'+[Uri]::EscapeDataString($canonical))))}finally{$signer.Dispose()}
  try{return Invoke-RestMethod -Uri ('https://ecs.cn-hangzhou.aliyuncs.com/?'+$canonical+'&Signature='+[Uri]::EscapeDataString($signature)) -TimeoutSec 30 -UserAgent 'nicokara-ecs-migration/1.0'}catch{
    $failure=$null
    try{$failure=$_.ErrorDetails.Message | ConvertFrom-Json}catch{}
    throw "ECS API $Action failed: $($failure.Code) $($failure.Message)"
  }
}
$instance=(Invoke-EcsApi 'DescribeInstances' @{InstanceIds='["i-bp1cs5p1pc3b0in8xx0j"]'}).Instances.Instance[0]
if($instance.PublicIpAddress.IpAddress[0] -ne '47.114.43.254'){throw 'Unexpected target instance'}
$groups=@($instance.SecurityGroupIds.SecurityGroupId)
[pscustomobject]@{instanceId=$instance.InstanceId;securityGroups=$groups} | ConvertTo-Json
if($Mode -eq 'enable-https' -and $groups.Count -ne 1){throw 'Multiple groups found; review before changing network rules'}
foreach($group in $groups){
  $rules=Invoke-EcsApi 'DescribeSecurityGroupAttribute' @{SecurityGroupId=$group}
  if($Mode -eq 'enable-https'){
    $existing=@($rules.Permissions.Permission | Where-Object {$_.Direction -eq 'ingress' -and $_.Policy -eq 'Accept' -and $_.IpProtocol -eq 'tcp' -and $_.PortRange -eq '443/443' -and $_.SourceCidrIp -eq '0.0.0.0/0'})
    if(!$existing.Count){
      Invoke-EcsApi 'AuthorizeSecurityGroup' @{SecurityGroupId=$group;'Permissions.1.IpProtocol'='tcp';'Permissions.1.PortRange'='443/443';'Permissions.1.SourceCidrIp'='0.0.0.0/0';'Permissions.1.Policy'='Accept';'Permissions.1.Priority'='1';'Permissions.1.Description'='NICOKARA HTTPS migration'} | Select-Object RequestId | ConvertTo-Json
    }
  }else{
    [pscustomobject]@{instanceId=$instance.InstanceId;securityGroupId=$group;rules=@($rules.Permissions.Permission | Select-Object Direction,IpProtocol,PortRange,Policy,SourceCidrIp)} | ConvertTo-Json -Depth 5
  }
}
