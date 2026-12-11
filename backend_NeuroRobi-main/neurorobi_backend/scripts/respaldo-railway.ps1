# Respaldo completo de la base PostgreSQL de Railway en esta computadora.
# El plan Hobby de Railway no permite crear backups: este script los reemplaza.
#
# Uso (PowerShell, desde la carpeta neurorobi_backend):
#   powershell -ExecutionPolicy Bypass -File scripts\respaldo-railway.ps1
#
# Requisitos: TCP Proxy activo en el servicio Postgres de Railway (para obtener
# la DATABASE_PUBLIC_URL) y PostgreSQL instalado localmente (usa su pg_dump).
# La URL contiene la contraseña: se pide en pantalla y no se guarda en ningún archivo.

$ErrorActionPreference = 'Stop'

$pgDump = Get-ChildItem 'C:\Program Files\PostgreSQL\*\bin\pg_dump.exe' -ErrorAction SilentlyContinue |
    Sort-Object { [int]$_.Directory.Parent.Name } -Descending | Select-Object -First 1
if (-not $pgDump) { throw 'No se encontró pg_dump. Instala PostgreSQL desde https://www.postgresql.org/download/windows/' }
$pgRestore = Join-Path $pgDump.DirectoryName 'pg_restore.exe'

$secure = Read-Host 'Pega la DATABASE_PUBLIC_URL de Railway' -AsSecureString
$url = [Runtime.InteropServices.Marshal]::PtrToStringBSTR([Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)).Trim()
if ($url -notmatch '^postgres(ql)?://' -or $url -match 'railway\.internal') {
    throw 'Esa no es la URL pública. Debe empezar con postgresql:// y contener proxy.rlwy.net (no railway.internal).'
}

$folder = Join-Path ([Environment]::GetFolderPath('MyDocuments')) 'Respaldos-NeuroRobi'
New-Item -ItemType Directory -Force -Path $folder | Out-Null
$file = Join-Path $folder ("neurorobi-{0}.dump" -f (Get-Date -Format 'yyyyMMdd-HHmm'))

Write-Host "Respaldando con $($pgDump.FullName)..."
& $pgDump.FullName --dbname=$url --format=custom --no-owner --no-privileges --file=$file
if ($LASTEXITCODE -ne 0) { throw "pg_dump terminó con error ($LASTEXITCODE). No se creó un respaldo válido." }
$url = $null

# Verificación: el archivo debe poder leerse y contener las tablas principales.
$entries = & $pgRestore --list $file
if ($LASTEXITCODE -ne 0) { throw 'El archivo de respaldo no se pudo leer.' }
$tables = @($entries | Select-String 'TABLE DATA public ').Count
$missing = @('Patient', 'ClinicalSession', 'Specialist') | Where-Object { -not ($entries -match "TABLE DATA public $_ ") }
if ($missing) { throw "El respaldo no contiene: $($missing -join ', ')" }

$size = [math]::Round((Get-Item $file).Length / 1KB, 1)
Write-Host ''
Write-Host "RESPALDO OK: $tables tablas con datos, $size KB" -ForegroundColor Green
Write-Host "Archivo: $file"
Write-Host 'Ahora puedes desactivar el TCP Proxy de Postgres en Railway.'
