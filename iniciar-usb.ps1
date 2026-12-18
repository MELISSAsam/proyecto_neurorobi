# Puente USB: lee el oso por el puerto serie y envia las lecturas al backend en lotes.
# Uso:
#   .\iniciar-usb.ps1 -Puerto COM3 -Api https://TU-BACKEND.up.railway.app
# Sin -Api usa NEUROROBI_API_URL, luego NEUROROBI_SERVER_URL de telemetry.local.h y,
# si no hay ninguno, el backend local http://127.0.0.1:3001.
param(
    [string]$Puerto = 'COM3',
    [string]$Api = $env:NEUROROBI_API_URL,
    [string]$DeviceId = $(if ($env:NEUROROBI_DEVICE_ID) { $env:NEUROROBI_DEVICE_ID } else { 'oso-principal' })
)

$ErrorActionPreference = 'Stop'
# PowerShell 5.1 necesita TLS 1.2 para conectarse por HTTPS a Railway.
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

$firmwareConfig = Join-Path $PSScriptRoot 'esp32_firmware/NeuroRobi_Oso/telemetry.local.h'
$backendConfig = Join-Path $PSScriptRoot 'backend_NeuroRobi-main/neurorobi_backend/.env'
$firmwareText = if (Test-Path -LiteralPath $firmwareConfig) { Get-Content -Raw -LiteralPath $firmwareConfig } else { '' }

$key = $env:NEUROROBI_DEVICE_KEY
if (!$key) { $key = [regex]::Match($firmwareText, '(?m)^#define\s+NEUROROBI_DEVICE_KEY\s+"([^"]+)"').Groups[1].Value }
if (!$key -and (Test-Path -LiteralPath $backendConfig)) {
    $key = [regex]::Match((Get-Content -Raw -LiteralPath $backendConfig), '(?m)^\s*TELEMETRY_API_KEY\s*=\s*([^\r\n]+)').Groups[1].Value.Trim().Trim('"', "'")
}
if (!$key) { throw 'Falta la clave del oso. Define NEUROROBI_DEVICE_KEY o revisa telemetry.local.h.' }

if (!$Api) {
    $url = [regex]::Match($firmwareText, '(?m)^#define\s+NEUROROBI_SERVER_URL\s+"([^"]+)"').Groups[1].Value
    $Api = if ($url) { $url -replace '/api/telemetry/?$', '' } else { 'http://127.0.0.1:3001' }
}
$Api = $Api.TrimEnd('/')
Write-Host "Backend: $Api | Oso: $DeviceId"
Invoke-RestMethod -Uri "$Api/health" -TimeoutSec 10 | Out-Null

$headers = @{ 'x-device-key' = $key; 'x-device-id' = $DeviceId }
$maxLote = 50
$maxBufer = 300            # 30 s de lecturas si se corta la red
$toleranciaMs = 15000
$serial = [IO.Ports.SerialPort]::new($Puerto, 115200)
$serial.ReadTimeout = 500
$serial.WriteTimeout = 500
$bufer = New-Object System.Collections.Generic.List[string]
$pendiente = ''
$active = $false
$online = $false
$reloj = [Diagnostics.Stopwatch]::StartNew()
$ultimoEnvio = -10000
$ultimoOK = 0

function Send-Telemetry([string]$body) {
    Invoke-RestMethod -Uri "$Api/api/telemetry" -Method Post -Headers $headers -ContentType 'application/json' -Body $body -TimeoutSec 10
}

try {
    $serial.Open()
    Write-Host "Leyendo $Puerto. Pulsa Ctrl+C para cerrar."
    while ($true) {
        try {
            # 'M' mantiene al oso transmitiendo cada 100 ms; 'H' lo deja en espera.
            if ($active) { $serial.Write('M') } else { $serial.Write('H') }
            $pendiente += $serial.ReadExisting()
            $lineas = $pendiente -split "`n"
            $pendiente = $lineas[$lineas.Count - 1]
            for ($i = 0; $i -lt $lineas.Count - 1; $i++) {
                $linea = $lineas[$i].Trim()
                if ($active -and $linea.StartsWith('{"seq"') -and $linea.EndsWith('}')) {
                    $bufer.Add($linea)
                    if ($bufer.Count -gt $maxBufer) { $bufer.RemoveAt(0) }
                }
            }

            $reply = $null
            $enviadas = 0
            if ($active -and $bufer.Count -gt 0) {
                $enviadas = [Math]::Min($bufer.Count, $maxLote)
                $body = '{"deviceType":"oso","readings":[' + (($bufer.GetRange(0, $enviadas)) -join ',') + ']}'
                $reply = Send-Telemetry $body
            } elseif ($reloj.ElapsedMilliseconds - $ultimoEnvio -ge 1000) {
                $reply = Send-Telemetry '{"deviceType":"oso","heartbeat":true}'
            }

            if ($reply) {
                $ultimoEnvio = $reloj.ElapsedMilliseconds
                $ultimoOK = $ultimoEnvio
                if ($enviadas -gt 0) { $bufer.RemoveRange(0, $enviadas) }
                if (!$online) { Write-Host 'Oso conectado a NeuroRobi por USB.' }
                $online = $true
                $nuevo = $reply.therapyActive -eq $true
                if ($nuevo -ne $active) {
                    $bufer.Clear()
                    Write-Host $(if ($nuevo) { 'Terapia iniciada: enviando lecturas.' } else { 'Terapia finalizada: oso en espera.' })
                }
                $active = $nuevo
            }
        } catch {
            Write-Warning $_.Exception.Message
            $online = $false
            $ultimoEnvio = $reloj.ElapsedMilliseconds
            if ($active -and $reloj.ElapsedMilliseconds - $ultimoOK -gt $toleranciaMs) { $active = $false; $bufer.Clear() }
            Start-Sleep -Milliseconds 800
        }
        Start-Sleep -Milliseconds 200
    }
} finally {
    $serial.Dispose()
}
