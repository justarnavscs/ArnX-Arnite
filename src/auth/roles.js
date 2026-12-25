const roles = {
  owner: ['Owner', 'Manages the site, staff roles, blog, notifications and owner logs.'],
  co_owner: ['Co-owner', 'Delegated directory and ordinary role management, blog publication, comment moderation and homepage draft editing. Cannot replace the original Owner, send broadcasts or reset account recovery. Homepage publication and traffic analytics require separately enabled fresh-authenticator permissions.'],
  managing_director: ['Managing Director', 'Manages and publishes blog posts, moderates comments and edits homepage drafts. No staff directory or role changes, bans, site security settings, broadcasts or homepage publication.'],
  admin: ['Admin', 'Edits and publishes all blog posts, moderates comments and views the staff directory.'],
  writer: ['Writer', 'Creates and edits own unpublished drafts. Cannot publish, edit other articles or set a cover image.'],
  moderator: ['Moderator', 'Reviews and removes comments on published posts. Cannot edit posts or manage accounts.'],
  commenter: ['Commenter', 'Reads published posts and can comment and like.'],
  viewer: ['Viewer', 'Reads published posts without commenting or liking.'],
}

export const assignableRoles = ['admin', 'writer', 'moderator', 'commenter', 'viewer']
export const roleName = (role) => Object.hasOwn(roles, role) ? roles[role][0] : 'Member'
export const roleSummary = (role) => Object.hasOwn(roles, role) ? roles[role][1] : 'No staff access.'
export const coownerFeatureEnabled = import.meta.env?.VITE_ARNITE_COOWNER_ENABLED === 'true'
export const isCoowner = role => coownerFeatureEnabled && role === 'co_owner'
export const managingDirectorFeatureEnabled = import.meta.env?.VITE_ARNITE_MANAGING_DIRECTOR_ENABLED === 'true'
export const isManagingDirector = role => managingDirectorFeatureEnabled && role === 'managing_director'
export const canPublishBlog = (role) => role === 'owner' || role === 'admin' || isCoowner(role) || isManagingDirector(role)
export const canWriteBlog = (role) => canPublishBlog(role) || role === 'writer'
export const canModerateComments = (role) => canPublishBlog(role) || role === 'moderator'

export const coownerOperationsFeatureEnabled = import.meta.env?.VITE_ARNITE_COOWNER_OPERATIONS_ENABLED === 'true'
export const canUseCoownerOperations = role => coownerOperationsFeatureEnabled && isCoowner(role)
