import { createNewsletterHandler } from '../server/newsletter/handler.js'

const handle = createNewsletterHandler()

export default { fetch: handle }
