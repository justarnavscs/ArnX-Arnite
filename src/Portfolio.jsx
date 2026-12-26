import { useState } from 'react';
import {
  ArrowUpRight, Code2, ShieldCheck, BookOpen, Lightbulb,
  Terminal, GraduationCap, PenLine, Cpu, Layers3, Menu, X, ArrowDown, Settings2, Download, Camera, UserRound, GitBranch
} from 'lucide-react';
import { Spotlight } from './components/Spotlight';
import { Mark } from './components/Mark';
import { StartupIntro } from './components/StartupIntro';
import { useHomepageAccount } from './auth/useHomepageAccount';
import { homeFields, resolveField } from './editor/fields';

const socialFields = [{"name":"social-profile-label-linkedin","href":"social-profile-destination-linkedin","shortLabel":"social-profile-label-linkedin"},{"name":"social-profile-label-github","href":"social-profile-destination-github","shortLabel":"social-profile-label-github"},{"name":"social-profile-label-x","href":"social-profile-destination-x","shortLabel":"social-profile-label-x"},{"name":"social-profile-label-instagram-studio-arnet","href":"social-profile-destination-instagram-studio-arne","shortLabel":"compact-social-label-instagram-studio-arnet"},{"name":"social-profile-label-instagram-personal","href":"social-profile-destination-instagram-personal","shortLabel":"compact-social-label-instagram-personal"}];
const bookFields = [{"title":"book-title-rewire-your-mind-brain-wash","url":"book-destination-rewire-your-mind-brain-wash"},{"title":"book-title-jarvis-ai-logic-in-every-layer","url":"book-destination-jarvis-ai-logic-in-every-layer"},{"title":"book-title-the-elite-output-matrix","url":"book-destination-the-elite-output-matrix"},{"title":"book-title-bound-to-ashes-sworn-to-crowns","url":"book-destination-bound-to-ashes-sworn-to-crowns"},{"title":"book-title-the-dopamine-of-seduction","url":"book-destination-the-dopamine-of-seduction"},{"title":"book-title-ai-the-silicon-generation","url":"book-destination-ai-the-silicon-generation"},{"title":"book-title-the-only-protocol","url":"book-destination-the-only-protocol"},{"title":"book-title-the-universal-ledger","url":"book-destination-the-universal-ledger"},{"title":"book-title-the-html-protocol","url":"book-destination-the-html-protocol"},{"title":"book-title-the-synch-protocol-the-echo-bureau","url":"book-destination-the-synch-protocol-the-echo-bur"}];

const skills = [
  { icon: Code2, title: 'programming-development', text: 'building-useful-digital-experiences-experimentin' },
  { icon: ShieldCheck, title: 'cybersecurity', text: 'exploring-security-concepts-secure-development-p' },
  { icon: BookOpen, title: 'ebook-writing', text: 'researching-structuring-and-writing-digital-book' },
  { icon: Lightbulb, title: 'entrepreneurship', text: 'finding-problems-worth-solving-thinking-independ' },
];

const focusAreas = [
  { icon: Terminal, title: 'code-with-purpose', text: 'practical-programming-experimentation-and-contin' },
  { icon: ShieldCheck, title: 'think-securely', text: 'a-security-first-approach-to-technology-systems' },
  { icon: PenLine, title: 'write-to-explain', text: 'turning-research-and-complex-topics-into-clear-u' },
];

