import type { OrganizationSecurity } from '@babulvaibhav/egradx-client'
import { useAction, useOrganizationSecurity } from '@babulvaibhav/egradx-react'
import { toast } from 'sonner'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { ErrorState } from '@/components/feedback/States'
import { errorMessage } from '@/lib/errors'

/**
 * The organization's sign-in rules (egradx.security.manage), on @babulvaibhav/egradx-react's useOrganizationSecurity:
 * requiring two-factor sign-in of every member, and whether codes by SMS and WhatsApp count. Saved on each change.
 */
export function SignInRulesCard() {
  const security = useOrganizationSecurity()
  const save = useAction(async (patch: Partial<OrganizationSecurity>) => {
    try {
      await security.update(patch)
      toast.success('Sign-in rules saved')
    } catch (error) {
      toast.error('Could not save the sign-in rules', { description: errorMessage(error) })
      throw error
    }
  })
  const data = security.data

  return (
    <Card>
      <CardHeader>
        <CardTitle>Sign-in rules</CardTitle>
        <CardDescription>How members of this organization sign in.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {security.loading ? (
          <Skeleton className="h-16 w-full" />
        ) : !data ? (
          <ErrorState error={security.error} onRetry={() => void security.reload()} />
        ) : (
          <>
            <div className="flex items-start gap-3">
              <Checkbox
                id="org-two-factor-required"
                className="mt-0.5"
                checked={data.twoFactorRequired}
                disabled={save.pending}
                onCheckedChange={(checked) => void save.run({ twoFactorRequired: checked === true }).catch(() => {})}
              />
              <div className="space-y-0.5">
                <Label htmlFor="org-two-factor-required">Require two-factor sign-in</Label>
                <p className="text-muted-foreground text-xs">
                  Every member needs a second step to sign in. Members without one set it up at their next sign-in. Sessions open now carry on.
                </p>
              </div>
            </div>
            <div className="flex items-start gap-3">
              <Checkbox
                id="org-two-factor-text-codes"
                className="mt-0.5"
                checked={data.twoFactorTextCodes}
                disabled={save.pending}
                onCheckedChange={(checked) => void save.run({ twoFactorTextCodes: checked === true }).catch(() => {})}
              />
              <div className="space-y-0.5">
                <Label htmlFor="org-two-factor-text-codes">Allow codes by SMS and WhatsApp</Label>
                <p className="text-muted-foreground text-xs">When off, members use an authenticator app or codes by email.</p>
              </div>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  )
}
