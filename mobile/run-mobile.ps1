param(
    [switch]$SkipBuild,
    [string]$ServerUrl = ''
)

$ErrorActionPreference = 'Stop'
$ServerUrl = $ServerUrl.Trim().TrimEnd('/')

# A custom server already owns its backend. Leave local services untouched.
if ($ServerUrl -and $ServerUrl -notmatch '^http://(10\.0\.2\.2|127\.0\.0\.1|localhost):5000$') {
    & "$PSScriptRoot\start-android.ps1" -ServerUrl $ServerUrl -SkipBuild:$SkipBuild
} else {
    $options = @('--mobile')
    if ($SkipBuild) { $options += '--skip-build' }
    & "$PSScriptRoot\..\run.cmd" @options
}
exit $LASTEXITCODE
