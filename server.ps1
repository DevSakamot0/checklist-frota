$port = 8080
$root = $PSScriptRoot
if (-not $root) { $root = Get-Location }
$pdfOutputDir = "C:\PDF_CHECKLIST"
if (-not (Test-Path $pdfOutputDir)) {
    New-Item -ItemType Directory -Path $pdfOutputDir -Force | Out-Null
}

$listener = New-Object System.Net.Sockets.TcpListener([System.Net.IPAddress]::Any, $port)
try {
    $listener.Start()
    Write-Host "==========================================================" -ForegroundColor Green
    Write-Host " Checklist PWA rodando com sucesso!" -ForegroundColor Cyan
    Write-Host " Local: http://localhost:$port/" -ForegroundColor Yellow
    Write-Host " Pasta raiz: $root" -ForegroundColor Gray
    Write-Host " Pasta PDFs: $pdfOutputDir" -ForegroundColor Gray
    Write-Host " Pressione Ctrl+C para encerrar o servidor." -ForegroundColor Gray
    Write-Host "==========================================================" -ForegroundColor Green
} catch {
    Write-Host "Erro ao iniciar o servidor na porta $port : $_" -ForegroundColor Red
    exit 1
}

$mimeTypes = @{
    ".html" = "text/html; charset=utf-8"
    ".htm"  = "text/html; charset=utf-8"
    ".css"  = "text/css; charset=utf-8"
    ".js"   = "application/javascript; charset=utf-8"
    ".json" = "application/json; charset=utf-8"
    ".svg"  = "image/svg+xml"
    ".png"  = "image/png"
    ".jpg"  = "image/jpeg"
    ".jpeg" = "image/jpeg"
    ".ico"  = "image/x-icon"
}

function Send-HttpResponse {
    param(
        [System.Net.Sockets.NetworkStream]$Stream,
        [int]$StatusCode,
        [string]$StatusText,
        [string]$ContentType,
        [byte[]]$BodyBytes
    )
    $headerText = "HTTP/1.1 $StatusCode $StatusText`r`n" +
                  "Content-Type: $ContentType`r`n" +
                  "Content-Length: $($BodyBytes.Length)`r`n" +
                  "Access-Control-Allow-Origin: *`r`n" +
                  "Access-Control-Allow-Methods: GET, POST, OPTIONS`r`n" +
                  "Access-Control-Allow-Headers: Content-Type`r`n" +
                  "Cache-Control: no-cache`r`n" +
                  "Connection: close`r`n`r`n"
    $headerBytes = [System.Text.Encoding]::ASCII.GetBytes($headerText)
    $Stream.Write($headerBytes, 0, $headerBytes.Length)
    if ($BodyBytes.Length -gt 0) {
        $Stream.Write($BodyBytes, 0, $BodyBytes.Length)
    }
    $Stream.Flush()
}

