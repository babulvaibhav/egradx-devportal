import { rolePermissions, type Access, type RoleGrants } from '@babulvaibhav/egradx-client'

/*
 * Offering only what the server will allow (docs/auth/access-control.md): a person gives out only permissions they
 * hold, assigns only roles within theirs, and changes only people whose role is within theirs. A platform session is
 * exempt. `useAccess()` (@babulvaibhav/egradx-react) decides from the session; these word the reasons. The server stays
 * the authority.
 */

/** Why an option is greyed out: it involves permissions the signed-in person does not hold. */
export function notHeldReason(missing: readonly string[]): string {
  if (missing.length === 0) return "Needs permissions you don't have"
  // Kept short: a menu or picker line, not a report.
  const named = missing.length > 3 ? `${missing.slice(0, 2).join(', ')} and ${missing.length - 2} more` : missing.join(', ')
  return `Needs permissions you don't have: ${named}`
}

/** Why a role can't be assigned, changed, or used on someone, or null when it can. */
export function roleRefusal(access: Access, role: RoleGrants | null | undefined): string | null {
  return access.withinRole(role) ? null : notHeldReason(access.missing(rolePermissions(role)))
}
