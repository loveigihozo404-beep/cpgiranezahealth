$ErrorActionPreference = 'Stop'

$php = 'C:\xampp\php\php.exe'
$testDatabase = 'cpgh_test_20261116_1005'
$productionDatabase = 'giranezahealth'
$variables = @(
  'CPGH_ENV',
  'CPGH_DB_HOST',
  'CPGH_DB_PORT',
  'CPGH_DB_NAME',
  'CPGH_DB_USER',
  'CPGH_DB_PASSWORD',
  'CPGH_SMTP_HOST',
  'CPGH_SMTP_PORT',
  'CPGH_SMTP_TLS',
  'CPGH_SMTP_USER',
  'CPGH_SMTP_PASSWORD',
  'CPGH_MAIL_FROM',
  'CPGH_EMAIL_OUTBOX_KEY',
  'CPGH_EMAIL_WORKER_ENABLED',
  'CPGH_GOOGLE_CLIENT_ID',
  'CPGH_PRIVATE_STORAGE'
)
$previous = @{}

if (-not (Test-Path -LiteralPath $php)) {
  throw 'XAMPP PHP was not found. The test email worker was not started.'
}
if ($testDatabase -ieq $productionDatabase) {
  throw 'The configured test database must not be the production database.'
}

foreach ($name in $variables) {
  $previous[$name] = [Environment]::GetEnvironmentVariable($name, 'Process')
}

try {
  $env:CPGH_ENV = 'test'
  $env:CPGH_DB_HOST = '127.0.0.1'
  $env:CPGH_DB_PORT = '3306'
  $env:CPGH_DB_NAME = $testDatabase
  $env:CPGH_DB_USER = 'root'
  $env:CPGH_DB_PASSWORD = ''
  $env:CPGH_SMTP_HOST = '127.0.0.1'
  $env:CPGH_SMTP_PORT = '2525'
  $env:CPGH_SMTP_TLS = 'none'
  $env:CPGH_SMTP_USER = ''
  $env:CPGH_SMTP_PASSWORD = ''
  $env:CPGH_MAIL_FROM = 'test-sender@example.invalid'
  $env:CPGH_EMAIL_OUTBOX_KEY = [Convert]::ToBase64String([byte[]](0..31))
  $env:CPGH_EMAIL_WORKER_ENABLED = '1'
  $env:CPGH_GOOGLE_CLIENT_ID = ''
  $env:CPGH_PRIVATE_STORAGE = ''

  Push-Location $PSScriptRoot
  try {
    $preflightSource = 'require "config.php"; try { $database = appDatabase()->query("SELECT DATABASE()")->fetchColumn(); if ($database !== "cpgh_test_20261116_1005") { exit(2); } } catch (Throwable $error) { fwrite(STDERR, "Isolated database preflight failed. Check local MySQL and the test database." . PHP_EOL); exit(1); }'
    $encodedPreflightSource = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($preflightSource))
    & $php -r "eval(base64_decode('$encodedPreflightSource'));"
    if ($LASTEXITCODE -ne 0) {
      throw 'The isolated database preflight failed. The email worker was not started.'
    }

    Write-Host 'Starting the isolated test email worker. It sends only to 127.0.0.1:2525.'
    & $php 'email-worker.php'
    if ($LASTEXITCODE -ne 0) {
      throw "The isolated test email worker exited with code $LASTEXITCODE."
    }
  } finally {
    Pop-Location
  }
} finally {
  foreach ($name in $variables) {
    [Environment]::SetEnvironmentVariable($name, $previous[$name], 'Process')
  }
}