while ($true) {
    try {
        $client = $listener.AcceptTcpClient()
        $stream = $client.GetStream()
        $stream.ReadTimeout = 30000

        # Ler cabecalhos HTTP ate \r\n\r\n
        $buffer = New-Object byte[] 8192
        $ms = New-Object System.IO.MemoryStream
        $headerEnd = -1

        while ($true) {
            $bytesRead = $stream.Read($buffer, 0, $buffer.Length)
            if ($bytesRead -le 0) { break }
            $ms.Write($buffer, 0, $bytesRead)
            $currentBytes = $ms.ToArray()
            $textSoFar = [System.Text.Encoding]::ASCII.GetString($currentBytes)
            $idx = $textSoFar.IndexOf("`r`n`r`n")
            if ($idx -ge 0) {
                $headerEnd = $idx
                break
            }
            if ($ms.Length -gt 65536) { break }
        }

        if ($headerEnd -lt 0) {
            $client.Close()
            continue
        }

        $allBytes = $ms.ToArray()
        $headerStr = [System.Text.Encoding]::ASCII.GetString($allBytes, 0, $headerEnd)
        $lines = $headerStr -split "`r`n"
        $requestLine = $lines[0] -split " "
        $method = $requestLine[0]
        $rawTarget = if ($requestLine.Length -ge 2) { $requestLine[1] } else { "/" }
        $rawPath = ($rawTarget -split "\?")[0]

        $contentLength = 0
        foreach ($line in $lines) {
            if ($line -match "^Content-Length:\s*(\d+)") {
                $contentLength = [int]$matches[1]
            }
        }

        # Ler o restante do corpo se necessario
        $bodyOffset = $headerEnd + 4
        $bodyStream = New-Object System.IO.MemoryStream
        $alreadyReadBody = $allBytes.Length - $bodyOffset
        if ($alreadyReadBody -gt 0) {
            $bodyStream.Write($allBytes, $bodyOffset, $alreadyReadBody)
        }
        while ($bodyStream.Length -lt $contentLength) {
            $bytesRead = $stream.Read($buffer, 0, $buffer.Length)
            if ($bytesRead -le 0) { break }
            $bodyStream.Write($buffer, 0, $bytesRead)
        }

        if ($method -eq "OPTIONS") {
            Send-HttpResponse -Stream $stream -StatusCode 200 -StatusText "OK" -ContentType "text/plain" -BodyBytes ([byte[]]@())
            $client.Close()
            continue
        }

        if ($method -eq "POST" -and $rawPath -eq "/save-pdf") {
            try {
                $bodyText = [System.Text.Encoding]::UTF8.GetString($bodyStream.ToArray())
                $payload = $bodyText | ConvertFrom-Json
                if (-not $payload.pdfBase64) {
                    throw "pdfBase64 ausente"
                }

                if (-not (Test-Path $pdfOutputDir)) {
                    New-Item -ItemType Directory -Path $pdfOutputDir -Force | Out-Null
                }

                $rawName = if ($payload.fileName) { [string]$payload.fileName } else { "Checklist_$(Get-Date -Format 'yyyy-MM-dd_HH-mm-ss').pdf" }
                $safeName = [System.IO.Path]::GetFileName($rawName) -replace '[\\/:*?"<>|]', '-'
                if (-not $safeName.ToLower().EndsWith(".pdf")) { $safeName += ".pdf" }

                $destPath = [System.IO.Path]::Combine($pdfOutputDir, $safeName)
                $pdfBytes = [Convert]::FromBase64String($payload.pdfBase64)
                [System.IO.File]::WriteAllBytes($destPath, $pdfBytes)

                $resObj = @{ success = $true; path = $destPath; fileName = $safeName } | ConvertTo-Json -Compress
                $resBytes = [System.Text.Encoding]::UTF8.GetBytes($resObj)
                Send-HttpResponse -Stream $stream -StatusCode 200 -StatusText "OK" -ContentType "application/json; charset=utf-8" -BodyBytes $resBytes
                Write-Host "PDF salvo: $destPath" -ForegroundColor Green
            } catch {
                $errObj = @{ success = $false; error = $_.ToString() } | ConvertTo-Json -Compress
                $errBytes = [System.Text.Encoding]::UTF8.GetBytes($errObj)
                Send-HttpResponse -Stream $stream -StatusCode 500 -StatusText "Internal Server Error" -ContentType "application/json; charset=utf-8" -BodyBytes $errBytes
            }
            $client.Close()
            continue
        }

        if ($rawPath -eq "/" -or $rawPath -eq "") {
            $rawPath = "/index.html"
        }

        $relPath = $rawPath.TrimStart("/").Replace("/", [System.IO.Path]::DirectorySeparatorChar)
        $filePath = [System.IO.Path]::Combine($root, $relPath)

        if ([System.IO.File]::Exists($filePath)) {
            $ext = [System.IO.Path]::GetExtension($filePath).ToLower()
            $mime = if ($mimeTypes.ContainsKey($ext)) { $mimeTypes[$ext] } else { "application/octet-stream" }
            $bytes = [System.IO.File]::ReadAllBytes($filePath)
            Send-HttpResponse -Stream $stream -StatusCode 200 -StatusText "OK" -ContentType $mime -BodyBytes $bytes
        } else {
            $msg = [System.Text.Encoding]::UTF8.GetBytes("404 - Arquivo nao encontrado: $rawPath")
            Send-HttpResponse -Stream $stream -StatusCode 404 -StatusText "Not Found" -ContentType "text/plain; charset=utf-8" -BodyBytes $msg
        }

        $client.Close()
    } catch {
        # Ignora erros de socket fechado
    }
}
