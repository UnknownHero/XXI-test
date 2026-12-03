export interface Job {
  id: string
  clinic: string
  text: string
  route: string | null
  status: 'registered' | 'queued'
  attempts: number
  analysisAttempts: number
  analysisNumber: number
  leaseToken: string
}
