import { useSignInMethods } from '@babulvaibhav/egradx-react'
import { SignInMethodsCard } from '@/components/egradx/auth/sign-in-methods-card'
import { TwoFactorCard } from '@/components/egradx/auth/two-factor-card'
import { PageHeader } from '@/components/feedback/PageHeader'
import { notify } from '@/lib/notify'
import { SignInEmailCard } from './SignInEmailCard'
import { OrganizationsCard } from './OrganizationsCard'
import { SessionsCard } from './SessionsCard'
import { ProfilePhotoCard } from './ProfilePhotoCard'

/**
 * Every signed-in person's own account: how they sign in, where, and on which devices. How they sign in is the
 * sign-in-methods recipe of @babulvaibhav/egradx-ui (src/components/egradx/auth/sign-in-methods-card.tsx): the password
 * (changed, or a first one set), the providers linked, with unlink, and a button to link each other one. Two-factor
 * sign-in is its two-factor-settings recipe (src/components/egradx/auth/two-factor-card.tsx).
 */
export default function AccountSettingsPage() {
  // Whether the person has a password: changing the sign-in email asks for it only then.
  const methods = useSignInMethods()
  return (
    <div className="space-y-6">
      <PageHeader title="Account & security" description="Your photo, how you sign in, the organizations you belong to, and where you're signed in." />
      <ProfilePhotoCard />
      {/* One copy of the methods for the page: the card reloads it, and the email card follows. */}
      <SignInMethodsCard returnTo="/settings/account" methods={methods} onNotify={notify} />
      <TwoFactorCard onNotify={notify} />
      <SignInEmailCard hasPassword={methods.data?.password ?? true} />
      <OrganizationsCard />
      <SessionsCard />
    </div>
  )
}
