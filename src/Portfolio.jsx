import { useEffect, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import {
  ArrowUpRight, Code2, ShieldCheck, BookOpen, Lightbulb,
  Terminal, GraduationCap, PenLine, Cpu, Layers3, Menu, X
} from 'lucide-react';
import { BrandWatermark, SpinningCoin, StartupIntro } from './components/BrandAnimations';
import Link from './components/Link';
import { homeFields, resolveField } from './editor/fields';

const sectionLinks = [
  ['home', '#home'], ['about-me', '#about'], ['expertise', '#expertise'],
  ['my-interests', '#interests'], ['projects', '#projects'], ['writing', '#writing'], ['faq', '#faq']
];
const sectionIds = [...sectionLinks.map(([, href]) => href.slice(1)), 'contact'];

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
  const [activeSection, setActiveSection] = useState('home');
  const menuButton = useRef(null);
  const progress = useRef(null);

  useEffect(() => {
    if (preview) return;
    let frame = 0;
    function update() {
      frame = 0;
      const bottom = Math.max(document.documentElement.scrollHeight - window.innerHeight, 0);
      const position = bottom ? Math.min(1, Math.max(0, window.scrollY / bottom)) : 0;
      if (progress.current) progress.current.style.transform = 'scaleX(' + position + ')';
      const threshold = Math.min(window.innerHeight * 0.35, 180);
      let current = 'home';
      for (const id of sectionIds.slice(1)) {
        if (document.getElementById(id)?.getBoundingClientRect().top <= threshold) current = id;
      }
      if (bottom && bottom - window.scrollY <= 2) current = 'contact';
      setActiveSection(current);
    }
    function schedule() {
      if (!frame) frame = window.requestAnimationFrame(update);
    }
    schedule();
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    window.addEventListener('hashchange', schedule);
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(schedule) : null;
    observer?.observe(document.documentElement);
    return () => {
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      window.removeEventListener('hashchange', schedule);
      observer?.disconnect();
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, [preview]);

  useEffect(() => {
    if (!menuOpen) return;
    function closeOnEscape(event) {
      if (event.key === 'Escape') {
        setMenuOpen(false);
        menuButton.current?.focus();
      }
    }
    function closeOnResize(event) {
      if (event.matches) setMenuOpen(false);
    }
    const wide = window.matchMedia('(min-width: 80rem)');
    window.addEventListener('keydown', closeOnEscape);
    wide.addEventListener('change', closeOnResize);
    return () => {
      window.removeEventListener('keydown', closeOnEscape);
      wide.removeEventListener('change', closeOnResize);
    };
  }, [menuOpen]);

  const navLink = ([label, href]) => (
    <a key={href} href={href} aria-current={!preview && activeSection === href.slice(1) ? 'location' : undefined}
      className="arnx-nav-link" onClick={() => setMenuOpen(false)}>{text(label)}</a>
  );

  return (
    <div className="min-h-screen bg-[#f5f3ef] text-[#20201f] [overflow-wrap:anywhere] selection:bg-[#b89b72]/30" onClickCapture={preview ? handleEditClick : undefined}>
      {!preview && <a className="arnx-skip-link" href="#home">Skip to content</a>}
      {!preview && <StartupIntro />}
      <BrandWatermark />
      <header className={(preview ? 'relative' : 'sticky top-0') + ' arnx-glass-header z-50'}>
        <div className="mx-auto flex min-h-20 max-w-7xl items-center justify-between gap-3 px-4 sm:px-6">
          <a href="#home" className="flex min-w-0 items-center gap-3" onClick={() => setMenuOpen(false)}>
            <img src={value("logo-png")} data-arnite-field={editing ? "logo-png" : undefined} alt={value("brand-image-description")} referrerPolicy="no-referrer" className="h-11 w-11 rounded-full object-cover" />
            <span className="text-sm font-black uppercase tracking-[0.2em]">{text("the-studio-arnx")}</span>
          </a>
          <nav aria-label="Primary navigation" className="hidden flex-1 items-center justify-center gap-1 text-sm font-semibold xl:flex">
            {sectionLinks.map(navLink)}
            <Link href="/blog" className="arnx-nav-link">{text("blog")}</Link>
            {navLink(['connect', '#contact'])}
          </nav>
          <Link href="/signin" className="hidden rounded-full border border-black/20 px-4 py-2.5 text-xs font-bold transition hover:border-[#98764e] hover:text-[#806342] sm:inline-flex">{text("sign-in")}</Link>
          <a href={value("https-github-com-justarnavscs")} target="_blank" rel="noreferrer" className="hidden items-center gap-2 rounded-full bg-[#252421] px-4 py-2.5 text-xs font-bold text-white transition hover:bg-[#98764e] sm:inline-flex">
            <Code2 size={15} />{" "}{text("github")}{" "}<ArrowUpRight size={14} />
          </a>
          <button
            type="button"
            ref={menuButton}
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-black/10 xl:hidden"
            aria-controls="arnx-mobile-nav"
            aria-label={menuOpen ? 'Close navigation' : 'Open navigation'}
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen((open) => !open)}
          >
            {menuOpen ? <X size={20} /> : <Menu size={20} />}
          </button>
        </div>
        {menuOpen && (
          <nav id="arnx-mobile-nav" aria-label="Mobile navigation" className="arnx-mobile-nav border-t border-black/10 px-4 py-4 xl:hidden">
            <div className="mx-auto flex max-w-7xl flex-col gap-1 text-sm font-bold">
              {[...sectionLinks, ['connect', '#contact']].map(navLink)}
              <Link href="/blog" className="arnx-nav-link" onClick={() => setMenuOpen(false)}>{text("blog")}</Link>
              <Link href="/signin" className="arnx-nav-link" onClick={() => setMenuOpen(false)}>{text("sign-in")}</Link>
              <a href={value("https-github-com-justarnavscs")} target="_blank" rel="noreferrer" className="inline-flex w-fit items-center gap-2 text-[#98764e]">{text("github")}{" "}<ArrowUpRight size={14} />
              </a>
            </div>
          </nav>
        )}
        {!preview && <div className="arnx-progress-track" aria-hidden="true"><div ref={progress} /></div>}
      </header>

      <main id="home" tabIndex={-1} className="relative z-10">
        <section className="relative overflow-hidden border-b border-black/10">
          <div className="pointer-events-none absolute -right-24 -top-24 h-[32rem] w-[32rem] rounded-full bg-[#c5a77f]/20 blur-3xl" />
          <div className="mx-auto grid min-h-[680px] max-w-7xl items-center gap-14 px-6 py-24 lg:grid-cols-[1.3fr_.7fr]">
            <motion.div initial={{opacity:0,y:24}} animate={{opacity:1,y:0}} transition={{duration:.7}}>
              <p className="mb-7 inline-flex items-center gap-2 rounded-full border border-[#b89b72]/50 bg-white/60 px-4 py-2 text-[11px] font-bold uppercase tracking-[.22em] text-[#806342]">
                <span className="h-2 w-2 rounded-full bg-[#9b805e]" />{" "}{text("student-entrepreneur-programmer-writer")}</p>
              <h1 className="max-w-4xl text-5xl font-black leading-[1.04] tracking-[-.055em] sm:text-6xl lg:text-7xl">{text("arnav-agarwal")}</h1>
              <div className="mt-7 grid gap-5" aria-label={value('arnav-agarwal') + '’s public links'}>
                <section aria-labelledby="profile-socials-heading">
                  <h2 id="profile-socials-heading" className="text-xs font-bold uppercase tracking-[.2em] text-[#686059]">{text("find-me-online")}</h2>
                  <ul className="mt-2 flex flex-wrap gap-2">
                    {socialFields.map((social) => (
                      <li key={social.name}>
                        <a href={value(social.href)} aria-label={value(social.name)} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center rounded-full border border-[#d9cbb9] bg-[#faf7f2] px-3.5 text-sm font-semibold text-[#302821] transition hover:border-[#98764e] hover:bg-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#806342]">{text(social.shortLabel)}</a>
                      </li>
                    ))}
                  </ul>
                </section>
                <section aria-labelledby="profile-books-heading">
                  <h2 id="profile-books-heading" className="text-xs font-bold uppercase tracking-[.2em] text-[#686059]">{text("books-on-google-play")}</h2>
                  <ul className="mt-2 grid grid-cols-1 gap-2 min-[360px]:grid-cols-2">
                    {bookFields.map((book) => (
                      <li key={book.url} className="min-w-0">
                        <a href={value(book.url)} target="_blank" rel="noopener noreferrer" className="flex h-full min-h-11 items-center rounded-xl border border-[#e1d6c9] bg-[#faf7f2] px-3 py-2 text-sm font-semibold leading-snug text-[#302821] transition hover:border-[#98764e] hover:bg-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#806342]">{text(book.title)}</a>
                      </li>
                    ))}
                  </ul>
                </section>
              </div>
              <p className="mt-8 max-w-2xl text-lg leading-8 text-[#68645e]">{text("i-m-an-author-and-programmer-from-ranchi-india-a")}</p>
              <div className="mt-10 flex flex-wrap gap-4">
                <a href="#projects" className="inline-flex items-center gap-3 rounded-full bg-[#252421] px-7 py-4 text-sm font-bold text-white transition hover:bg-[#98764e]">{text("explore-my-work")}{" "}<ArrowUpRight size={17}/></a>
                <a href="#about" className="rounded-full border border-black/20 px-7 py-4 text-sm font-bold transition hover:border-[#98764e] hover:text-[#806342]">{text("get-to-know-me")}</a>
              </div>
            </motion.div>
            <motion.div initial={{opacity:0,scale:.94}} animate={{opacity:1,scale:1}} transition={{duration:.8,delay:.15}} className="relative mx-auto flex w-full max-w-md items-center justify-center">
              <div className="absolute aspect-square w-full rounded-full border border-[#b89b72]/40" />
              <div className="absolute aspect-[4/5] w-[78%] rotate-[-8deg] rounded-[2rem] border border-black/10 bg-gradient-to-br from-white/80 to-[#d8c3a6]/60 shadow-2xl" />
              <div className="relative flex aspect-[4/5] w-[78%] rotate-[3deg] flex-col items-center justify-center rounded-[2rem] border border-white/70 bg-[#e9dfd1] p-8 text-center shadow-xl">
                <SpinningCoin className="mb-8 h-32 w-32" />
                <p className="text-xs font-bold uppercase tracking-[.35em] text-[#8d7659]">{text("logic-in-every-layer")}</p>
                <div className="mt-6 h-px w-16 bg-[#b89b72]" />
                <p className="mt-6 font-serif text-2xl italic text-[#4a433a]">{text("ideas-into-impact")}</p>
              </div>
            </motion.div>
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
              {skills.map(({icon:Icon,title,text:copyKey},i)=>(
                <motion.article key={title} initial={{opacity:0,y:18}} whileInView={{opacity:1,y:0}} viewport={{once:true}} transition={{delay:i*.08}} className="rounded-2xl border border-black/10 bg-[#f8f6f2] p-7 transition hover:-translate-y-1 hover:shadow-xl">
                  <div className="mb-8 flex h-12 w-12 items-center justify-center rounded-xl bg-[#e7dac8] text-[#806342]"><Icon size={23}/></div>
                  <h3 className="text-lg font-extrabold">{text(title)}</h3>
                  <p className="mt-3 text-sm leading-7 text-[#68645e]">{text(copyKey)}</p>
                </motion.article>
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

        <section id="projects" className="mx-auto max-w-7xl scroll-mt-24 px-6 py-24">
          <p className="text-xs font-bold uppercase tracking-[.25em] text-[#98764e]">{text("04-projects")}</p>
          <h2 className="mt-5 text-4xl font-black tracking-tight sm:text-5xl">{text("selected")}{" "}<span className="font-serif font-medium italic text-[#98764e]">{text("work")}</span></h2>
          <article id="shopx-trp" aria-labelledby="shopx-title" className="mt-8 scroll-mt-24 rounded-[2rem] border border-black/10 bg-white/50 p-5 sm:mt-10 sm:p-10">
            <div className="flex flex-col items-start justify-between gap-5 md:flex-row md:items-center md:gap-8">
              <div className="max-w-xl">
                <p className="text-xs font-bold uppercase tracking-[.18em] text-[#806342]">{text("featured-repository")}</p>
                <h3 id="shopx-title" className="mt-3 text-2xl font-black sm:text-3xl">{text("shopx-trp")}</h3>
                <p className="mt-3 text-sm leading-7 text-[#68645e]">{text("open-source-retail-billing-inventory-and-bookkee")}</p>
              </div>
              <div className="flex w-full flex-wrap gap-2 md:w-auto md:shrink-0 md:flex-col">
                <a href={value("https-shopx-trp-vercel-app")} className="inline-flex min-h-11 max-w-full items-center justify-center gap-2 rounded-full bg-[#252421] px-4 py-3 text-sm font-bold text-white transition hover:bg-[#6d5438] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#806342] sm:px-6">{text("open-solo-web-app")}{" "}<ArrowUpRight aria-hidden="true" size={16} className="shrink-0" /></a>
                <a href={value("https-github-com-justarnavscs-shopx-trp-choose-y")} className="inline-flex min-h-11 max-w-full items-center justify-center gap-2 rounded-full border border-black/20 px-4 py-3 text-sm font-bold text-[#252421] transition hover:border-[#806342] hover:text-[#6d5438] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#806342] sm:px-6">{text("view-shopx-trp-on-github")}{" "}<ArrowUpRight aria-hidden="true" size={16} className="shrink-0" /></a>
              </div>
            </div>
          </article>
          <article className="mt-6 flex flex-col items-start justify-between gap-2 px-2 sm:flex-row sm:items-center sm:gap-6 sm:px-5">
            <div>
              <h3 className="text-lg font-extrabold">{text("jarvis-i-robot")}</h3>
              <p className="mt-1 text-sm leading-6 text-[#68645e]">{text("a-humanoid-robotics-collaboration-with-voice-int")}</p>
            </div>
            <a href={value("projects-jarvis-html")} className="inline-flex min-h-11 shrink-0 items-center gap-2 text-sm font-bold text-[#806342] underline decoration-[#b89b72] underline-offset-4 hover:text-[#252421] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#806342]">{text("read-the-jarvis-project-notes")}{" "}<ArrowUpRight aria-hidden="true" size={14} className="shrink-0" /></a>
          </article>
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
              <ol className="mt-6 grid gap-3 sm:grid-cols-2">
                {bookFields.map((book, index) => <li key={book.url} className="flex gap-3 border-b border-black/10 pb-3 text-sm leading-6 text-[#4f4a43]"><span className="font-bold text-[#98764e]">{String(index + 1).padStart(2, '0')}</span><a href={value(book.url)} target="_blank" rel="noopener noreferrer" className="underline decoration-[#b89b72] underline-offset-4 hover:text-[#806342]">{text(book.title)}</a></li>)}
              </ol>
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
              <a href="/privacy" className="inline-flex min-h-11 items-center underline underline-offset-4 hover:text-white">Privacy &amp; Data Collection</a>
              <a href="/browser-notifications" className="inline-flex min-h-11 items-center underline underline-offset-4 hover:text-white">Browser notifications</a>
              <a href="/terms" className="inline-flex min-h-11 items-center underline underline-offset-4 hover:text-white">Terms of Use</a>
            </nav>
            <p>{text("built-and-run-by-arnav-agarwal")}</p>
          </div>
        </div>
      </footer>
    </div>
  );
}
