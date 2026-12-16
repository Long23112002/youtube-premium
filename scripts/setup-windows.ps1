<#
.SYNOPSIS
    Cài đặt 1-Click cho YouTube Premium (Samsung Tizen TV) trên Windows 10/11.
.DESCRIPTION
    Tương thích Windows PowerShell 5.1 và PowerShell 7+.
    Tự động kiểm tra/cài đặt Node.js >= 18, Git, Tizen Studio CLI, Samsung Certificate Extension,
    thư viện dự án, kiểm tra Samsung Certificate Profile, build bản test cục bộ và mở Control Center.
.PARAMETER SkipTizen
    Bỏ qua bước kiểm tra/cài đặt Tizen Studio và Samsung Certificate Extension.
.PARAMETER SkipBuild
    Bỏ qua bước build cục bộ (mods + standalone/service).
.PARAMETER NoLaunch
    Không tự động khởi động Control Center (http://127.0.0.1:8188) ở bước cuối.
.PARAMETER CertOnly
    Chỉ kiểm tra/cài đặt Tizen + Samsung Certificate Extension & kiểm tra Certificate Profile (bỏ qua cài deps và build).
#>
[CmdletBinding()]
param(
    [switch]$SkipTizen,
    [switch]$SkipBuild,
    [switch]$NoLaunch,
    [switch]$CertOnly
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Continue'
$global:LASTEXITCODE = 0

# Bảo đảm hiển thị tiếng Việt UTF-8 trên Windows PowerShell 5.1 và PowerShell 7+
try {
    [Console]::InputEncoding = [System.Text.Encoding]::UTF8
    [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
} catch { }
$OutputEncoding = [System.Text.Encoding]::UTF8

# Bật TLS 1.2 cho Windows PowerShell 5.1 khi tải file HTTPS
try {
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
} catch { }

$RootDir = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$TizenDownloadPage = 'https://developer.tizen.org/development/tizen-studio/download'
$TizenInstallerUrls = @(
    'https://download.tizen.org/sdk/Installer/tizen-sdk_10.0/web-cli_Tizen_SDK_10.0_windows-64.exe',
    'https://download.tizen.org/sdk/Installer/tizen-studio_6.1/web-cli_Tizen_Studio_6.1_windows-64.exe'
)

function Write-Banner {
    param([string]$Title)
    Write-Host ''
    Write-Host '========================================================================' -ForegroundColor DarkCyan
    Write-Host ("  " + $Title) -ForegroundColor Cyan
    Write-Host '========================================================================' -ForegroundColor DarkCyan
}

function Write-Step {
    param(
        [int]$Index,
        [int]$Total,
        [string]$Title
    )
    Write-Host ''
    Write-Host ("[{0}/{1}] {2}" -f $Index, $Total, $Title) -ForegroundColor Cyan
    Write-Host ('-' * 72) -ForegroundColor DarkGray
}

function Write-Ok {
    param([string]$Message)
    Write-Host ("  [OK] " + $Message) -ForegroundColor Green
}

function Write-Warn {
    param([string]$Message)
    Write-Host ("  [CANH BAO] " + $Message) -ForegroundColor Yellow
}

function Write-Err {
    param([string]$Message)
    Write-Host ("  [LOI] " + $Message) -ForegroundColor Red
}

function Write-Info {
    param([string]$Message)
    Write-Host ("  " + $Message) -ForegroundColor Gray
}

function Refresh-SessionPath {
    $machinePath = [System.Environment]::GetEnvironmentVariable('Path', 'Machine')
    $userPath = [System.Environment]::GetEnvironmentVariable('Path', 'User')
    $parts = @()

    if (-not [string]::IsNullOrWhiteSpace($machinePath)) {
        $parts += ($machinePath -split ';')
    }
    if (-not [string]::IsNullOrWhiteSpace($userPath)) {
        $parts += ($userPath -split ';')
    }

    $extraNodePaths = New-Object 'System.Collections.Generic.List[string]'
    if (-not [string]::IsNullOrWhiteSpace($env:ProgramFiles)) {
        $extraNodePaths.Add((Join-Path $env:ProgramFiles 'nodejs'))
    }
    if (-not [string]::IsNullOrWhiteSpace($env:LOCALAPPDATA)) {
        $extraNodePaths.Add((Join-Path $env:LOCALAPPDATA 'Programs\nodejs'))
    }
    foreach ($p in $extraNodePaths) {
        if ($p -and (Test-Path $p)) {
            $parts += $p
        }
    }

    $seen = New-Object 'System.Collections.Generic.HashSet[string]' ([System.StringComparer]::OrdinalIgnoreCase)
    $clean = New-Object 'System.Collections.Generic.List[string]'
    foreach ($item in $parts) {
        $trimmed = $item.Trim()
        if (-not [string]::IsNullOrWhiteSpace($trimmed)) {
            if ($seen.Add($trimmed)) {
                $clean.Add($trimmed)
            }
        }
    }
    $env:Path = ($clean -join ';')
}

function Get-NodeInfo {
    $cmd = Get-Command node -ErrorAction SilentlyContinue
    if (-not $cmd) {
        return $null
    }
    try {
        $verText = (& node -v 2>$null)
        if (-not $verText) { return $null }
        $verStr = ($verText | Select-Object -First 1).ToString().Trim()
        if ($verStr -match '^v(\d+)\.(\d+)\.(\d+)') {
            return [PSCustomObject]@{
                Raw   = $verStr
                Major = [int]$Matches[1]
                Path  = $cmd.Source
            }
        }
    } catch {
        return $null
    }
    return $null
}

function Test-TizenStudioDir {
    param([string]$Dir)
    if ([string]::IsNullOrWhiteSpace($Dir) -or (-not (Test-Path $Dir))) {
        return $false
    }
    $markers = @(
        (Join-Path $Dir 'tools\ide\bin\tizen.bat'),
        (Join-Path $Dir 'tools\ide\bin\tizen.exe'),
        (Join-Path $Dir 'tools\sdb.exe'),
        (Join-Path $Dir 'package-manager\package-manager-cli.bat')
    )
    foreach ($m in $markers) {
        if (Test-Path $m) {
            return $true
        }
    }
    return $false
}

function Find-TizenStudioDir {
    $candidates = New-Object 'System.Collections.Generic.List[string]'
    if (-not [string]::IsNullOrWhiteSpace($env:TIZEN_STUDIO_DIR)) {
        $candidates.Add($env:TIZEN_STUDIO_DIR)
    }
    $candidates.Add('C:\tizen-studio')
    if (-not [string]::IsNullOrWhiteSpace($env:USERPROFILE)) {
        $candidates.Add((Join-Path $env:USERPROFILE 'tizen-studio'))
    }
    $candidates.Add('D:\tizen-studio')
    if (-not [string]::IsNullOrWhiteSpace($env:LOCALAPPDATA)) {
        $candidates.Add((Join-Path $env:LOCALAPPDATA 'tizen-studio'))
    }

    foreach ($dir in $candidates) {
        if (Test-TizenStudioDir -Dir $dir) {
            return $dir
        }
    }
    return $null
}

function Download-TizenInstaller {
    param([string[]]$Urls)

    $curlCmd = Get-Command curl.exe -ErrorAction SilentlyContinue
    $tempRoot = [System.IO.Path]::GetTempPath()
    foreach ($url in $Urls) {
        $fileName = [System.IO.Path]::GetFileName($url)
        $destPath = Join-Path $tempRoot $fileName
        Write-Info ("Đang thử tải từ: " + $url)

        if (Test-Path $destPath) {
            $existingSize = (Get-Item $destPath).Length
            if ($existingSize -gt 10MB) {
                Write-Ok ("Đã có sẵn bộ cài trong thư mục tạm: " + $destPath)
                return $destPath
            }
            Remove-Item -Path $destPath -Force -ErrorAction SilentlyContinue
        }

        $downloaded = $false
        if ($curlCmd) {
            try {
                & $curlCmd.Source -fL --connect-timeout 20 --retry 2 --progress-bar -o $destPath $url
                if ($LASTEXITCODE -eq 0 -and (Test-Path $destPath) -and ((Get-Item $destPath).Length -gt 10MB)) {
                    $downloaded = $true
                }
            } catch {
                $downloaded = $false
            }
        }

        if (-not $downloaded) {
            try {
                Write-Info 'Đang tải bằng PowerShell Invoke-WebRequest (có thể mất vài phút)...'
                Invoke-WebRequest -Uri $url -OutFile $destPath -UseBasicParsing -TimeoutSec 180 -ErrorAction Stop
                if ((Test-Path $destPath) -and ((Get-Item $destPath).Length -gt 10MB)) {
                    $downloaded = $true
                }
            } catch {
                Write-Warn ("Tải không thành công từ " + $url + ": " + $_.Exception.Message)
                Remove-Item -Path $destPath -Force -ErrorAction SilentlyContinue
            }
        }

        if ($downloaded) {
            $sizeMb = [Math]::Round(((Get-Item $destPath).Length / 1MB), 1)
            Write-Ok ("Tải hoàn tất (" + $sizeMb + " MB): " + $destPath)
            return $destPath
        }
    }
    return $null
}

function Show-ManualTizenGuide {
    Write-Host ''
    Write-Host '  Hướng dẫn cài thủ công Tizen Studio Web CLI trên Windows (3 bước):' -ForegroundColor Yellow
    Write-Host '    1. Trên trang tải chính thức vừa mở, chọn tải "Tizen Studio with CLI installer (Windows 64-bit)".' -ForegroundColor White
    Write-Host '    2. Chạy file .exe vừa tải và cài đặt vào thư mục mặc định: C:\tizen-studio' -ForegroundColor White
    Write-Host '    3. Sau khi cài xong, quay lại cửa sổ này và nhấn Enter để tiếp tục' -ForegroundColor White
    Write-Host '       (hoặc nhập "s" rồi Enter để bỏ qua và test Local Mode ngay).' -ForegroundColor White
    Write-Host ''
    try {
        Start-Process $TizenDownloadPage -ErrorAction Stop | Out-Null
    } catch {
        Write-Info ("Mở đường dẫn thủ công: " + $TizenDownloadPage)
    }
}

Write-Banner 'YouTube Premium (Samsung Tizen TV) - Windows 1-Click Installer'
Write-Info ("Thư mục dự án : " + $RootDir)
Write-Info ("PowerShell    : " + $PSVersionTable.PSVersion.ToString())

# ========================================================================
# STEP 1: Node.js >= 18 & Git
# ========================================================================
Write-Step -Index 1 -Total 5 -Title 'Kiểm tra Node.js >= 18 và Git'

Refresh-SessionPath
$nodeInfo = Get-NodeInfo

if ($null -eq $nodeInfo -or $nodeInfo.Major -lt 18) {
    if ($null -eq $nodeInfo) {
        Write-Warn 'Chưa tìm thấy Node.js trên máy tính.'
    } else {
        Write-Warn ("Phiên bản Node.js hiện tại (" + $nodeInfo.Raw + ") thấp hơn mức yêu cầu (>= 18).")
    }

    $wingetCmd = Get-Command winget -ErrorAction SilentlyContinue
    if ($wingetCmd) {
        $ans = Read-Host '  Bạn có muốn tự động cài đặt Node.js LTS bằng winget không? [Y/n]'
        if ([string]::IsNullOrWhiteSpace($ans) -or $ans -match '^(y|yes)$') {
            Write-Info 'Đang cài đặt OpenJS.NodeJS.LTS qua winget...'
            & winget install -e --id OpenJS.NodeJS.LTS --accept-source-agreements --accept-package-agreements
            if ($LASTEXITCODE -ne 0) {
                Write-Warn ("winget trả về mã thoát " + $LASTEXITCODE + ". Đang kiểm tra lại PATH...")
            }
            Refresh-SessionPath
            $nodeInfo = Get-NodeInfo
        }
    } else {
        Write-Warn 'Không tìm thấy winget trên máy Windows này.'
    }

    if ($null -eq $nodeInfo -or $nodeInfo.Major -lt 18) {
        Write-Err 'Cần cài đặt Node.js >= 18 (LTS) để chạy dự án.'
        Write-Info 'Vui lòng tải bộ cài Node.js LTS tại: https://nodejs.org/'
        try {
            Start-Process 'https://nodejs.org/' -ErrorAction Stop | Out-Null
        } catch { }
        exit 1
    }
}

$npmVersion = ''
try {
    $npmOut = (& npm -v 2>$null)
    if ($npmOut) {
        $npmVersion = ($npmOut | Select-Object -First 1).ToString().Trim()
    }
} catch { }
Write-Ok ("Node.js " + $nodeInfo.Raw + " (npm " + $npmVersion + ") tại " + $nodeInfo.Path)

$gitCmd = Get-Command git -ErrorAction SilentlyContinue
if ($gitCmd) {
    $gitVer = (& git --version 2>$null | Select-Object -First 1)
    Write-Ok ("Git: " + $gitVer)
} else {
    Write-Warn 'Chưa cài Git (chỉ cần khi dùng git pull hoặc npm run ota:publish).'
    $wingetCmd = Get-Command winget -ErrorAction SilentlyContinue
    if ($wingetCmd) {
        $gitAns = Read-Host '  Bạn có muốn cài Git tự động qua winget ngay bây giờ không? [y/N]'
        if ($gitAns -match '^(y|yes)$') {
            & winget install -e --id Git.Git --accept-source-agreements --accept-package-agreements
            Refresh-SessionPath
            $gitCmd = Get-Command git -ErrorAction SilentlyContinue
            if ($gitCmd) {
                Write-Ok 'Đã cài đặt Git thành công.'
            }
        }
    }
}

# ========================================================================
# STEP 2: Tizen Studio CLI + Samsung Certificate Extension + TV Extensions
# ========================================================================
Write-Step -Index 2 -Total 5 -Title 'Kiểm tra Tizen Studio CLI & Samsung Certificate Extension'

$tizenDir = Find-TizenStudioDir

if ($SkipTizen) {
    Write-Warn 'Đã bật cờ -SkipTizen: bỏ qua bước cài đặt Tizen Studio & Samsung Certificate Extension.'
} else {
    if (-not $tizenDir) {
        Write-Warn 'Chưa tìm thấy Tizen Studio tại C:\tizen-studio, %USERPROFILE%\tizen-studio, D:\tizen-studio hoặc %LOCALAPPDATA%\tizen-studio.'
        Write-Host ''
        Write-Host '  Chọn cách cài đặt Tizen Studio CLI:' -ForegroundColor White
        Write-Host '    [1] Tự động tải & cài Tizen Studio Web CLI vào C:\tizen-studio (Khuyên dùng, ~356 MB)' -ForegroundColor Green
        Write-Host '    [2] Mở trang tải chính thức của Samsung để tự cài đặt thủ công' -ForegroundColor Cyan
        Write-Host '    [3] Bỏ qua bước này (chạy Test Local trên trình duyệt trước, cài Tizen sau)' -ForegroundColor Yellow
        $choice = Read-Host '  Nhập lựa chọn [1/2/3] (mặc định 1)'
        if ([string]::IsNullOrWhiteSpace($choice)) { $choice = '1' }

        if ($choice -eq '1') {
            $installerExe = Download-TizenInstaller -Urls $TizenInstallerUrls
            if ($installerExe) {
                Write-Info 'Đang cài đặt Tizen Studio Web CLI vào C:\tizen-studio (vui lòng chờ 2-5 phút)...'
                $installOk = $false
                try {
                    & $installerExe --accept-license 'C:\tizen-studio'
                    if ($LASTEXITCODE -eq 0) {
                        $installOk = $true
                    }
                } catch {
                    $installOk = $false
                }

                $tizenDir = Find-TizenStudioDir
                if (-not $installOk -or (-not $tizenDir)) {
                    Write-Warn 'Bộ cài CLI chưa hoàn tất tự động. Đang mở giao diện bộ cài để bạn hoàn tất...'
                    try {
                        Start-Process -FilePath $installerExe -Wait -ErrorAction Stop
                    } catch {
                        Write-Warn ("Không thể mở file cài đặt: " + $_.Exception.Message)
                    }
                    $tizenDir = Find-TizenStudioDir
                }
            }

            if (-not $tizenDir) {
                Write-Warn 'Không thể tải/cài tự động Tizen Studio lúc này. Chuyển sang hướng dẫn cài thủ công:'
                Show-ManualTizenGuide
                $manualAns = Read-Host '  Nhấn Enter sau khi cài xong vào C:\tizen-studio (hoặc nhập "s" để bỏ qua)'
                if ($manualAns -notmatch '^(s|skip)$') {
                    $tizenDir = Find-TizenStudioDir
                }
            }
        } elseif ($choice -eq '2') {
            Show-ManualTizenGuide
            $manualAns = Read-Host '  Nhấn Enter sau khi cài xong vào C:\tizen-studio (hoặc nhập "s" để bỏ qua)'
            if ($manualAns -notmatch '^(s|skip)$') {
                $tizenDir = Find-TizenStudioDir
            }
        } else {
            Write-Warn 'Đã bỏ qua cài Tizen Studio. Bạn vẫn có thể test YouTube Premium ở Local Mode ngay bây giờ!'
        }
    }

    if ($tizenDir) {
        $env:TIZEN_STUDIO_DIR = $tizenDir
        Write-Ok ("Tìm thấy Tizen Studio tại: " + $tizenDir)
        $installCertScript = Join-Path $RootDir 'scripts\install-tizen-cert.js'
        if (Test-Path $installCertScript) {
            Write-Info 'Đang kiểm tra & cài đặt Certificate Manager, Samsung Certificate Extension, TV Extensions và SDB...'
            & node $installCertScript
            if ($LASTEXITCODE -ne 0) {
                Write-Warn 'Một số gói Tizen chưa cài được qua CLI (bạn có thể bấm "Mở Package Manager" trên Control Center để cài bổ sung).'
            } else {
                Write-Ok 'Các công cụ Tizen CLI & Samsung Certificate Extension đã sẵn sàng.'
            }
        } else {
            Write-Warn 'Không tìm thấy scripts\install-tizen-cert.js — bỏ qua bước cài extension tự động.'
        }
    } else {
        Write-Warn 'Chưa có Tizen Studio — tính năng Build .wgt & Cài lên TV sẽ sẵn sàng ngay khi bạn cài Tizen Studio vào C:\tizen-studio.'
    }
}

# ========================================================================
# STEP 3: Project Dependencies
# ========================================================================
Write-Step -Index 3 -Total 5 -Title 'Cài đặt thư viện dự án (mods, service, standalone/service)'

if ($CertOnly) {
    Write-Info 'Đã bật cờ -CertOnly: bỏ qua bước cài đặt npm dependencies.'
} else {
    $depDirs = @(
        (Join-Path $RootDir 'mods'),
        (Join-Path $RootDir 'service'),
        (Join-Path $RootDir 'standalone\service')
    )

    foreach ($dir in $depDirs) {
        $pkgJson = Join-Path $dir 'package.json'
        if (-not (Test-Path $pkgJson)) {
            continue
        }
        $relName = $dir.Substring($RootDir.Length).TrimStart('\', '/')
        $nodeModules = Join-Path $dir 'node_modules'
        if (Test-Path $nodeModules) {
            Write-Ok ($relName + '\node_modules đã có sẵn.')
        } else {
            Write-Info ("Đang cài đặt thư viện trong " + $relName + "...")
            Push-Location $dir
            try {
                & npm install --no-audit --no-fund
                if ($LASTEXITCODE -ne 0) {
                    Write-Err ("npm install thất bại trong " + $relName + " (mã lỗi " + $LASTEXITCODE + ").")
                    exit 1
                }
                Write-Ok ("Đã cài xong thư viện cho " + $relName + ".")
            } finally {
                Pop-Location
            }
        }
    }
}

# ========================================================================
# STEP 4: Samsung Certificate Profile Check & Guided Setup
# ========================================================================
Write-Step -Index 4 -Total 5 -Title 'Kiểm tra Samsung Certificate Profile (ký ứng dụng TV)'

$profileCandidates = New-Object 'System.Collections.Generic.List[string]'
$profileCandidates.Add('C:\tizen-studio-data\profile\profiles.xml')
if (-not [string]::IsNullOrWhiteSpace($env:USERPROFILE)) {
    $profileCandidates.Add((Join-Path $env:USERPROFILE 'tizen-studio-data\profile\profiles.xml'))
}
foreach ($pXml in $profileCandidates) {
    if (Test-Path $pXml) {
        Write-Info ("Phát hiện file profiles.xml: " + $pXml)
    }
}

$certStatus = $null
$tizenEnvJs = Join-Path $RootDir 'scripts\lib\tizen-env.js'
if (Test-Path $tizenEnvJs) {
    try {
        $probeScript = "const e = require('./scripts/lib/tizen-env'); const p = e.resolveTizenPaths(); const s = e.getSecurityProfiles(); console.log(JSON.stringify({ certReady: s.certReady, activeProfile: s.activeProfile, profileCount: s.profiles.length, hasCertMgr: p.hasCertMgr, certMgrBin: p.certMgrBin, profilesXml: s.profilesXml, orphanedCount: s.orphanedCerts.length }));"
        Push-Location $RootDir
        try {
            $jsonLine = (& node -e $probeScript 2>$null | Select-Object -Last 1)
            if (-not [string]::IsNullOrWhiteSpace($jsonLine)) {
                $certStatus = $jsonLine | ConvertFrom-Json
            }
        } finally {
            Pop-Location
        }
    } catch {
        $certStatus = $null
    }
}

if ($null -ne $certStatus -and $certStatus.certReady) {
    Write-Ok ("Samsung Certificate Profile '" + $certStatus.activeProfile + "' đã đầy đủ Author + Distributor Certificate!")
} else {
    Write-Warn 'Chưa phát hiện Samsung Certificate Profile hoàn chỉnh (cần cả author.p12 và distributor.p12 có DUID TV).'
    Write-Host ''
    Write-Host '  Hướng dẫn 4 bước tạo Samsung Certificate Profile:' -ForegroundColor Yellow
    Write-Host '    1. Mở Certificate Manager → bấm dấu (+) → chọn "Samsung" (KHÔNG chọn Tizen).' -ForegroundColor White
    Write-Host '    2. Chọn loại thiết bị "TV" → đặt tên Profile (ví dụ: TV01).' -ForegroundColor White
    Write-Host '    3. Bước Author Certificate: đăng nhập bằng tài khoản Samsung miễn phí của bạn.' -ForegroundColor White
    Write-Host '    4. Bước Distributor Certificate: dán DUID của TV Samsung (lấy nhanh 1 click' -ForegroundColor White
    Write-Host '       trong Control Center ở bước 5) → hoàn tất.' -ForegroundColor White
    Write-Host ''
    Write-Info 'Lưu ý bảo mật: Không chia sẻ hay đưa các file chứng chỉ (*.p12, *.pri) lên Git.'

    if ($null -ne $certStatus -and $certStatus.hasCertMgr) {
        $openCertAns = Read-Host '  Bạn có muốn mở Certificate Manager ngay bây giờ không? [y/N]'
        if ($openCertAns -match '^(y|yes)$') {
            Push-Location $RootDir
            try {
                $openOut = (& node -e "const r = require('./scripts/lib/tizen-env').openCertManager(); console.log(r.ok ? 'OK:' + r.path : 'ERR:' + r.error);" 2>$null)
                Write-Info ("Certificate Manager: " + ($openOut -join ' '))
            } finally {
                Pop-Location
            }
        }
    } elseif ($tizenDir) {
        Write-Info 'Mẹo: Nếu chưa có Certificate Manager, hãy mở Control Center → bấm "Cài Samsung Cert Ext" hoặc "Mở Package Manager".'
    }
}

# ========================================================================
# STEP 5: Build Local Test Bundle & Launch Control Center
# ========================================================================
Write-Step -Index 5 -Total 5 -Title 'Build gói test cục bộ & Khởi động Control Center'

if (-not $SkipBuild -and (-not $CertOnly)) {
    $buildJs = Join-Path $RootDir 'scripts\build.js'
    if (Test-Path $buildJs) {
        Write-Info 'Đang build mods/ (dist/userScript.js + ota/userScript.js)...'
        & node $buildJs --mods-only
        if ($LASTEXITCODE -ne 0) {
            Write-Err 'Build mods thất bại. Vui lòng kiểm tra thông báo lỗi phía trên.'
            exit 1
        }
        Write-Ok 'Build mods thành công.'
    } else {
        Write-Info 'Đang build mods/ trực tiếp qua npm run build...'
        Push-Location (Join-Path $RootDir 'mods')
        try {
            & npm run build
            if ($LASTEXITCODE -ne 0) {
                Write-Err 'Build mods thất bại.'
                exit 1
            }
            Write-Ok 'Build mods thành công.'
        } finally {
            Pop-Location
        }
    }

    $standaloneDist = Join-Path $RootDir 'standalone\service\dist\index.js'
    if (-not (Test-Path $standaloneDist)) {
        $dialDist = Join-Path $RootDir 'dist\service.js'
        if (-not (Test-Path $dialDist)) {
            Write-Info 'Chưa thấy dist\service.js — đang build service/ (DIAL fallback)...'
            Push-Location (Join-Path $RootDir 'service')
            try {
                & npx rollup -c rollup.config.js
                if ($LASTEXITCODE -ne 0) {
                    Write-Err 'Build service/ (DIAL fallback) thất bại.'
                    exit 1
                }
                Write-Ok 'Đã build dist\service.js thành công.'
            } finally {
                Pop-Location
            }
        }

        Write-Info 'Chưa thấy standalone\service\dist\index.js — đang build proxy service cục bộ...'
        Push-Location (Join-Path $RootDir 'standalone\service')
        try {
            & npm run build
            if ($LASTEXITCODE -ne 0) {
                Write-Err 'Build standalone/service thất bại.'
                exit 1
            }
            Write-Ok 'Đã build standalone\service\dist\index.js sẵn sàng cho Local Test!'
        } finally {
            Pop-Location
        }
    } else {
        Write-Ok 'standalone\service\dist\index.js đã sẵn sàng cho Local Test.'
    }
} else {
    Write-Info 'Bỏ qua bước build cục bộ theo tùy chọn đã chọn.'
}

Write-Banner 'Hoàn tất thiết lập Windows!'
Write-Ok 'Lần sau chỉ cần nhấn đúp vào start-windows.bat để mở Control Center.'
Write-Info 'Địa chỉ Control Center : http://127.0.0.1:8188'
Write-Info 'Địa chỉ Test nhanh web : http://127.0.0.1:8100/tv (sau khi bật Local Proxy trong Control Center)'

if (-not $NoLaunch) {
    $serverJs = Join-Path $RootDir 'dashboard\server.js'
    if (Test-Path $serverJs) {
        Write-Host ''
        Write-Host '  Đang khởi động Local Control Center (nhấn Ctrl+C để dừng)...' -ForegroundColor Green
        & node $serverJs
        exit $LASTEXITCODE
    } else {
        Write-Err ("Không tìm thấy " + $serverJs)
        exit 1
    }
}
