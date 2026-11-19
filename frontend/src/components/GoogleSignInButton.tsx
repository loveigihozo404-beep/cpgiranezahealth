import { useEffect, useRef, useState } from 'react'

type GoogleCredentialResponse = { credential?: string }
type GoogleIdentity = {
  accounts: {
    id: {
      initialize: (options: { client_id: string; callback: (response: GoogleCredentialResponse) => void }) => void
      renderButton: (parent: HTMLElement, options: Record<string, string | number>) => void
    }
  }
}

declare global {
  interface Window {
    google?: GoogleIdentity
  }
}

type GoogleSignInButtonProps = {
  clientId: string
  disabled?: boolean
  onCredential: (credential: string) => void
  onError: (message: string) => void
}

const SCRIPT_URL = 'https://accounts.google.com/gsi/client'

export default function GoogleSignInButton({ clientId, disabled = false, onCredential, onError }: GoogleSignInButtonProps) {
  const buttonRef = useRef<HTMLDivElement>(null)
  const credentialHandler = useRef(onCredential)
  const errorHandler = useRef(onError)
  const [scriptFailed, setScriptFailed] = useState(false)

  credentialHandler.current = onCredential
  errorHandler.current = onError

  useEffect(() => {
    if (!clientId || disabled) return
    let active = true
    let script = document.querySelector<HTMLScriptElement>(`script[src="${SCRIPT_URL}"]`)

    const renderGoogleButton = () => {
      const google = window.google
      const container = buttonRef.current
      if (!active || !google || !container) return
      google.accounts.id.initialize({
        client_id: clientId,
        callback: response => {
          if (!response.credential) {
            errorHandler.current('Google did not return an account credential. Please try again.')
            return
          }
          credentialHandler.current(response.credential)
        },
      })
      container.replaceChildren()
      google.accounts.id.renderButton(container, {
        theme: 'outline',
        size: 'large',
        text: 'continue_with',
        shape: 'rectangular',
        width: Math.min(380, Math.max(220, Math.floor(container.getBoundingClientRect().width))),
      })
    }

    const handleLoad = () => renderGoogleButton()
    const handleError = () => {
      if (active) setScriptFailed(true)
    }

    if (window.google) {
      renderGoogleButton()
    } else {
      if (!script) {
        script = document.createElement('script')
        script.src = SCRIPT_URL
        script.async = true
        script.defer = true
        document.head.appendChild(script)
      }
      script.addEventListener('load', handleLoad)
      script.addEventListener('error', handleError)
    }

    return () => {
      active = false
      script?.removeEventListener('load', handleLoad)
      script?.removeEventListener('error', handleError)
    }
  }, [clientId, disabled])

  if (!clientId) {
    return (
      <div className="google-signin-unavailable">
        <button type="button" className="google-signin-placeholder" disabled>
          <GoogleMark />
          <span>Continue with Google</span>
        </button>
        <small>Google sign-in needs a Web Client ID. Configure VITE_GOOGLE_CLIENT_ID and CPGH_GOOGLE_CLIENT_ID.</small>
      </div>
    )
  }

  if (scriptFailed) {
    return <p className="error-text" role="status">Google sign-in could not load. Check your connection and try again.</p>
  }

  return <div ref={buttonRef} className="google-signin-button" aria-label="Continue with Google" />
}

function GoogleMark() {
  return (
    <svg aria-hidden="true" viewBox="0 0 48 48" width="18" height="18">
      <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5Z" transform="translate(0 5)" />
      <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.73 7.18l7.64 5.93c4.46-4.13 7.13-10.2 7.13-17.58Z" transform="translate(0 -1)" />
      <path fill="#FBBC05" d="M10.53 28.59a14.4 14.4 0 0 1 0-9.18l-7.98-6.19a23.9 23.9 0 0 0 0 21.56l7.98-6.19Z" transform="translate(0 0)" />
      <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.9-5.87l-7.64-5.93c-2.13 1.43-4.86 2.27-8.26 2.27-6.26 0-11.57-4.22-13.46-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48Z" transform="translate(0 -5)" />
    </svg>
  )
}
