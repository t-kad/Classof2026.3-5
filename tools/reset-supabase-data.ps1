param(
    [switch]$Execute
)

$ErrorActionPreference = "Stop"
$repositoryRoot = Split-Path -Parent $PSScriptRoot
$configPath = Join-Path $repositoryRoot "supabase-config.js"
$serviceKey = $null
$serviceKeySecure = $null
$serviceKeyPointer = [IntPtr]::Zero
$apiHeaders = $null
$restHeaders = $null
$stage = "設定の読み込み"
$deletionStarted = $false

function Get-StorageObjectPaths {
    $paths = New-Object "System.Collections.Generic.List[string]"
    $prefixes = New-Object "System.Collections.Generic.Queue[string]"
    $prefixes.Enqueue("")
    $pageSize = 1000

    while ($prefixes.Count -gt 0) {
        $prefix = $prefixes.Dequeue()
        $offset = 0

        do {
            $body = @{
                prefix = $prefix
                limit = $pageSize
                offset = $offset
                sortBy = @{ column = "name"; order = "asc" }
            } | ConvertTo-Json -Compress
            $items = @(Invoke-RestMethod -Uri "$script:baseUrl/storage/v1/object/list/memory-photos" -Method Post -Headers $script:apiHeaders -ContentType "application/json" -Body $body)

            foreach ($item in $items) {
                $name = [string]$item.name
                if ([string]::IsNullOrWhiteSpace($name)) {
                    throw "Storage returned an object without a name."
                }

                $path = "$prefix$name"
                if ([string]::IsNullOrEmpty([string]$item.id)) {
                    $prefixes.Enqueue("$path/")
                } else {
                    [void]$paths.Add($path)
                }
            }

            $offset += $items.Count
        } while ($items.Count -eq $pageSize)
    }

    return $paths.ToArray()
}

function Get-PostCount {
    $response = Invoke-WebRequest -Uri "$script:baseUrl/rest/v1/posts?select=id" -Method Get -Headers $script:restHeaders -UseBasicParsing
    $contentRange = [string]$response.Headers["Content-Range"]
    if ($contentRange -notmatch "/(\d+)$") {
        throw "Could not read the post count from the Supabase response."
    }
    return [int64]$Matches[1]
}

try {
    if (-not (Test-Path -LiteralPath $configPath)) {
        throw "Could not find supabase-config.js next to the repository root."
    }

    $config = Get-Content -LiteralPath $configPath -Raw
    $urlMatch = [regex]::Match($config, 'url:\s*"([^"]+)"')
    if (-not $urlMatch.Success) {
        throw "Could not read the Supabase URL from supabase-config.js."
    }

    $projectUri = [Uri]$urlMatch.Groups[1].Value
    if ($projectUri.Scheme -ne "https" -or $projectUri.Host -notmatch "^[a-z0-9-]+\.supabase\.co$") {
        throw "The configured Supabase URL is not a standard HTTPS project URL."
    }

    $script:baseUrl = $projectUri.GetLeftPart([System.UriPartial]::Authority).TrimEnd("/")
    $projectRef = $projectUri.Host.Split(".")[0]
    Write-Host "対象プロジェクト: $projectRef ($script:baseUrl)"
    Write-Host "service_role キーを隠し入力してください。キーは保存・表示しません。"
    $serviceKeySecure = Read-Host -Prompt "Supabase legacy service_role key" -AsSecureString
    if ($null -eq $serviceKeySecure -or $serviceKeySecure.Length -eq 0) {
        throw "A service_role key is required."
    }

    $serviceKeyPointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($serviceKeySecure)
    $serviceKey = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($serviceKeyPointer)
    [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($serviceKeyPointer)
    $serviceKeyPointer = [IntPtr]::Zero
    $serviceKeySecure.Dispose()
    $serviceKeySecure = $null

    $script:apiHeaders = @{
        apikey = $serviceKey
        Authorization = "Bearer $serviceKey"
    }
    $script:restHeaders = @{
        apikey = $serviceKey
        Authorization = "Bearer $serviceKey"
        Prefer = "count=exact"
        Range = "0-0"
    }
    $deleteHeaders = @{
        apikey = $serviceKey
        Authorization = "Bearer $serviceKey"
        Prefer = "return=minimal"
    }

    $stage = "削除対象の確認"
    $postCount = Get-PostCount
    $photoPaths = @(Get-StorageObjectPaths)
    Write-Host "投稿・寄せ書き: $postCount 件"
    Write-Host "写真ファイル: $($photoPaths.Count) 件"

    if (-not $Execute) {
        Write-Host "確認のみです。変更は行っていません。実行する場合は -Execute を付けてください。"
        return
    }

    $confirmationText = "DELETE ALL $projectRef"
    $confirmation = Read-Host "全データを完全削除するには '$confirmationText' と入力してください"
    if ($confirmation -cne $confirmationText) {
        Write-Host "確認語が一致しないため中止しました。データは変更していません。"
        return
    }

    $stage = "写真ファイルの削除"
    $batchSize = 100
    if ($photoPaths.Count -gt 0) {
        $deletionStarted = $true
    }
    for ($offset = 0; $offset -lt $photoPaths.Count; $offset += $batchSize) {
        $batch = @($photoPaths | Select-Object -Skip $offset -First $batchSize)
        $body = @{ prefixes = $batch } | ConvertTo-Json -Depth 5 -Compress
        Invoke-RestMethod -Uri "$script:baseUrl/storage/v1/object/memory-photos" -Method Delete -Headers $script:apiHeaders -ContentType "application/json" -Body $body | Out-Null
    }

    $remainingPhotos = @(Get-StorageObjectPaths)
    if ($remainingPhotos.Count -ne 0) {
        throw "Some photo files remain in memory-photos; posts were not deleted."
    }

    $stage = "投稿データの削除"
    if ($postCount -gt 0) {
        $deletionStarted = $true
        Invoke-WebRequest -Uri "$script:baseUrl/rest/v1/posts?id=not.is.null" -Method Delete -Headers $deleteHeaders -UseBasicParsing | Out-Null
    }

    $stage = "削除結果の確認"
    $remainingPosts = Get-PostCount
    if ($remainingPosts -ne 0) {
        throw "Some posts remain in the database."
    }

    Write-Host "完了: 投稿・寄せ書き $postCount -> 0 件、写真 $($photoPaths.Count) -> 0 件。"
    Write-Host "post_reports と post_owners は外部キーにより連動削除されました。"
    Write-Host "テーブル、設定、レート制限データは削除していません。"
} catch {
    if ($deletionStarted) {
        throw "「$stage」で停止しました。すでに一部のデータが削除された可能性があります。詳細: $($_.Exception.Message)"
    }
    throw "「$stage」で停止しました。削除処理は開始されていません。詳細: $($_.Exception.Message)"
} finally {
    if ($serviceKeyPointer -ne [IntPtr]::Zero) {
        [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($serviceKeyPointer)
    }
    if ($serviceKeySecure) {
        $serviceKeySecure.Dispose()
    }
    if ($apiHeaders) {
        $apiHeaders.apikey = ""
        $apiHeaders.Authorization = ""
    }
    if ($restHeaders) {
        $restHeaders.apikey = ""
        $restHeaders.Authorization = ""
    }
    if ($deleteHeaders) {
        $deleteHeaders.apikey = ""
        $deleteHeaders.Authorization = ""
    }
    $serviceKey = $null
}
