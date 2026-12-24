import { EditorContent, useEditor } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import { useEffect, useRef, useState } from 'react'
import Link from '../components/Link'
import { authResult, supabase } from '../lib/supabase'
import { Check, CloudUpload, LoaderCircle } from 'lucide-react'
import { Alert, Field, Shell } from '../auth/ui'
import { cleanArticle, postFields, safeCover } from './content'
import { validateField } from '../editor/fields'

const button = 'rounded-lg border border-black/20 bg-white px-3 py-2 text-sm font-semibold disabled:opacity-50 aria-pressed:bg-[#e7dac8]'

function PostForm({ post, onSave, canPublish }) {
  const [form, setForm] = useState(post)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(false)
  const saving = useRef(false)
  const [preview, setPreview] = useState(false)
  const editor = useEditor({
    extensions: [StarterKit.configure({ heading: { levels: [2, 3] }, link: { openOnClick: false } })],
    content: cleanArticle(post.body_html || ''),
    onUpdate: () => setSaved(false),
    editorProps: { attributes: { class: 'arnite-article min-h-52 p-4 outline-none', 'aria-label': 'Article body', role: 'textbox', 'aria-multiline': 'true' } },
  })
  const field = (key) => ({ value: form[key] || '', onChange: (e) => { setSaved(false); setForm({ ...form, [key]: e.target.value }) } })

  async function save(event) {
    event.preventDefault()
    if (saving.current || !editor) return
    setError('')
    setSaved(false)
    const title = form.title.trim()
    const summary = form.summary.trim()
    if (!title || !summary || !editor.getText().trim()) return setError('Add a title, short description and article body.')
    const values = { title, summary, body_html: cleanArticle(editor.getHTML()) }
    if (canPublish) {
      const coverUrl = safeCover(form.cover_url)
      if (form.cover_url && !coverUrl) return setError('Use an HTTPS URL for the cover image.')
      Object.assign(values, { published: Boolean(form.published), cover_url: coverUrl || null, cover_alt: form.cover_alt?.trim() || '' })
    }
    if (!canPublish && form.id && form.published) values.published = true
    saving.current = true
    setBusy(true)
    const wasEditable = editor.isEditable
    try {
      editor.setEditable(false, false)
      const table = supabase.from('arnite_posts')
      const query = form.id ? table.update(values).eq('id', form.id) : table.insert(values)
      const next = authResult(await query.select(postFields).single())
      setForm(next)
      setSaved(true)
      onSave(next)
    } catch {
      setError('Couldn’t save the article. Check your permissions and article length.')
    } finally {
      if (!editor.isDestroyed) editor.setEditable(wasEditable, false)
      saving.current = false
      setBusy(false)
    }
  }

  function editLink() {
    const existing = editor.getAttributes('link').href
    if (!existing && editor.state.selection.empty) {
      setError('Select the text you want to link first.')
      return
    }
    const input = window.prompt('Link destination (HTTPS URL or a path on Arnite)', existing || '')
    if (input === null) return
    const href = validateField('url', input)
    if (!href) {
      setError('Use an HTTPS URL or a path on this site, such as /blog.')
      return
    }
    setError('')
    editor.chain().focus().extendMarkRange('link').setLink({ href }).run()
  }

  const commands = [
    ['Bold', 'bold', (chain) => chain.toggleBold()],
    ['Italic', 'italic', (chain) => chain.toggleItalic()],
    ['Heading', 'heading', (chain) => chain.toggleHeading({ level: 2 })],
    ['Bullets', 'bulletList', (chain) => chain.toggleBulletList()],
    ['Numbered list', 'orderedList', (chain) => chain.toggleOrderedList()],
    ['Quote', 'blockquote', (chain) => chain.toggleBlockquote()],
  ]

  return (
    <form className="space-y-4" onSubmit={save}>
      <Alert>{error}</Alert>
      <fieldset className="min-w-0 space-y-4 border-0 p-0" disabled={busy}>
      <Field id="title" label="Title" required maxLength={160} {...field('title')} />
      <label className="block text-sm font-semibold" htmlFor="summary">Short description</label>
      <textarea id="summary" required maxLength={500} rows={3} className="w-full rounded-xl border border-black/15 bg-white p-3" {...field('summary')} />
      {canPublish && <>
        <Field id="cover" label="Cover image URL" type="url" maxLength={2048} {...field('cover_url')} />
        <Field id="cover-alt" label="Cover image description" maxLength={200} {...field('cover_alt')} />
      </>}
      <div className="flex gap-2">
        <button className={button} type="button" aria-pressed={!preview} onClick={() => setPreview(false)}>Compose</button>
        <button className={button} type="button" aria-pressed={preview} onClick={() => setPreview(true)} disabled={!editor}>Article preview</button>
      </div>
      {preview && (
        <article aria-label="Unpublished article preview" className="rounded-xl border border-black/15 bg-[#f5f3ef] p-5 sm:p-7">
          <h2 className="text-3xl font-black tracking-tight">{form.title || 'Untitled article'}</h2>
          {form.summary && <p className="mb-8 mt-2 text-sm leading-6 text-[#68645e]">{form.summary}</p>}
          {canPublish && safeCover(form.cover_url) && <img src={safeCover(form.cover_url)} referrerPolicy="no-referrer" alt={form.cover_alt} className="mb-5 aspect-video w-full rounded-xl object-cover" />}
          <div className="arnite-article" onClickCapture={(event) => {
            if (event.target.closest('a')) event.preventDefault()
          }} dangerouslySetInnerHTML={{ __html: cleanArticle(editor?.getHTML() || '') }} />
        </article>
      )}
      {canPublish && !preview && safeCover(form.cover_url) && <img className="max-h-48 rounded-xl object-cover" src={safeCover(form.cover_url)} referrerPolicy="no-referrer" alt={form.cover_alt || ''} />}
      <div hidden={preview} className="overflow-hidden rounded-xl border border-black/15 bg-white">
        <div role="toolbar" aria-label="Article formatting" className="flex flex-wrap gap-2 border-b border-black/10 p-2">
          {commands.map(([label, type, run]) => (
            <button type="button" key={type} className={button} disabled={!editor} aria-pressed={editor?.isActive(type) || false}
              onClick={() => run(editor.chain().focus()).run()}>{label}</button>
          ))}
          <button type="button" className={button} disabled={!editor} onClick={editLink}>Add or edit link</button>
          <button type="button" className={button} disabled={!editor} onClick={() => {
            setError('')
            editor.chain().focus().extendMarkRange('link').unsetLink().run()
          }}>Remove link</button>
        </div>
        <EditorContent editor={editor} />
      </div>
      {(canPublish || form.id) && <label className="flex items-center gap-2 text-sm font-semibold">
        <input type="checkbox" checked={Boolean(form.published)} onChange={(e) => { setSaved(false); setForm({ ...form, published: e.target.checked }) }} />
        Publish on the blog
      </label>}
      {!canPublish && form.id && <p className="text-xs text-[#68645e]">Once published, only editorial staff can edit or archive the article. Save your draft first, then choose Publish.</p>}
      </fieldset>
      <div className="flex flex-wrap items-center gap-3">
        <button type="submit" aria-busy={busy} disabled={busy || !editor}
          className="inline-flex min-h-11 items-center gap-2 rounded-full bg-[#123651] px-5 py-2 text-sm font-bold text-white hover:bg-[#1a5074] disabled:cursor-wait disabled:opacity-70">
          {busy ? <LoaderCircle size={17} aria-hidden="true" className="motion-safe:animate-spin" />
            : saved ? <Check size={17} aria-hidden="true" /> : <CloudUpload size={17} aria-hidden="true" />}
          {busy ? (form.published ? 'Publishing…' : 'Saving draft…') : form.published ? 'Publish changes' : 'Save draft'}
        </button>
        <p role="status" className="min-h-5 text-sm font-medium text-[#385570]">
          {saved ? (form.published ? 'Post published.' : 'Draft saved.') : ''}
        </p>
      </div>
      {canPublish && form.id && form.published && <Link className="ml-4 underline" href={`/blog/${form.id}`}>View live post</Link>}
    </form>
  )
}

