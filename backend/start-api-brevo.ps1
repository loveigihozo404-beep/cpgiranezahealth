$ErrorActionPreference = 'Stop'

$php = 'C:\xampp\php\php.exe'
$database = 'giranezahealth'
$port = 4001
$smtpUser = 'bb39ad001@smtp-brevo.com'
$mailFrom = 'loveigihozo404@gmail.com'
$projectDirectory = [IO.DirectoryInfo]$PSScriptRoot
$xamppRoot = $projectDirectory.Parent.Parent.Parent.FullName
$privateStorage = Join-Path $xamppRoot 'private\cpgiranezahealth'
$runtimeDirectory = Join-Path ([IO.Path]::GetTempPath()) 'cpgh-php-api'
$uploadTemp = Join-Path $runtimeDirectory 'uploads'
$phpErrorLog = Join-Path $runtimeDirectory 'php-errors.log'
$workerStdout = Join-Path $runtimeDirectory 'email-worker.stdout.log'
$workerStderr = Join-Path $runtimeDirectory 'email-worker.stderr.log'
$outboxKeyPath = Join-Path $PSScriptRoot '.brevo-outbox-key.dpapi'
$environmentNames = @(
  'CPGH_ENV', 'CPGH_DB_HOST', 'CPGH_DB_PORT', 'CPGH_DB_NAME', 'CPGH_PRIVATE_STORAGE',
  'CPGH_SMTP_HOST', 'CPGH_SMTP_PORT', 'CPGH_SMTP_TLS', 'CPGH_SMTP_USER',
  'CPGH_SMTP_PASSWORD', 'CPGH_SMTP_TIMEOUT_SECONDS', 'CPGH_MAIL_FROM',
  'CPGH_EMAIL_OUTBOX_KEY', 'CPGH_EMAIL_WORKER_ENABLED'
)
$previousEnvironment = @{}
$smtpSecureString = $null
$smtpPasswordPointer = [IntPtr]::Zero
$outboxKeyPointer = [IntPtr]::Zero
$workerProcess = $null
$locationPushed = $false

function Get-VerifiedPort4001ApiProcesses {
  $listeners = @(Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue)
  foreach ($listener in $listeners) {
    $processInfo = Get-CimInstance Win32_Process -Filter "ProcessId=$($listener.OwningProcess)" -ErrorAction Stop
    if (-not $processInfo -or $processInfo.ExecutablePath -ine $php) {
      throw 'Port 4001 is occupied by a process that is not the verified XAMPP PHP API. It was left running.'
    }

    $commandLine = [string]$processInfo.CommandLine
    if ($commandLine -notmatch '(?i)-S\s+127\.0\.0\.1:4001\s+router\.php') {
      throw 'Port 4001 is occupied by PHP with an unrecognized command line. It was left running.'
    }

    $parentInfo = Get-CimInstance Win32_Process -Filter "ProcessId=$($processInfo.ParentProcessId)" -ErrorAction Stop
    if (-not $parentInfo -or [string]$parentInfo.CommandLine -notmatch '(?i)start-api-(local-4001|brevo)\.ps1') {
      throw 'Port 4001 is occupied by a PHP process whose launcher cannot be verified. It was left running.'
    }

    [pscustomobject]@{ ProcessId = [int]$processInfo.ProcessId; ParentId = [int]$processInfo.ParentProcessId }
  }
}

function Get-PersistentOutboxKey {
  if (Test-Path -LiteralPath $outboxKeyPath) {
    $protectedKey = [IO.File]::ReadAllText($outboxKeyPath, [Text.Encoding]::ASCII).Trim()
    if ([string]::IsNullOrWhiteSpace($protectedKey)) {
      throw 'The protected outbox-key file is empty. It was not replaced to avoid losing access to queued messages.'
    }
    try {
      return ConvertTo-SecureString -String $protectedKey
    } catch {
      throw 'The protected outbox-key file cannot be decrypted for this Windows user. Do not replace it while queued messages may exist.'
    }
  }

  $randomKey = New-Object byte[] 32
  $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
  try { $rng.GetBytes($randomKey) } finally { $rng.Dispose() }
  $plainKey = [Convert]::ToBase64String($randomKey)
  [Array]::Clear($randomKey, 0, $randomKey.Length)
  $secureKey = ConvertTo-SecureString -String $plainKey -AsPlainText -Force
  $protectedKey = ConvertFrom-SecureString -SecureString $secureKey
  [IO.File]::WriteAllText($outboxKeyPath, $protectedKey, [Text.Encoding]::ASCII)
  $plainKey = $null
  return $secureKey
}

if (-not (Test-Path -LiteralPath $php)) {
  throw "XAMPP PHP was not found at $php."
}

foreach ($name in $environmentNames) {
  $previousEnvironment[$name] = [Environment]::GetEnvironmentVariable($name, 'Process')
}

