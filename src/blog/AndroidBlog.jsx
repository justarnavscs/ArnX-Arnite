import { AuthContext } from '../auth/authContext'
import { Shell } from '../auth/ui'
import { supabase } from '../lib/supabase'
import Blog from './Blog'

const guest = { user: null, role: null, status: 'out', acknowledged: false }

export default function AndroidBlog({ id }) {
  if (!supabase) return <Shell title="Blog" wide>
    <p>This build is not connected to the live blog. <a href="https://www.arnite.me/blog" className="underline">Read on Arnite</a>.</p>
  </Shell>
  return <AuthContext.Provider value={guest}><Blog id={id} /></AuthContext.Provider>
}
