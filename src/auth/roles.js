const roles = {
  owner: ['Owner', 'Manages the site, staff roles, blog, notifications and owner logs.'],
  admin: ['Admin', 'Edits and publishes all blog posts, moderates comments and views the staff directory.'],
  writer: ['Writer', 'Creates and edits own unpublished drafts; can publish them after saving. Cannot edit published articles, other authors’ drafts or set a cover image.'],
  moderator: ['Moderator', 'Reviews and removes comments on published posts. Cannot edit posts or manage accounts.'],
  commenter: ['Commenter', 'Reads published posts and can comment and like.'],
  viewer: ['Viewer', 'Reads published posts without commenting or liking.'],
}

export const assignableRoles = ['admin', 'writer', 'moderator', 'commenter', 'viewer']
export const roleName = (role) => Object.hasOwn(roles, role) ? roles[role][0] : 'Member'
export const roleSummary = (role) => Object.hasOwn(roles, role) ? roles[role][1] : 'No staff access.'
export const canPublishBlog = (role) => role === 'owner' || role === 'admin'
export const canWriteBlog = (role) => canPublishBlog(role) || role === 'writer'
export const canModerateComments = (role) => canPublishBlog(role) || role === 'moderator'
