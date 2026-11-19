$ErrorActionPreference = 'Stop'

# This is the normal development entry point. It uses port 4001, the existing
# giranezahealth database, and the configured Brevo SMTP outbox worker.
& (Join-Path $PSScriptRoot 'start-api-brevo.ps1')
