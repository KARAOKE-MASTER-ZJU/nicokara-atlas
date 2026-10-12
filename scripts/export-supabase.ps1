$ErrorActionPreference='Stop'
$root=Split-Path -Parent $PSScriptRoot
$values=@{}
Get-Content -LiteralPath (Join-Path $root '.cache/ecs-migration/supabase.env') | ForEach-Object {
  if($_ -match '^([^=]+)=(.*)$'){$values[$matches[1]]=$matches[2]}
}
$headers=@{apikey=$values.SUPABASE_SERVICE_KEY;Authorization="Bearer $($values.SUPABASE_SERVICE_KEY)"}
$base=$values.SUPABASE_URL
function Read-Table([string]$name) {
  $all=[Collections.Generic.List[object]]::new()
  for($offset=0; ; $offset+=1000){
    $rows=Invoke-RestMethod -Uri "$base/rest/v1/${name}?select=*&limit=1000&offset=$offset" -Headers $headers -UserAgent 'nicokara-server-migration/1.0' -TimeoutSec 45
    foreach($row in $rows){$all.Add($row)}
    if($rows.Count -lt 1000){break}
  }
  return $all.ToArray()
}
$export=[ordered]@{format='nicokara-ecs-migration';exportedAt=[DateTime]::UtcNow.ToString('o');library_state=@(Read-Table 'library_state');profiles=@(Read-Table 'profiles');user_favorites=@(Read-Table 'user_favorites');admin_users=@(Read-Table 'admin_users')}
$target=Join-Path $root '.cache/ecs-migration/source.json'
[IO.File]::WriteAllText($target,($export | ConvertTo-Json -Depth 100 -Compress),[Text.UTF8Encoding]::new($false))
icacls $target /inheritance:r /grant:r "${env:USERNAME}:(F)" | Out-Null
[pscustomobject]@{tracks=$export.library_state[0].data.tracks.Count;videos=$export.library_state[0].data.videos.Count;profiles=$export.profiles.Count;favorites=$export.user_favorites.Count;admins=$export.admin_users.Count;version=$export.library_state[0].updated_at} | ConvertTo-Json
