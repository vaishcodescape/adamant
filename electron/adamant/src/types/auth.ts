export type DataSource = 'live' | 'demo'

export interface AuthUser {
  id: string
  username: string
  email?: string
  /** How this person signed in: `github` through the API, or the local demo. */
  provider: 'github' | 'google' | 'demo'
}

export type AuthState =
  | { status: 'loading' }
  | { status: 'unauthenticated'; error?: string; apiUrl?: string }
  | { status: 'pending'; userCode: string; verificationUrl: string }
  | { status: 'authenticated'; user: AuthUser; source: DataSource; apiUrl?: string }
