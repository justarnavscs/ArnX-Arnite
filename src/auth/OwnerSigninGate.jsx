import { useAuth } from './authContext'
import { RecheckCode } from './AdminAccountControls'
import { Shell, Button } from './ui'
export default function OwnerSigninGate({userId}) {
 const { refresh, logout } = useAuth()
 return <Shell title="Verify your Owner sign-in" subtitle="Your password or OAuth sign-in succeeded. Use your enrolled authenticator or independent backup app to open owner tools.">
   <RecheckCode userId={userId} onVerified={refresh} onCancel={() => void logout()} />
   <p className="mt-4 text-sm">If you cannot access either authenticator, use the established independent recovery process. Do not share your codes.</p>
   <div className="mt-4"><Button variant="secondary" onClick={() => void logout()}>Sign out</Button></div>
 </Shell>
}