export default function Portfolio({ content, onField, preview = false } = {}) {
  const editing = Boolean(onField);
  const value = (key) => resolveField(content, key);
  const text = (key) => editing
    ? <span className="arnite-editable" data-arnite-field={key}>{value(key)}</span>
    : value(key);
  function handleEditClick(event) {
    const field = event.target.closest('[data-arnite-field]');
    const link = event.target.closest('a');
    if (onField && field && homeFields[field.dataset.arniteField]) {
      event.preventDefault();
      event.stopPropagation();
      onField(field.dataset.arniteField);
    } else if (link && !link.getAttribute('href')?.startsWith('#')) {
      event.preventDefault();
      event.stopPropagation();
    }
  }
  const [menuOpen, setMenuOpen] = useState(false);
  const signedIn = useHomepageAccount(!preview && !editing);

  const links = [
    ['home','#home'], ['about-me','#about'], ['projects','#projects'], ['writing','#writing'], ['books-on-google-play','/books.html'], ['blog','/blog'], ['connect','#contact']
  ];
  return (
    <div className={'studio ' + (preview ? 'preview' : '')} onClickCapture={preview ? handleEditClick : undefined}>
      {!preview && <StartupIntro />}
      <a className="skip-link" href="#home">Skip to content</a>
      <header className={`topbar frost${signedIn ? ' topbar--signed-in' : ''}`} onKeyDown={e => { if (e.key === 'Escape') setMenuOpen(false) }}>
        <a href="#home" className="wordmark" onClick={() => setMenuOpen(false)}>
          {value('logo-png') === '/logo.png' && !editing ? <Mark/> : <img src={value("logo-png")} data-arnite-field={editing ? "logo-png" : undefined} alt={value("brand-image-description")} referrerPolicy="no-referrer" />}
          <span>{text('the-studio-arnx')}</span>
        </a>
        <nav className="desk-nav" aria-label="Main">
          {links.map(([label, href]) => <a key={href} href={href}>{href === "/books.html" ? "Books" : text(label)}</a>)}
        </nav>
        <div className="tools">
          <a href="/settings" aria-label="Settings" title="Settings" className="circle toolbar-settings"><Settings2 size={20}/></a>
          {signedIn
            ? <a className="circle profile-shortcut" href="/account" aria-label="Your account" title="Your account"><UserRound size={20} aria-hidden="true" /></a>
            : <a className="desk-sign" href="/signin">{text('sign-in')}</a>}
          <a href="/install" className="install-button" aria-label="Install Arnite"><Download size={17}/><span>Install</span></a>
          <button aria-label={menuOpen ? 'Close navigation' : 'Open navigation'} className="nav-toggle circle" aria-expanded={menuOpen}
            onClick={() => setMenuOpen(open => !open)}>{menuOpen ? <X/> : <Menu size={21}/>}</button>
        </div>
        {menuOpen && <nav className="phone-nav frost" aria-label="Portfolio">
          {[...links, ['expertise','#expertise'], ['my-interests','#interests'], ['faq','#faq'], ...(signedIn ? [] : [['sign-in','/signin']])].map(([label,href]) =>
            <a key={href} href={href} onClick={() => setMenuOpen(false)}>{href === "/books.html" ? "Books" : text(label)}</a>)}
          <a href="/settings">Settings</a><a href="/install">Install app</a>
        </nav>}
      </header>

      <main id="home">
        <section className="summit">
          <div className="scene">
            <p className="byline"><span/>{text('student-entrepreneur-programmer-writer')}</p>
            <h1>{!editing && value('arnav-agarwal') === 'Arnav Agarwal' ? <>Arnav <em>Agarwal</em></> : text('arnav-agarwal')}</h1>
            <div>
              <p className="introduction">{text("i-m-an-author-and-programmer-from-ranchi-india-a")}</p>
              <div className="actions">
                <a href="#projects" className="hero-primary">{text('explore-my-work')}<ArrowUpRight size={18}/></a>
                <a href="#about" className="hero-secondary frost">{text('get-to-know-me')}<ArrowDown size={17}/></a>
              </div>
              <div className="scene-bottom">
                <section aria-labelledby="profile-socials-heading" className="socials">
                  <h2 id="profile-socials-heading">{text("find-me-online")}</h2>
                  <ul>{socialFields.map((social,i) => <li key={social.name}>
                    <a href={value(social.href)} title={value(social.name)} aria-label={value(social.name)} target="_blank" rel="noopener noreferrer" className="circle frost">
                      {[<b key="in">in</b>,<GitBranch key="git" size={18}/>,'𝕏' ,<Camera key="studio" size={18}/>,<UserRound key="me" size={18}/>][i]}
                    </a></li>)}</ul>
                </section>
                <Spotlight value={value}/>
              </div>
              {editing && <section aria-labelledby="profile-books-heading" className="shelf">
                <h2 id="profile-books-heading"><BookOpen size={17}/>{text("books-on-google-play")}</h2>
                <p className="pb-2 text-sm"><a className="underline underline-offset-4" href="/books.html">Books by Arnav Agarwal</a></p>
                <ul>{bookFields.map(book => <li key={book.url}><a href={value(book.url)} target="_blank" rel="noopener noreferrer">{text(book.title)}<ArrowUpRight size={15}/></a></li>)}</ul>
              </section>}
            </div>
          </div>
        </section>
        <section id="about" className="mx-auto max-w-7xl scroll-mt-24 px-6 py-24">
          <div className="grid gap-12 md:grid-cols-[.7fr_1.3fr]">
            <div>
              <p className="text-xs font-bold uppercase tracking-[.25em] text-[#98764e]">{text("01-about")}</p>
              <h2 className="mt-5 text-4xl font-black tracking-tight sm:text-5xl">{text("a-student")}<br/>{text("a-maker")}<br/><span className="font-serif font-medium italic text-[#98764e]">{text("a-work-in-progress")}</span></h2>
            </div>
            <div className="max-w-3xl space-y-6 text-lg leading-8 text-[#68645e]">
              <p>{text("i-m-arnav-agarwal-a-student-from-ranchi-jharkhan")}</p>
              <p>{text("the-studio-arnx-is-my-personal-digital-portfolio")}</p>
            </div>
          </div>
        </section>

        <section id="expertise" className="scroll-mt-24 border-y border-black/10 bg-[#ece7df] py-24">
          <div className="mx-auto max-w-7xl px-6">
            <p className="text-xs font-bold uppercase tracking-[.25em] text-[#98764e]">{text("02-areas-of-interest")}</p>
            <div className="mt-5 flex flex-col justify-between gap-6 md:flex-row md:items-end">
              <h2 className="max-w-2xl text-4xl font-black tracking-tight sm:text-5xl">{text("different-disciplines")}<br/><span className="font-serif font-medium italic text-[#98764e]">{text("one-curious-mind")}</span></h2>
              <p className="max-w-sm text-sm leading-7 text-[#68645e]">{text("a-snapshot-of-the-fields-i-m-exploring-and-devel")}</p>
            </div>
            <div className="mt-14 grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
              {skills.map(({icon:Icon,title,text:copyKey})=>(
                <article key={title} className="rounded-2xl border border-black/10 bg-[#f8f6f2] p-7">
                  <div className="mb-8 flex h-12 w-12 items-center justify-center rounded-xl bg-[#e7dac8] text-[#806342]"><Icon size={23}/></div>
                  <h3 className="text-lg font-extrabold">{text(title)}</h3>
                  <p className="mt-3 text-sm leading-7 text-[#68645e]">{text(copyKey)}</p>
                </article>
              ))}
            </div>
          </div>
        </section>

        <section id="interests" className="mx-auto max-w-7xl scroll-mt-24 px-6 py-24">
          <p className="text-xs font-bold uppercase tracking-[.25em] text-[#98764e]">{text("03-my-interests")}</p>
          <h2 className="mt-5 max-w-3xl text-4xl font-black tracking-tight sm:text-5xl">{text("always-learning")}<br/><span className="font-serif font-medium italic text-[#98764e]">{text("always-building")}</span></h2>
          <div className="mt-14 grid gap-6 md:grid-cols-3">
            {focusAreas.map(({icon:Icon,title,text:copyKey},i)=>(
              <article key={title} className="group border-t-2 border-[#b89b72] bg-white/50 p-7 transition hover:bg-white">
                <div className="flex items-center justify-between"><Icon size={27} className="text-[#98764e]"/><span className="text-xs font-bold text-[#a49b8e]">{text("0")}{i+1}</span></div>
                <h3 className="mt-10 text-2xl font-extrabold">{text(title)}</h3>
                <p className="mt-4 text-sm leading-7 text-[#68645e]">{text(copyKey)}</p>
              </article>
            ))}
          </div>
          <div className="mt-10 rounded-3xl bg-[#252421] p-8 text-white sm:p-12">
            <div className="flex flex-col justify-between gap-8 md:flex-row md:items-center">
              <div>
                <p className="text-xs font-bold uppercase tracking-[.25em] text-[#c7a77e]">{text("currently-growing")}</p>
                <h3 className="mt-4 text-3xl font-black">{text("student-today-better-builder-tomorrow")}</h3>
                <p className="mt-3 max-w-2xl text-sm leading-7 text-white/65">{text("my-portfolio-will-grow-as-i-publish-writing-comp")}</p>
              </div>
              <GraduationCap size={56} className="shrink-0 text-[#c7a77e]"/>
            </div>
          </div>
        </section>

        <section className="border-y border-black/10 bg-[#ece7df] py-20">
          <div className="mx-auto grid max-w-7xl gap-8 px-6 md:grid-cols-3">
            <div className="flex gap-4"><Cpu className="mt-1 shrink-0 text-[#98764e]"/><div><h3 className="font-extrabold">{text("technology")}</h3><p className="mt-2 text-sm leading-6 text-[#68645e]">{text("understanding-how-systems-work-and-how-to-make-t")}</p></div></div>
            <div className="flex gap-4"><Layers3 className="mt-1 shrink-0 text-[#98764e]"/><div><h3 className="font-extrabold">{text("entrepreneurial-thinking")}</h3><p className="mt-2 text-sm leading-6 text-[#68645e]">{text("connecting-ideas-with-real-needs-and-practical-s")}</p></div></div>
            <div className="flex gap-4"><BookOpen className="mt-1 shrink-0 text-[#98764e]"/><div><h3 className="font-extrabold">{text("writing-research")}</h3><p className="mt-2 text-sm leading-6 text-[#68645e]">{text("exploring-topics-and-sharing-knowledge-through-e")}</p></div></div>
          </div>
        </section>

        <section id="projects" aria-labelledby="selected-work-heading" className="mx-auto max-w-7xl scroll-mt-24 px-6">
          <p className="text-xs font-bold uppercase tracking-[.25em] text-[#98764e]">{text("04-projects")}</p>
          <h2 id="selected-work-heading" className="mt-3 text-4xl font-black tracking-tight sm:text-5xl">{text("selected")}{" "}<span className="font-serif font-medium italic text-[#98764e]">{text("work")}</span></h2>
          <div className="mt-6 grid items-stretch gap-4 md:grid-cols-2 md:gap-5">
            <article id="shopx-trp" aria-labelledby="shopx-title" className="selected-work-card flex min-w-0 scroll-mt-24 flex-col">
              <figure className="m-0">
                <div className="flex aspect-video max-h-[250px] items-center justify-center overflow-hidden rounded-2xl bg-[#0d2420]">
                  <img src="/videos/shopx-trp-solo-thumbnail.jpg" width="1280" height="720" loading="lazy" decoding="async" className="h-full w-full object-contain" alt="ShopX TRP Solo offline checkout demo showing its retail workspace with sample data."/>
                </div>
                <figcaption className="mt-2 text-xs leading-5 text-[#68645e]">Offline checkout walkthrough · sample data</figcaption>
              </figure>
              <div className="mt-4">
                <p className="text-xs font-bold uppercase tracking-[.15em] text-[#806342]">{text("featured-repository")}</p>
                <h3 id="shopx-title" className="mt-2 text-2xl font-black sm:text-3xl">{text("shopx-trp")}</h3>
                <p className="mt-2 text-sm leading-6 text-[#68645e]">{text("open-source-retail-billing-inventory-and-bookkee")}</p>
              </div>
              <div className="mt-auto pt-4 flex flex-wrap gap-2">
                <a href={value("https-shopx-trp-vercel-app")} className="inline-flex min-h-11 max-w-full items-center justify-center gap-2 rounded-full bg-[#252421] px-4 py-2.5 text-sm font-bold text-white transition focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#806342]">{text("open-solo-web-app")}{" "}<ArrowUpRight aria-hidden="true" size={16} className="shrink-0"/></a>
                <a href="/videos/shopx-trp.html" className="inline-flex min-h-11 max-w-full items-center justify-center rounded-full border border-black/20 px-4 py-2.5 text-sm font-bold transition hover:border-[#806342] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#806342]">Watch the offline checkout demo</a>
                <a href={value("https-github-com-justarnavscs-shopx-trp-choose-y")} className="inline-flex min-h-11 max-w-full items-center justify-center gap-2 rounded-full border border-black/20 px-4 py-2.5 text-sm font-bold transition hover:border-[#806342] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#806342]">{text("view-shopx-trp-on-github")}{" "}<ArrowUpRight aria-hidden="true" size={16} className="shrink-0"/></a>
              </div>
            </article>
            <article id="jarvis" aria-labelledby="jarvis-title" className="selected-work-card flex min-w-0 scroll-mt-24 flex-col">
              <figure className="m-0">
                <div className="flex aspect-video max-h-[250px] items-center justify-center overflow-hidden rounded-2xl bg-[#dae8f5]">
                  <img src="/screenshots/arnav-agarwal-project-jarvis.webp" width="1348" height="926" loading="lazy" decoding="async" className="h-full w-full object-contain" alt="Published Project JARVIS robotics notes describing the humanoid robot and its voice and light interface."/>
                </div>
                <figcaption className="mt-2 text-xs leading-5 text-[#68645e]">Published project notes · robotics case study</figcaption>
              </figure>
              <div className="mt-4">
                <p className="text-xs font-bold uppercase tracking-[.15em] text-[#806342]">Robotics collaboration</p>
                <h3 id="jarvis-title" className="mt-2 text-2xl font-black sm:text-3xl">{text("jarvis-i-robot")}</h3>
                <p className="mt-2 text-sm leading-6 text-[#68645e]">{text("a-humanoid-robotics-collaboration-with-voice-int")}</p>
              </div>
              <div className="mt-auto pt-4 flex flex-wrap gap-2">
                <a href={value("projects-jarvis-html")} className="inline-flex min-h-11 max-w-full items-center justify-center gap-2 rounded-full bg-[#252421] px-4 py-2.5 text-sm font-bold text-white transition focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#806342]">{text("read-the-jarvis-project-notes")}{" "}<ArrowUpRight aria-hidden="true" size={16} className="shrink-0"/></a>
              </div>
            </article>
          </div>
        </section>

        <section id="writing" className="scroll-mt-24 border-y border-black/10 bg-[#ece7df] py-24">
          <div className="mx-auto grid max-w-7xl gap-10 px-6 md:grid-cols-[.75fr_1.25fr] md:items-center">
            <div>
              <p className="text-xs font-bold uppercase tracking-[.25em] text-[#98764e]">{text("05-writing")}</p>
              <h2 className="mt-5 text-4xl font-black tracking-tight sm:text-5xl">{text("research")}<br/><span className="font-serif font-medium italic text-[#98764e]">{text("structure-clarity")}</span></h2>
            </div>
            <div className="rounded-[2rem] border border-black/10 bg-[#f8f6f2] p-8 sm:p-10">
              <BookOpen size={32} className="text-[#98764e]" />
              <h3 className="mt-6 text-2xl font-black">{text("published-books-by-arnav-agarwal")}</h3>
              <p className="mt-3 max-w-2xl text-sm leading-7 text-[#68645e]">{text("the-following-titles-are-listed-in-my-google-pla")}</p>
              {editing ? <ol className="mt-6 grid gap-3 sm:grid-cols-2">
                {bookFields.map((book, index) => <li key={book.url} className="flex gap-3 border-b border-black/10 pb-3 text-sm leading-6 text-[#4f4a43]"><span className="font-bold text-[#98764e]">{String(index + 1).padStart(2, '0')}</span><a href={value(book.url)} target="_blank" rel="noopener noreferrer" className="underline decoration-[#b89b72] underline-offset-4 hover:text-[#806342]">{text(book.title)}</a></li>)}
              </ol> : <a href="/books.html" className="mt-5 inline-flex min-h-11 items-center rounded-full border border-black/20 px-5 text-sm font-bold text-[#6b4a2e]">Books by Arnav Agarwal <ArrowUpRight className="ml-2" size={16} /></a>}
            </div>
          </div>
        </section>

        
        <section id="faq" className="scroll-mt-24 border-y border-black/10 bg-[#ece7df] py-24">
          <div className="mx-auto max-w-7xl px-6">
            <p className="text-xs font-bold uppercase tracking-[.25em] text-[#98764e]">{text("07-frequently-asked-questions")}</p>
            <h2 className="mt-5 max-w-3xl text-4xl font-black tracking-tight sm:text-5xl">{text("clear-answers-about")}{" "}<span className="font-serif font-medium italic text-[#98764e]">{text("arnav-arnx")}</span></h2>
            <div className="mt-12 grid gap-8 md:grid-cols-2">
              <article><h3 className="text-lg font-extrabold">{text("who-is-arnav-agarwal")}</h3><p className="mt-2 text-sm leading-7 text-[#68645e]">{text("arnav-agarwal-is-a-student-and-independent-creat")}</p></article>
              <article><h3 className="text-lg font-extrabold">{text("what-is-the-studio-arnx")}</h3><p className="mt-2 text-sm leading-7 text-[#68645e]">{text("the-studio-arnx-is-arnav-agarwal-s-personal-digi")}</p></article>
              <article><h3 className="text-lg font-extrabold">{text("when-and-why-was-the-studio-arnx-founded")}</h3><p className="mt-2 text-sm leading-7 text-[#68645e]">{text("the-studio-arnx-was-created-by-arnav-as-a-home-f")}</p></article>
              <article><h3 className="text-lg font-extrabold">{text("what-does-the-studio-arnx-create-or-offer")}</h3><p className="mt-2 text-sm leading-7 text-[#68645e]">{text("this-portfolio-highlights-programming-and-softwa")}</p></article>
              <article><h3 className="text-lg font-extrabold">{text("who-is-the-studio-arnx-for")}</h3><p className="mt-2 text-sm leading-7 text-[#68645e]">{text("the-site-is-for-people-interested-in-arnav-s-wor")}</p></article>
              <article><h3 className="text-lg font-extrabold">{text("what-are-arnav-s-notable-projects")}</h3><p className="mt-2 text-sm leading-7 text-[#68645e]">{text("project-jarvis-is-a-humanoid-robotics-project-wi")}{" "}<a className="font-bold text-[#806342] underline" href={value("projects-jarvis-html")}>{text("project-notes")}</a>{" "}{text("or-visit")}{" "}<a className="font-bold text-[#806342] underline" href={value("https-arnx-me")} target="_blank" rel="noopener noreferrer">{text("arnx-me")}</a>{text("arnav-s-writing-catalogue-also-lists-ten-book-ti")}</p></article>
              <article><h3 className="text-lg font-extrabold">{text("where-can-i-find-arnav-and-the-studio-arnx-onlin")}</h3><p className="mt-2 text-sm leading-7 text-[#68645e]">{text("the-portfolio-is-at")}{" "}<a className="font-bold text-[#806342] underline" href={value("https-www-arnite-me")}>{text("arnite-me")}</a>{text("other-public-profiles-are-linked-below-and-in-th")}</p></article>
              <article><h3 className="text-lg font-extrabold">{text("how-can-i-contact-or-collaborate-with-arnav")}</h3><p className="mt-2 text-sm leading-7 text-[#68645e]">{text("for-project-discussions-or-collaboration-use-the")}</p></article>
            </div>
          </div>
        </section>

        <section id="contact" className="mx-auto max-w-7xl scroll-mt-24 px-6 py-24">
          <div className="rounded-[2rem] border border-[#b89b72]/40 bg-gradient-to-br from-white to-[#e9dfd1] p-9 sm:p-16">
            <p className="text-xs font-bold uppercase tracking-[.25em] text-[#98764e]">{text("06-connect")}</p>
            <h2 className="mt-5 max-w-3xl text-4xl font-black tracking-tight sm:text-6xl">{text("have-an-idea")}<br/><span className="font-serif font-medium italic text-[#98764e]">{text("let-s-make-it-real")}</span></h2>
            <p className="mt-6 max-w-xl text-base leading-8 text-[#68645e]">{text("for-conversations-about-technology-programming-c")}</p>
            <div className="mt-9 flex flex-wrap gap-3">
              {socialFields.map((social) => <a key={social.name} href={value(social.href)} target="_blank" rel="noopener noreferrer" aria-label={value(social.name)} className="inline-flex items-center gap-2 rounded-full bg-[#252421] px-5 py-3 text-xs font-bold text-white transition hover:bg-[#98764e]">{text(social.name)}<ArrowUpRight size={14}/></a>)}
            </div>
          </div>
        </section>
      </main>

      <footer className="relative z-10 border-t border-black/10 bg-[#252421] px-6 py-10 text-white">
        <div className="mx-auto flex max-w-7xl flex-col justify-between gap-5 sm:flex-row sm:items-center">
          <div><p className="text-sm font-black uppercase tracking-[.2em]">{text("the-studio-arnx")}</p><p className="mt-2 text-xs text-white/55">{text("logic-in-every-layer-2")}</p><div className="mt-4 flex flex-wrap gap-4">{socialFields.map((social) => <a key={social.name} href={value(social.href)} target="_blank" rel="noopener noreferrer" className="text-xs text-white/70 transition hover:text-white">{text(social.name)}</a>)}<a href={value("jarvis-project-website")} target="_blank" rel="noopener noreferrer" className="text-xs text-white/70 transition hover:text-white">{text("jarvis-i-robot")}</a></div></div>
          <div className="space-y-1 text-xs text-white/70">
            <nav aria-label="Site policies" className="flex flex-wrap gap-3">
              <a className="inline-flex min-h-11 items-center underline" href="#expertise">{text('expertise')}</a>
              <a className="inline-flex min-h-11 items-center underline" href="#interests">{text('my-interests')}</a>
              <a className="inline-flex min-h-11 items-center underline" href="#faq">{text('faq')}</a>
              <a className="inline-flex min-h-11 items-center underline" href="/settings">Settings</a>
              <a className="inline-flex min-h-11 items-center underline" href={value('https-github-com-justarnavscs')}>{text('github')}</a>
              <a href="/screenshots.html" className="inline-flex min-h-11 items-center underline underline-offset-4 hover:text-white">Website screenshots</a>
              <a href="/privacy" className="inline-flex min-h-11 items-center underline underline-offset-4 hover:text-white">Privacy &amp; Data Collection</a>
              <a href="/browser-notifications" className="inline-flex min-h-11 items-center underline underline-offset-4 hover:text-white">Browser notifications</a>
              <a href="/terms" className="inline-flex min-h-11 items-center underline underline-offset-4 hover:text-white">Terms of Use</a>
            </nav>
            <p>© {new Date().getUTCFullYear()} The Studio ArnX. {text("built-and-run-by-arnav-agarwal")}</p>
          </div>
        </div>
      </footer>
    </div>
  );
}
