param(
    [switch]$SkipBuild,
    [string]$ServerUrl = 'http://10.0.2.2:5000'
)

$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot

if (-not $env:ANDROID_HOME) {
    $env:ANDROID_HOME = "$env:LOCALAPPDATA\Android\Sdk"
}

$jbr = "$env:ProgramFiles\Android\Android Studio\jbr"
if (Test-Path "$jbr\bin\java.exe") {
    $env:JAVA_HOME = $jbr
}

$adb = "$env:ANDROID_HOME\platform-tools\adb.exe"
$emulator = "$env:ANDROID_HOME\emulator\emulator.exe"
$avd = 'Medium_Phone_API_37.0'

foreach ($file in @($adb, $emulator, "$env:JAVA_HOME\bin\java.exe")) {
    if (-not (Test-Path -LiteralPath $file)) {
        throw "Thiếu công cụ bắt buộc: $file"
    }
}

function Find-SportyEmulator {
    $devices = & $adb devices
    foreach ($line in $devices) {
        if ($line -match '^(emulator-\d+)\s+device') {
            $serial = $Matches[1]
            $name = & $adb -s $serial shell getprop ro.boot.qemu.avd_name
            if ("$name".Trim() -eq $avd) {
                return $serial
            }
        }
    }
    return $null
}

Write-Host "[SPORTY Mobile 2.0] Kiểm tra ADB và máy ảo $avd..."
& $adb start-server | Out-Null

$target = Find-SportyEmulator
if (-not $target) {
    $availableAvds = & $emulator -list-avds
    if ($avd -notin $availableAvds) {
        throw "Không tìm thấy máy ảo AVD '$avd' trong Android Studio Emulator."
    }
    Write-Host "[SPORTY Mobile 2.0] Đang khởi động máy ảo $avd..."
    Start-Process -FilePath $emulator -ArgumentList '-avd', $avd
}

$deadline = (Get-Date).AddMinutes(5)
do {
    $target = Find-SportyEmulator
    if ($target) {
        $booted = ("$(& $adb -s $target shell getprop sys.boot_completed)").Trim()
        if ($booted -eq '1') { break }
    }
    if ((Get-Date) -gt $deadline) {
        throw "Quá thời gian chờ máy ảo $avd khởi động."
    }
    Start-Sleep -Seconds 3
} while ($true)

Write-Host "[SPORTY Mobile 2.0] Máy ảo sẵn sàng: $avd ($target)"

$probeHost = $ServerUrl.TrimEnd('/') -replace '^http://10\.0\.2\.2:', 'http://127.0.0.1:'
try {
    $fields = Invoke-RestMethod -Uri "$probeHost/api/fields" -TimeoutSec 8
    if ($fields.success -ne $true) { throw 'API không trả về danh sách sân.' }
    Write-Host "[SPORTY Mobile 2.0] Đã kết nối API Gateway ($probeHost)."
} catch {
    throw "Không đọc được danh sách sân từ $probeHost/api/fields. $($_.Exception.Message)"
}

if (-not $SkipBuild) {
    Write-Host "[SPORTY Mobile 2.0] Đang biên dịch APK..."
    $gradleArgs = @(':app:assembleDebug', '--no-daemon')
    if ($ServerUrl) {
        $gradleArgs += "-PsportyUrl=$ServerUrl"
    }
    & .\gradlew.bat @gradleArgs
    if ($LASTEXITCODE -ne 0) {
        throw "Biên dịch Gradle thất bại (mã $LASTEXITCODE)."
    }
}

$apkPath = Join-Path $PSScriptRoot 'app\build\outputs\apk\debug\app-debug.apk'
if (-not (Test-Path -LiteralPath $apkPath)) {
    throw "Không tìm thấy tệp APK tại: $apkPath"
}

Write-Host "[SPORTY Mobile 2.0] Đang cài đặt APK lên $target..."
& $adb -s $target install -r $apkPath
if ($LASTEXITCODE -ne 0) {
    throw "Cài đặt APK thất bại (mã $LASTEXITCODE)."
}

& $adb -s $target shell input keyevent KEYCODE_WAKEUP
& $adb -s $target shell am start -W -n vn.sporty.mobile/vn.sporty.MainActivity
exit $LASTEXITCODE
