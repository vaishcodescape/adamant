export function computeInitials(userName: string, email: string): string {
  // An email's name is the part before the @; its domain says nothing about the person.
  const source = userName.trim().length > 0 ? userName.trim() : (email.trim().split('@')[0] ?? '')
  if (source.length === 0) return '?'
  const parts = source.split(/[\s._-]+/).filter((part) => part.length > 0)
  const first = parts[0]
  const last = parts[parts.length - 1]
  if (first === undefined || last === undefined) return source.slice(0, 1).toUpperCase()
  if (parts.length === 1) return first.slice(0, 2).toUpperCase()
  return (first.slice(0, 1) + last.slice(0, 1)).toUpperCase()
}