try {
  $smtpUserInput = Read-Host "Enter the SMTP login shown in Brevo (press Enter to keep $smtpUser)"
  if (-not [string]::IsNullOrWhiteSpace($smtpUserInput)) {
    $smtpUser = $smtpUserInput.Trim()
  }
  if ([string]::IsNullOrWhiteSpace($smtpUser) -or $smtpUser -match '[\r\n\s<>]') {
    throw 'The Brevo SMTP login is invalid. No server was changed.'
  }

  $smtpSecureString = Read-Host 'Enter the Brevo SMTP key (input is hidden)' -AsSecureString
  if ($null -eq $smtpSecureString -or $smtpSecureString.Length -eq 0) {
    throw 'A Brevo SMTP key is required. No server was changed.'
  }

  $smtpPasswordPointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($smtpSecureString)
  $smtpPassword = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($smtpPasswordPointer).Trim()
  if ([string]::IsNullOrWhiteSpace($smtpPassword)) {
    throw 'A Brevo SMTP key is required. No server was changed.'
  }
  $env:CPGH_SMTP_HOST = 'smtp-relay.brevo.com'
  $env:CPGH_SMTP_PORT = '587'
  $env:CPGH_SMTP_TLS = 'starttls'
  $env:CPGH_SMTP_USER = $smtpUser
  $env:CPGH_SMTP_PASSWORD = $smtpPassword
  $env:CPGH_SMTP_TIMEOUT_SECONDS = '15'
  $env:CPGH_MAIL_FROM = $mailFrom
  $env:CPGH_EMAIL_OUTBOX_KEY = ''
  $env:CPGH_EMAIL_WORKER_ENABLED = '1'
  $env:CPGH_ENV = 'development'
  $env:CPGH_DB_HOST = '127.0.0.1'
  $env:CPGH_DB_PORT = '3306'
  $env:CPGH_DB_NAME = $database
  $env:CPGH_PRIVATE_STORAGE = $privateStorage

  $secureOutboxKey = Get-PersistentOutboxKey
  try {
    $outboxKeyPointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secureOutboxKey)
    $env:CPGH_EMAIL_OUTBOX_KEY = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($outboxKeyPointer)
  } finally {
    if ($outboxKeyPointer -ne [IntPtr]::Zero) {
      [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($outboxKeyPointer)
      $outboxKeyPointer = [IntPtr]::Zero
    }
    $secureOutboxKey.Dispose()
  }

  New-Item -ItemType Directory -Path $uploadTemp -Force | Out-Null
  New-Item -ItemType Directory -Path $privateStorage -Force | Out-Null
  $probeSource = '$directory = ini_get("upload_tmp_dir"); $private = getenv("CPGH_PRIVATE_STORAGE"); foreach ([$directory, $private] as $target) { if (!is_string($target) || !is_dir($target) || !is_writable($target)) { fwrite(STDERR, "PHP cannot write to a configured upload or private storage directory." . PHP_EOL); exit(1); } $file = tempnam($target, "cpgh"); $realFile = is_string($file) ? realpath($file) : false; $expectedDirectory = strtolower(str_replace("\\", "/", realpath($target))); $actualDirectory = is_string($realFile) ? strtolower(str_replace("\\", "/", dirname($realFile))) : ""; if (!is_string($file) || $actualDirectory !== $expectedDirectory || file_put_contents($file, "storage-probe") === false || file_get_contents($file) !== "storage-probe" || !unlink($file)) { if (is_string($file) && is_file($file)) { unlink($file); } fwrite(STDERR, "PHP could not create and verify a file in configured storage." . PHP_EOL); exit(1); } } if (file_put_contents(ini_get("error_log"), "", FILE_APPEND | LOCK_EX) === false) { fwrite(STDERR, "PHP cannot write to the configured error log." . PHP_EOL); exit(1); } echo "PHP upload temporary directory, private storage, and error log are writable." . PHP_EOL;'
  $encodedProbeSource = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($probeSource))
  & $php -d "upload_tmp_dir=$uploadTemp" -d display_errors=0 -d display_startup_errors=0 -d html_errors=0 -d log_errors=1 -d "error_log=$phpErrorLog" -r "eval(base64_decode('$encodedProbeSource'));"
  if ($LASTEXITCODE -ne 0) { throw 'PHP could not verify its upload temporary directory and error log. The API was not changed.' }

  Push-Location $PSScriptRoot
  $locationPushed = $true
  $preflightSource = 'require "config.php"; require "security.php"; try { $database=appDatabase()->query("SELECT DATABASE()")->fetchColumn(); if ($database!=="giranezahealth") { fwrite(STDERR,"Unexpected local database selected.".PHP_EOL); exit(2); } if (realpath(appConfig()["private_storage"])!==realpath(getenv("CPGH_PRIVATE_STORAGE"))) { fwrite(STDERR,"Private storage configuration does not match the verified directory.".PHP_EOL); exit(5); } if (apiMailConfigurationError()!==null) { fwrite(STDERR,"Brevo SMTP configuration is incomplete.".PHP_EOL); exit(3); } if (apiEmailOutboxConfigurationError()!==null) { fwrite(STDERR,"Persistent outbox-key configuration is invalid.".PHP_EOL); exit(4); } echo "Database, private storage, SMTP configuration, and persistent outbox key preflight passed.".PHP_EOL; } catch (Throwable $error) { fwrite(STDERR,"Local API preflight failed. Check MySQL and the local backend configuration.".PHP_EOL); exit(1); }'
  $encodedPreflightSource = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($preflightSource))
  & $php -r "eval(base64_decode('$encodedPreflightSource'));"
  if ($LASTEXITCODE -ne 0) { throw 'Local database or mail configuration preflight failed. The existing API was left running.' }

  $existingApiProcesses = @(Get-VerifiedPort4001ApiProcesses)
  $runningWorkers = @(Get-CimInstance Win32_Process -Filter "Name='php.exe'" -ErrorAction Stop | Where-Object { $_.CommandLine -match '(?i)email-worker\.php' })
  $verifiedOldWorkerIds = @()
  if ($runningWorkers.Count -gt 0) {
    if ($existingApiProcesses.Count -eq 0) {
      throw 'An email worker is already running without a verified API launcher. It was left untouched.'
    }
    $expectedParentIds = @($existingApiProcesses | ForEach-Object { $_.ParentId } | Select-Object -Unique)
    foreach ($worker in $runningWorkers) {
      $workerParent = Get-CimInstance Win32_Process -Filter "ProcessId=$($worker.ParentProcessId)" -ErrorAction Stop
      if ($worker.ExecutablePath -ine $php -or [string]$worker.CommandLine -notmatch '(?i)email-worker\.php' -or $worker.ParentProcessId -notin $expectedParentIds -or -not $workerParent -or [string]$workerParent.CommandLine -notmatch '(?i)start-api-(local-4001|brevo)\.ps1') {
        throw 'An email-worker.php process could not be tied to the verified port 4001 launcher. It was left untouched.'
      }
      $verifiedOldWorkerIds += [int]$worker.ProcessId
    }
  }

  foreach ($apiProcess in $existingApiProcesses) {
    Write-Host "Restarting the verified existing local API process $($apiProcess.ProcessId) on port 4001."
    Stop-Process -Id $apiProcess.ProcessId -ErrorAction Stop
  }
  $waitUntil = (Get-Date).AddSeconds(15)
  do {
    $activeOldWorkers = @()
    foreach ($oldWorkerId in $verifiedOldWorkerIds) {
      if (Get-CimInstance Win32_Process -Filter "ProcessId=$oldWorkerId" -ErrorAction SilentlyContinue) {
        $activeOldWorkers += $oldWorkerId
      }
    }
    $portStillListening = @(Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue).Count -gt 0
    if (-not $portStillListening -and $activeOldWorkers.Count -eq 0) { break }
    Start-Sleep -Milliseconds 250
  } while ((Get-Date) -lt $waitUntil)
  if (@(Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue).Count -gt 0 -or $activeOldWorkers.Count -gt 0) {
    throw 'The verified previous API did not release port 4001. No second API was started.'
  }

  $workerProcess = Start-Process -FilePath $php -ArgumentList @('email-worker.php') -WorkingDirectory $PSScriptRoot -WindowStyle Hidden -PassThru -RedirectStandardOutput $workerStdout -RedirectStandardError $workerStderr
  Start-Sleep -Seconds 2
  if ($workerProcess.HasExited) {
    $workerProcess = $null
    throw 'The email worker stopped during startup. The sanitized worker logs are in the local temporary runtime directory.'
  }

  Write-Host 'Brevo SMTP configuration is active; the key is held only in this launcher process and its child processes.'
  Write-Host "Verified sender: $mailFrom"
  Write-Host "Normal database: $database"
  Write-Host 'API health: http://127.0.0.1:4001/api/health'
  Write-Host 'Email worker: running in the background with the same outbox key.'
  Write-Host 'Keep this window open. Press Ctrl+C to stop the API and its worker.'

  $phpArguments = @(
    '-d', "upload_tmp_dir=$uploadTemp",
    '-d', 'display_errors=0',
    '-d', 'display_startup_errors=0',
    '-d', 'html_errors=0',
    '-d', 'log_errors=1',
    '-d', "error_log=$phpErrorLog",
    '-d', 'upload_max_filesize=100M',
    '-d', 'post_max_size=105M',
    '-d', 'max_execution_time=300',
    '-d', 'max_input_time=300',
    '-S', "127.0.0.1:$port", 'router.php'
  )
  & $php @phpArguments
  if ($LASTEXITCODE -ne 0) { throw "The local API exited with code $LASTEXITCODE." }
} finally {
  if ($workerProcess -and -not $workerProcess.HasExited) {
    Stop-Process -Id $workerProcess.Id -ErrorAction SilentlyContinue
  }
  if ($locationPushed) { Pop-Location }
  foreach ($name in $environmentNames) {
    [Environment]::SetEnvironmentVariable($name, $previousEnvironment[$name], 'Process')
  }
  if ($smtpPasswordPointer -ne [IntPtr]::Zero) {
    [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($smtpPasswordPointer)
  }
  if ($smtpSecureString) { $smtpSecureString.Dispose() }
  $smtpPassword = $null
}
