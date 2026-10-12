param([ValidateSet('inspect','configure')][string]$Mode='inspect')
$ErrorActionPreference='Stop'
$configuration=Get-Content -LiteralPath (Join-Path $env:USERPROFILE '.workbench/config.json') -Raw | ConvertFrom-Json
$credential=$configuration.profiles.($configuration.current)
if($credential.mode -ne 'AK'){throw 'Requires existing Workbench AK profile'}
function Invoke-DnsApi([string]$Action,[hashtable]$Parameters) {
  $query=@{Action=$Action;Version='2015-01-09';Format='JSON';AccessKeyId=$credential.access_key_id;SignatureMethod='HMAC-SHA1';SignatureVersion='1.0';SignatureNonce=[Guid]::NewGuid().ToString();Timestamp=[DateTime]::UtcNow.ToString("yyyy-MM-dd'T'HH:mm:ss'Z'")}
  foreach($key in $Parameters.Keys){$query[$key]=$Parameters[$key]}
  $canonical=($query.Keys | Sort-Object -CaseSensitive | ForEach-Object { [Uri]::EscapeDataString($_)+'='+[Uri]::EscapeDataString([string]$query[$_]) }) -join '&'
  $signer=[Security.Cryptography.HMACSHA1]::new([Text.Encoding]::UTF8.GetBytes($credential.access_key_secret+'&'))
  try{$signature=[Convert]::ToBase64String($signer.ComputeHash([Text.Encoding]::UTF8.GetBytes('GET&%2F&'+[Uri]::EscapeDataString($canonical))))}finally{$signer.Dispose()}
  try{return Invoke-RestMethod -Uri ('https://alidns.aliyuncs.com/?'+$canonical+'&Signature='+[Uri]::EscapeDataString($signature)) -TimeoutSec 30}catch{
    $failure=$null
    try{$failure=$_.ErrorDetails.Message | ConvertFrom-Json}catch{}
    throw "DNS API $Action failed: $($failure.Code) $($failure.Message)"
  }
}
$domain='nicokara-atlas.com'
$result=Invoke-DnsApi 'DescribeDomainRecords' @{DomainName=$domain;PageSize='500'}
if($result.TotalCount -gt 500){throw 'Too many records; manual review required'}
$records=@($result.DomainRecords.Record)
$records | Select-Object RecordId,RR,Type,Value,Status,TTL | ConvertTo-Json -Depth 4
if($Mode -eq 'configure'){
  foreach($rr in @('@','www')){
    $existing=@($records | Where-Object {$_.RR -eq $rr -and $_.Type -in @('A','AAAA','CNAME')})
    if($existing.Count -gt 1 -or ($existing.Count -eq 1 -and $existing[0].Type -ne 'A')){throw "Conflicting DNS records for $rr; review required"}
    if(!$existing.Count){Invoke-DnsApi 'AddDomainRecord' @{DomainName=$domain;RR=$rr;Type='A';Value='47.114.43.254';TTL='600'} | Select-Object RecordId,RequestId | ConvertTo-Json}
    elseif($existing[0].Value -ne '47.114.43.254'){Invoke-DnsApi 'UpdateDomainRecord' @{RecordId=$existing[0].RecordId;RR=$rr;Type='A';Value='47.114.43.254';TTL='600'} | Select-Object RecordId,RequestId | ConvertTo-Json}
    if($existing.Count -eq 1 -and $existing[0].Status -ne 'ENABLE'){Invoke-DnsApi 'SetDomainRecordStatus' @{RecordId=$existing[0].RecordId;Status='Enable'} | Select-Object RecordId,RequestId | ConvertTo-Json}
  }
}