const blank = { title: '', summary: '', body_html: '', cover_url: '', cover_alt: '', published: false }

export default function BlogEditor({ canPublish }) {
  const [posts, setPosts] = useState(null)
  const [error, setError] = useState('')
  const [selected, setSelected] = useState(null)
  const [formKey, setFormKey] = useState(0)
  const [publishedId, setPublishedId] = useState(null)
  useEffect(() => {
    let active = true
    async function load() {
      try {
        const query = supabase.from('arnite_posts').select(postFields)
        const data = authResult(await (canPublish ? query : query.eq('published', false))
          .order('created_at', { ascending: false }).limit(100))
        if (active) setPosts(data)
      } catch {
        if (active) setError(canPublish ? 'Couldn’t load posts. Refresh to try again.' : 'Couldn’t load drafts. Refresh to try again.')
      }
    }
    void load()
    return () => { active = false }
  }, [canPublish])
  function choose(post) {
    setPublishedId(null)
    setSelected(post)
    setFormKey((key) => key + 1)
  }
  return (
    <Shell title={canPublish ? 'Blog editor' : 'My drafts'} wide
      subtitle={canPublish ? undefined : 'Your drafts are private to you and the editors. You can publish your own saved drafts. Editorial staff manage cover images and published articles.'}>
      <div className="mb-5 flex flex-wrap gap-4">
        {canPublish ? <Link className="underline" href="/admin">Admin panel</Link>
          : <Link className="underline" href="/account">Your account</Link>}
        <Link className="underline" href="/blog">Public blog</Link>
      </div>
      <Alert>{error}</Alert>
      {publishedId && <p role="status" className="mb-4 text-sm font-semibold">Post published. <Link className="underline" href={`/blog/${publishedId}`}>View live post</Link></p>}
      {!posts && !error && <p>{canPublish ? 'Loading posts…' : 'Loading drafts…'}</p>}
      {posts && (
        <div className="grid gap-8 md:grid-cols-[14rem_1fr]">
          <aside className="space-y-3">
            <button className={button} onClick={() => choose(null)}>{canPublish ? 'New post' : 'New draft'}</button>
            {posts.map((post) => (
              <button type="button" key={post.id} onClick={() => choose(post)} className="block text-left underline">
                {post.title} <span className="text-sm text-black/60">· {post.published ? 'Published' : 'Draft'}</span>
              </button>
            ))}
          </aside>
          <PostForm key={formKey} post={selected || blank} canPublish={canPublish} onSave={(post) => {
            if (!canPublish && post.published) {
              setPublishedId(post.id)
              setSelected(null)
              setFormKey((key) => key + 1)
              setPosts((items) => items.filter((item) => item.id !== post.id))
              return
            }
            setSelected(post)
            setPosts((items) => items.some((item) => item.id === post.id)
              ? items.map((item) => item.id === post.id ? post : item)
              : [post, ...items])
          }} />
        </div>
      )}
    </Shell>
  )
}
