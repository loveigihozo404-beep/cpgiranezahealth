function HomeEmergency() { const home = useSiteContent('content.home', HOME_DEFAULTS); const media = useSiteContent('content.media', MEDIA_DEFAULTS); return <><section className="home-emergency-hero"><div className="container home-emergency-grid"><div className="home-emergency-copy"><div className="eyebrow"><span className="eyebrow-dot" /> {home.heroEyebrow}</div><h1>{home.heroTitle}</h1><p>{home.heroText}</p><div className="hero-actions"><Link className="button button-primary" to={home.primaryCtaHref}>{home.primaryCtaLabel} <ArrowRight size={17} /></Link><Link className="button button-light" to={home.secondaryCtaHref}>{home.secondaryCtaLabel} <MessageCircle size={16} /></Link></div><div className="home-trust-row"><span><CheckCircle2 size={17} /> Practice-led learning</span><span><ShieldCheck size={17} /> Safety-first care</span></div></div><div className="home-emergency-image"><img src={home.heroImage} alt="Doctors providing emergency first aid to a patient" /><div className="home-emergency-badge"><HeartPulse size={18} /><span><strong>{home.badgeTitle}</strong><small>{home.badgeText}</small></span></div></div></div></section><section className="home-stat-strip"><div className="container home-stat-grid"><div><strong>24/7</strong><span>Emergency mindset</span></div><div><strong>4</strong><span>Learning pathways</span></div><div><strong>1:1</strong><span>Human-centred support</span></div><div><strong>Carepath International Health Academy</strong><span>Care with purpose</span></div></div></section><section className="section home-response-section"><div className="container"><SectionHeading eyebrow="Care in action" title="Prepared people make safer communities." text="From a first response to continued recovery, our work connects practical skills with compassionate decisions." /><div className="home-story-grid"><article className="home-story-card home-story-wide"><img src={media.homeStoryEmergency} alt="Healthcare professionals assisting a patient in a hospital" /><div><span className="kicker">Emergency response</span><h3>Training for the first critical minutes.</h3><p>Learn how to assess, respond and communicate clearly when someone needs immediate help.</p><Link className="card-link" to="/courses/advanced-first-aid">Explore first aid <ArrowRight size={15} /></Link></div></article><article className="home-story-card"><img src={media.homeStoryCare} alt="Doctor listening to a patient" /><div><span className="kicker">Dignified support</span><h3>Care that sees the person.</h3><p>Support for families, patients and care professionals at every stage.</p><Link className="card-link" to="/home-care">Explore home care <ArrowRight size={15} /></Link></div></article><article className="home-story-card"><img src={media.homeStorySkills} alt="Doctor preparing medical equipment" /><div><span className="kicker">Clinical confidence</span><h3>Skills you can carry forward.</h3><p>Build reliable habits through guided, practice-led learning.</p><Link className="card-link" to="/courses">View programs <ArrowRight size={15} /></Link></div></article></div></div></section><section className="home-hospital-band"><div className="container home-hospital-inner"><div><div className="eyebrow">First Aid Emergency Hospital</div><h2>Clear roles. Fast response. Better outcomes.</h2><p>A professional visual home for emergency readiness, healthcare training and the people who need help first.</p></div><Link className="button button-primary" to="/contact">Connect with Carepath International Health Academy <ArrowRight size={17} /></Link></div></section><CTA /></> }

import { Fragment, lazy, Suspense, useEffect, useRef, useState, type CSSProperties } from 'react'
import { Link, Navigate, NavLink, Route, Routes, useLocation, useNavigate, useParams } from 'react-router-dom'
import { ArrowRight, Award, Bell, BookOpen, CalendarDays, CheckCircle2, ChevronDown, ClipboardList, Clock3, Compass, Download, Eye, FileText, HeartPulse, Home as HomeIcon, LayoutDashboard, LogOut, Mail, Menu, MessageCircle, Phone, Search, Settings, ShieldCheck, Stethoscope, Target, UserRound, Users, X } from 'lucide-react'
import { FaFacebookF, FaInstagram, FaLinkedinIn, FaTiktok, FaWhatsapp, FaXTwitter } from 'react-icons/fa6'
import { isAdminRole, isApiConfigured, apiClient, fetchCourseMaterialFile, getCourseMaterialInfo, getCurrentProfile, getProfileByUserId, type CourseMaterialInfo, type Profile } from './lib/apiClient'
import { PasswordField } from './components/PasswordField'
import GoogleSignInButton from './components/GoogleSignInButton'
import FileUploader from './components/FileUploader'
import AiAssistant from './components/AiAssistant'
import { ThemeToggle } from './components/ThemeToggle'
import { createPrivateFileUrl, type UploadedFile } from './lib/storage'
import { admissionsMenuLinks } from './admissions/AdmissionsShared'
import { AdmissionsLanding, AdmissionsPostgraduate, AdmissionsUndergraduate } from './admissions/AdmissionsPages'
import { AdmissionsEntryRequirements, AdmissionsFAQPage, AdmissionsHowToApply, AdmissionsImportantDates } from './admissions/AdmissionsInfo'
import AdmissionsApply from './admissions/AdmissionsApply'
import AdmissionsStatus from './admissions/AdmissionsStatus'
import './course-download.css'
import { HOME_DEFAULTS, ABOUT_DEFAULTS, HOMECARE_DEFAULTS, CONTACT_DEFAULTS, FOOTER_DEFAULTS, FAQ_DEFAULTS, ENROLL_DEFAULTS, PARTNERS_DEFAULTS, BRAND_DEFAULTS, MEDIA_DEFAULTS, useSiteContent, type ContactContent, type MediaContent } from './lib/siteContent'

const AdminPortal = lazy(() => import('./AdminPortal'))

type Course = { id: string | number; slug: string; title: string; category: string; description: string; duration: string; price: string; image: string; featured?: boolean; seats: number }

const defaultCourseImage = MEDIA_DEFAULTS.courseFallback

function siteMediaStyles(media: MediaContent): CSSProperties {
  const styles = Object.fromEntries(
    Object.entries(media).map(([key, value]) => {
      const cssKey = `--site-media-${key.replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`)}`
      if (!value.trim()) return [cssKey, 'none']
      try {
        const url = new URL(value, window.location.origin)
        if (!['http:', 'https:'].includes(url.protocol) || value.trim().startsWith('//')) return [cssKey, 'none']
        const safeUrl = url.href.replace(/["'()\\]/g, character => encodeURIComponent(character))
        return [cssKey, `url("${safeUrl}")`]
      } catch {
        return [cssKey, 'none']
      }
    }),
  )
  return styles as CSSProperties
}

type CountryOption = { code: string; name: string; dialCode: string; flag: string; searchText: string }
const defaultCountry: CountryOption = { code: 'RW', name: 'Rwanda', dialCode: '+250', flag: '🇷🇼', searchText: 'rwanda rw rwa +250 republic of rwanda' }

const searchCountryOptions = (query: string, countryOptions: CountryOption[]) => {
  const normalizedQuery = query.trim().toLowerCase()
  if (!normalizedQuery) return countryOptions
  const score = (country: CountryOption) => {
    if (country.name.toLowerCase() === normalizedQuery || country.code.toLowerCase() === normalizedQuery || country.dialCode === normalizedQuery) return 0
    if (country.name.toLowerCase().startsWith(normalizedQuery) || country.code.toLowerCase().startsWith(normalizedQuery)) return 1
    return 2
  }
  return countryOptions.filter((country) => country.searchText.includes(normalizedQuery)).sort((first, second) => score(first) - score(second) || first.name.localeCompare(second.name))
}

const formatLocalPhoneNumber = (value: string) => {
  const digits = value.replace(/\D/g, '').slice(0, 12)
  if (digits.length <= 3) return digits
  if (digits.length <= 6) return `${digits.slice(0, 3)} ${digits.slice(3)}`
  if (digits.length <= 9) return `${digits.slice(0, 3)} ${digits.slice(3, 6)} ${digits.slice(6)}`
  return `${digits.slice(0, 3)} ${digits.slice(3, 6)} ${digits.slice(6, 9)} ${digits.slice(9)}`
}

const formatPhoneNumber = (dialCode: string, value: string) => {
  const digits = value.replace(/\D/g, '')
  return digits ? `${dialCode}${digits}` : ''
}

function courseCategoryLabel(course: { category?: string; category_id?: string | null; course_categories?: { name?: string | null } | null }): string {
  return course.category || course.course_categories?.name || 'Learning program'
}

type PublicCourseRow = Pick<Course, 'id' | 'slug' | 'title' | 'description' | 'duration' | 'price'> & {
  category?: string
  category_id?: string | null
  course_categories?: { name?: string | null; slug?: string | null } | null
  image_url?: string | null
  is_featured?: boolean | number
}

async function fetchPublishedPublicCourses(): Promise<Course[]> {
  if (!apiClient || !isApiConfigured) {
    throw new Error('The PHP API is unavailable. Check the backend URL configuration.')
  }

  const { data, error } = await apiClient
    .from('courses')
    .select('id,title,slug,description,duration,price,image_url,is_featured,is_published,category_id,course_categories(name,slug)')
    .eq('is_published', true)
    .order('created_at', { ascending: false })

  if (error) throw error

  return ((data ?? []) as PublicCourseRow[]).map((course) => ({
    id: course.id,
    slug: course.slug,
    title: course.title,
    category: courseCategoryLabel(course),
    description: course.description,
    duration: course.duration,
    price: `RWF ${Number(course.price ?? 0).toLocaleString()}`,
    image: course.image_url || defaultCourseImage,
    featured: Boolean(course.is_featured),
    seats: 0,
  }))
}

async function fetchPublishedPublicCourse(slug: string): Promise<Course | null> {
  if (!apiClient || !isApiConfigured) {
    throw new Error('The PHP API is unavailable. Check the backend URL configuration.')
  }

  const { data, error } = await apiClient
    .from('courses')
    .select('id,title,slug,description,duration,price,image_url,is_featured,is_published,category_id,course_categories(name,slug)')
    .eq('slug', slug.replace(/-+$/, ''))
    .eq('is_published', true)
    .maybeSingle()

  if (error) throw error
  if (!data) return null

  return {
    id: data.id,
    slug: data.slug,
    title: data.title,
    category: courseCategoryLabel(data as { category?: string; category_id?: string | null; course_categories?: { name?: string | null } | null }),
    description: data.description,
    duration: data.duration,
    price: `RWF ${Number(data.price ?? 0).toLocaleString()}`,
    image: data.image_url || defaultCourseImage,
    featured: Boolean(data.is_featured),
    seats: 0,
  }
}

function App() {
  return <Routes><Route path="*" element={<SiteLayout />} /></Routes>
}
export default App

function SiteLayout() {
  const [menuOpen, setMenuOpen] = useState(false)
  const [admissionsOpen, setAdmissionsOpen] = useState(false)
  const brand = useSiteContent('brand', BRAND_DEFAULTS)
  const media = useSiteContent('content.media', MEDIA_DEFAULTS)
  const location = useLocation()
  const links = [['Home', '/'], ['Home Care', '/home-care'], ['Courses', '/courses'], ['Enroll', '/register'], ['Careers', '/careers'], ['About', '/about'], ['News', '/news'], ['Contact', '/contact']]
  const isActive = (path: string) => location.pathname === path || location.pathname.startsWith(`${path}/`)
  const closeMenus = () => { setMenuOpen(false); setAdmissionsOpen(false) }
  const admissionsRef = useRef<HTMLDivElement>(null)
  // Close the mobile menu / admissions dropdown whenever the route changes.
  useEffect(() => { setAdmissionsOpen(false) }, [location.pathname])
  // Close the admissions dropdown when clicking anywhere outside it.
  useEffect(() => {
    if (!admissionsOpen) return
    const handlePointerDown = (event: PointerEvent) => {
      if (admissionsRef.current && !admissionsRef.current.contains(event.target as Node)) setAdmissionsOpen(false)
    }
    document.addEventListener('pointerdown', handlePointerDown)
    return () => document.removeEventListener('pointerdown', handlePointerDown)
  }, [admissionsOpen])
  const isAdminRoute = location.pathname.startsWith('/admin')
  return <div className={`app-shell ${isAdminRoute ? 'admin-site-shell' : ''}`} style={siteMediaStyles(media)}>
    {!isAdminRoute && <header className="topbar"><div className="container nav-wrap">
      <Link to="/" className="brand" onClick={closeMenus}>{brand.logoUrl ? <img className="brand-logo-img" src={brand.logoUrl} alt="Carepath International Health Academy" /> : <span className="brand-mark"><HeartPulse size={21} /></span>}<span>Carepath International Health Academy</span></Link>
      <nav className={`main-nav ${menuOpen ? 'open' : ''}`}>{links.map(([label, path]) => <Fragment key={path}>
        <Link className={isActive(path) ? 'active' : ''} to={path} onClick={closeMenus}>{label}</Link>
        {path === '/courses' && <div ref={admissionsRef} className={`nav-dropdown ${admissionsOpen ? 'open' : ''}`}>
          <button type="button" className={`nav-dropdown-trigger ${isActive('/admissions') ? 'active' : ''}`} aria-haspopup="true" aria-expanded={admissionsOpen} onClick={() => setAdmissionsOpen(!admissionsOpen)}>Admissions <ChevronDown size={15} /></button>
          <div className="nav-dropdown-menu">{admissionsMenuLinks.map(([itemLabel, itemPath]) => <Link key={itemPath} className={isActive(itemPath) ? 'active' : ''} to={itemPath} onClick={closeMenus}>{itemLabel}</Link>)}</div>
        </div>}
      </Fragment>)}</nav>
      <ThemeToggle />
      <button className="icon-button menu-button" aria-label="Toggle navigation" onClick={() => setMenuOpen(!menuOpen)}>{menuOpen ? <X /> : <Menu />}</button>
    </div></header>}
    <main><Routes><Route path="/" element={<HomeEmergency />} /><Route path="/about" element={<About />} /><Route path="/vision" element={<InfoPage eyebrow="Our direction" title="A healthier future is built through capable people." text="We are shaping a culture where practical competence and compassionate care grow together." />} /><Route path="/values" element={<InfoPage eyebrow="What guides us" title="Care with clarity. Learning with purpose." text="Respect, safety, accountability and community impact guide every learning experience." />} /><Route path="/courses" element={<Courses />} /><Route path="/courses/:slug" element={<CourseDetail />} /><Route path="/checkout" element={<CourseCheckout />} /><Route path="/home-care" element={<HomeCare />} /><Route path="/careers" element={<Careers />} /><Route path="/careers/:slug" element={<JobDetail />} /><Route path="/news" element={<News />} /><Route path="/news/:slug" element={<Article />} /><Route path="/gallery" element={<Gallery />} /><Route path="/contact" element={<Contact />} /><Route path="/faq" element={<FAQ />} /><Route path="/partnership" element={<Partnership />} /><Route path="/verify-certificate" element={<VerifyCertificate />} /><Route path="/admissions" element={<AdmissionsLanding />} /><Route path="/admissions/undergraduate" element={<AdmissionsUndergraduate />} /><Route path="/admissions/postgraduate" element={<AdmissionsPostgraduate />} /><Route path="/admissions/entry-requirements" element={<AdmissionsEntryRequirements />} /><Route path="/admissions/how-to-apply" element={<AdmissionsHowToApply />} /><Route path="/admissions/important-dates" element={<AdmissionsImportantDates />} /><Route path="/admissions/faq" element={<AdmissionsFAQPage />} /><Route path="/admissions/apply" element={<AdmissionsApply />} /><Route path="/admissions/status" element={<AdmissionsStatus />} /><Route path="/login" element={<AuthFlow mode="login" />} /><Route path="/register" element={<AuthFlow mode="register" />} /><Route path="/forgot-password" element={<AuthFlow mode="forgot" />} /><Route path="/reset-password" element={<ResetPassword />} /><Route path="/verify-email" element={<VerifyEmail />} /><Route path="/dashboard/*" element={<Dashboard />} /><Route path="/admin" element={<Admin />} /><Route path="*" element={<NotFound />} /></Routes></main>
    <SocialLinks /><Footer />
    <AiAssistant />
  </div>
}

function SectionHeading({ eyebrow, title, text, link, href }: { eyebrow: string; title: string; text: string; link?: string; href?: string }) { return <div className="section-heading"><div><div className="eyebrow">{eyebrow}</div><h2>{title}</h2><p>{text}</p></div>{link && href && <Link className="text-link heading-link" to={href}>{link} <ArrowRight size={16} /></Link>}</div> }
function createCourseOverviewPdf(course: Course): Blob {
  const ascii = (value: string) => value.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^\x20-\x7E]/g, ' ').replace(/\s+/g, ' ').trim()
  const wrap = (value: string, width: number) => {
    const words = ascii(value).split(' ')
    const lines: string[] = []
    let line = ''
    for (const word of words) {
      const next = line ? line + ' ' + word : word
      if (next.length > width && line) { lines.push(line); line = word }
      else line = next
    }
    if (line) lines.push(line)
    return lines
  }
  const lines = [
    'Carepath International Health Academy',
    'COURSE OVERVIEW',
    '',
    'Course: ' + ascii(course.title),
    'Category: ' + ascii(course.category),
    'Duration: ' + ascii(course.duration),
    'Course fee: ' + ascii(course.price),
    '',
    'COURSE DESCRIPTION',
    ...wrap(course.description, 88),
    '',
    'ABOUT THIS DOCUMENT',
    ...wrap('This downloadable document is an overview generated from the course information published by Carepath International Health Academy. It contains the course title, category, duration, fee and published description. It is not a complete training manual, clinical protocol, qualification or certificate.', 88),
    '',
    'For full lessons, practical activities and official learning materials, contact Carepath International Health Academy.',
    '',
    'Website: https://www.cpgiranezahealth.rw',
  ]
  const pages: string[][] = []
  for (let i = 0; i < lines.length; i += 48) pages.push(lines.slice(i, i + 48))
  const objects: string[] = []
  const pageIds = pages.map((_, i) => 4 + i * 2)
  objects[1] = '<< /Type /Catalog /Pages 2 0 R >>'
  objects[2] = '<< /Type /Pages /Kids [' + pageIds.map(id => id + ' 0 R').join(' ') + '] /Count ' + pages.length + ' >>'
  objects[3] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'
  pages.forEach((page, i) => {
    const pageId = pageIds[i]
    const contentId = pageId + 1
    const commands = ['BT', '/F1 10 Tf', '50 790 Td', '14 TL']
    page.forEach((line, index) => {
      const safe = ascii(line).replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)')
      if (index === 0 && i === 0) commands.push('/F1 15 Tf')
      else if (index === 1 && i === 0) commands.push('/F1 12 Tf')
      else if (index === 2 && i === 0) commands.push('/F1 10 Tf')
      commands.push('(' + safe + ') Tj', 'T*')
    })
    commands.push('ET')
    const stream = commands.join('\n')
    objects[pageId] = '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents ' + contentId + ' 0 R >>'
    objects[contentId] = '<< /Length ' + stream.length + ' >>\nstream\n' + stream + '\nendstream'
  })
  let pdf = '%PDF-1.4\n'
  const offsets = [0]
  for (let id = 1; id < objects.length; id++) {
    offsets[id] = pdf.length
    pdf += id + ' 0 obj\n' + objects[id] + '\nendobj\n'
  }
  const xrefOffset = pdf.length
  pdf += 'xref\n0 ' + objects.length + '\n0000000000 65535 f \n'
  for (let id = 1; id < objects.length; id++) pdf += String(offsets[id]).padStart(10, '0') + ' 00000 n \n'
  pdf += 'trailer\n<< /Size ' + objects.length + ' /Root 1 0 R >>\nstartxref\n' + xrefOffset + '\n%%EOF'
  return new Blob([pdf], { type: 'application/pdf' })
}

function CourseCard({ course }: { course: Course }) {
  const [material, setMaterial] = useState<CourseMaterialInfo | null>(null)
  const [materialCheckFailed, setMaterialCheckFailed] = useState(false)
  const [downloading, setDownloading] = useState(false)
  const [downloadError, setDownloadError] = useState('')

  useEffect(() => {
    let active = true
    setMaterial(null)
    setMaterialCheckFailed(false)
    setDownloadError('')
    getCourseMaterialInfo(course.slug)
      .then(info => { if (active) setMaterial(info) })
      .catch(() => { if (active) setMaterialCheckFailed(true) })
    return () => { active = false }
  }, [course.slug])

  async function downloadCourse() {
    setDownloading(true)
    setDownloadError('')
    try {
      if (material?.available) {
        const file = await fetchCourseMaterialFile(course.slug, true)
        const url = URL.createObjectURL(file)
        const link = document.createElement('a')
        link.href = url
        link.download = material.name || `${course.slug}-course-material`
        document.body.appendChild(link)
        link.click()
        link.remove()
        window.setTimeout(() => URL.revokeObjectURL(url), 60000)
      } else {
        const file = createCourseOverviewPdf(course)
        const url = URL.createObjectURL(file)
        const link = document.createElement('a')
        link.href = url
        link.download = `${course.slug}-course-overview.pdf`
        document.body.appendChild(link)
        link.click()
        link.remove()
        window.setTimeout(() => URL.revokeObjectURL(url), 60000)
      }
    } catch (error: unknown) {
      setDownloadError(error instanceof Error ? error.message : 'Course document could not be downloaded. Please try again.')
    } finally {
      setDownloading(false)
    }
  }

  return <article className="course-card"><div className="course-image"><img src={course.image} alt={course.title} />{course.featured && <span className="badge">Featured</span>}</div><div className="course-content"><span className="kicker">{course.category}</span><h3>{course.title}</h3><p>{course.description}</p><div className="course-meta"><span><Clock3 size={15} /> {course.duration}</span><span>{course.price}</span></div><div className="course-card-actions"><Link className="card-link" to={`/checkout?course=${encodeURIComponent(course.slug)}`}>View program <ArrowRight size={15} /></Link><button type="button" className="button button-primary course-download-button" disabled={downloading} onClick={downloadCourse} title={material?.available ? 'Download the official course material' : 'Download a PDF overview of this course'}><Download size={15} /> {downloading ? 'Preparing...' : material?.available ? 'Download Course' : 'Download Overview PDF'}</button></div>{materialCheckFailed && <p className="course-download-error" role="status">Course document availability could not be checked. Open the program details to try again.</p>}{downloadError && <p className="course-download-error" role="alert">{downloadError}</p>}</div></article>
}
function About() { const about = useSiteContent('content.about', ABOUT_DEFAULTS); return <><InfoPage eyebrow={about.eyebrow} title={about.title} text={about.text} image={about.image || undefined} values={about.values} />{(about.mission || about.vision) && <section className="section"><div className="container"><div className="about-mv-grid">{about.mission && <article className="about-mv-card"><span className="about-mv-icon"><Compass size={24} /></span><h3>Our mission</h3><p>{about.mission}</p></article>}{about.vision && <article className="about-mv-card"><span className="about-mv-icon"><Target size={24} /></span><h3>Our vision</h3><p>{about.vision}</p></article>}</div></div></section>}{about.leadership.length > 0 && <section className="section soft"><div className="container"><div className="section-heading"><div><div className="eyebrow">Leadership &amp; team</div><h2>The people guiding our care.</h2></div></div><div className="leadership-grid">{about.leadership.map((person, index) => <article className="leadership-card" key={`${person.name}-${index}`}>{person.image ? <img className="leadership-photo" src={person.image} alt={`Portrait of ${person.name}`} loading="lazy" /> : <span className="leadership-avatar"><UserRound size={22} /></span>}<strong>{person.name}</strong><small>{person.role}</small></article>)}</div></div></section>}</> }
function InfoPage({ eyebrow, title, text, image, values }: { eyebrow: string; title: string; text: string; image?: string; values?: Array<{ title: string; text: string }> }) { const valueIcons = [Stethoscope, HeartPulse, Award]; const items = values && values.length ? values : [{ title: 'Practical excellence', text: 'Learning designed around confident decisions, clear communication and safe routines.' }, { title: 'Human at the centre', text: 'Every learner, client and family deserves patience, dignity and respect.' }, { title: 'Visible progress', text: 'Trackable learning pathways that help people keep moving forward.' }]; return <PageIntro eyebrow={eyebrow} title={title} text={text}>{image && <img className="wide-page-image" src={image} alt="Healthcare learning in practice" />}<div className="values-grid">{items.map((value, i) => { const Icon = valueIcons[i % valueIcons.length]; return <div key={value.title}><Icon /><h3>{value.title}</h3><p>{value.text}</p></div> })}</div></PageIntro> }
function PageIntro({ eyebrow, title, text, children, variant = '' }: { eyebrow: string; title: string; text: string; children?: React.ReactNode; variant?: string }) { return <section className={`page-intro ${variant}`}><div className="container narrow"><div className="eyebrow">{eyebrow}</div><h1>{title}</h1><p className="lead">{text}</p>{children}</div></section> }
function Courses() {
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState('All programs')
  const [availableCourses, setAvailableCourses] = useState<Course[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let active = true
    setLoading(true)
    setError(null)

    fetchPublishedPublicCourses()
      .then((courses) => {
        if (active) setAvailableCourses(courses)
      })
      .catch((err) => {
        if (active) {
          setAvailableCourses([])
          setError(err instanceof Error ? err.message : 'Unable to load public courses.')
        }
      })
      .finally(() => {
        if (active) setLoading(false)
      })

    return () => { active = false }
  }, [])

  const categories = ['All programs', ...new Set(availableCourses.map((course) => course.category))]
  const filtered = availableCourses.filter((course) => {
    const matchesCategory = category === 'All programs' || course.category === category
    const haystack = `${course.title} ${course.description} ${course.category}`.toLowerCase()
    return matchesCategory && haystack.includes(query.toLowerCase())
  })

  return <>
    <PageIntro variant="courses-intro" eyebrow="Learning pathways" title="Programs that move with your ambition." text="Choose a focused pathway, build practical confidence and keep growing with Carepath International Health Academy." />
    <section className="section courses-section">
      <div className="container">
        <div className="catalog-summary">
          <div><span className="catalog-pill">All programs</span><h2>Explore every learning pathway</h2></div>
          <div className="catalog-metrics">
            <span><strong>{availableCourses.length}</strong> courses</span>
            <span><strong>{new Set(availableCourses.map((course) => course.category)).size}</strong> categories</span>
          </div>
        </div>

        <div className="filter-bar">
          <label className="search-field">
            <Search size={18} />
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search programs" />
          </label>
          <select value={category} onChange={(e) => setCategory(e.target.value)}>
            {categories.map((option) => <option key={option} value={option}>{option}</option>)}
          </select>
        </div>

        {loading ? <div className="admin-empty"><p>Loading courses…</p></div> : error ? <div className="admin-empty"><p>{error}</p></div> : filtered.length === 0 ? <EmptyState text="No programs match that search." /> : <div className="course-grid">{filtered.map((course) => <CourseCard key={String(course.id)} course={course} />)}</div>}
      </div>
    </section>
  </>
}
function CourseCheckout() {
  const navigate = useNavigate()
  const location = useLocation()
  const slug = new URLSearchParams(location.search).get('course') || ''
  const [course, setCourse] = useState<Course | null>(null)
  const [profile, setProfile] = useState<Profile | null>(null)
  const [phone, setPhone] = useState('')
  const [loading, setLoading] = useState(true)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [network, setNetwork] = useState<'MTN_MOMO' | 'AIRTEL_MONEY' | ''>('')
  const [activePaymentId, setActivePaymentId] = useState('')
  const [paymentEnrollmentId, setPaymentEnrollmentId] = useState('')
  useEffect(() => {
    let active = true
    async function load() {
      if (!slug) { setError('Choose a program before continuing.'); setLoading(false); return }
      try {
        const [currentProfile, selectedCourse] = await Promise.all([getCurrentProfile(), fetchPublishedPublicCourse(slug)])
        if (!active) return
        if (!currentProfile) {
          navigate(`/login?next=${encodeURIComponent(`/checkout?course=${slug}`)}`, { replace: true })
          return
        }
        if (!selectedCourse) { setError('This program is not currently available.'); return }
        setCourse(selectedCourse)
        if (isAdminRole(currentProfile.role)) {
          setError('You are signed in with an Admin account. To pay and study this course, sign in with a Student account.')
          return
        }
        setProfile(currentProfile)
        setPhone(currentProfile.phone || '')
      } catch (loadError: unknown) {
        if (active) setError(loadError instanceof Error ? loadError.message : 'Payment details could not be loaded.')
      } finally { if (active) setLoading(false) }
    }
    void load()
    return () => { active = false }
  }, [slug, navigate])
  useEffect(() => {
    if (!activePaymentId) return
    let cancelled = false
    let timer: number | undefined
    const startedAt = Date.now()
    const check = async () => {
      try {
        const { data: sessionData } = await apiClient.auth.getSession()
        const token = sessionData?.session?.access_token
        if (!token) throw new Error('Your session expired. Sign in again to check payment status.')
        const response = await fetch(`/api/payments/status?id=${encodeURIComponent(activePaymentId)}`, {
          headers: { Authorization: `Bearer ${token}` },
          cache: 'no-store',
        })
        const result = await response.json().catch(() => ({})) as { data?: { status?: string; failureReason?: string | null } }
        if (!response.ok) throw new Error('Payment status could not be checked. Refresh and try again.')
        if (cancelled) return
        const status = String(result.data?.status || '').toUpperCase()
        if (status === 'SUCCESS') {
          setMessage('Payment confirmed by GetPaid. Opening your course lessons now…')
          setActivePaymentId('')
          navigate(paymentEnrollmentId ? `/dashboard/courses?open=${encodeURIComponent(paymentEnrollmentId)}` : '/dashboard/courses', { replace: true })
          return
        }
        if (status === 'FAILED' || status === 'EXPIRED' || status === 'CANCELLED') {
          setError(result.data?.failureReason || 'GetPaid did not approve this payment. Check the test dashboard result and try a new payment attempt.')
          setActivePaymentId('')
          return
        }
        if (Date.now() - startedAt >= 10 * 60 * 1000) {
          setMessage('Payment is still pending. Check the GetPaid dashboard; no course access is granted until confirmation.')
          setActivePaymentId('')
          return
        }
        timer = window.setTimeout(check, 2000)
      } catch (pollError: unknown) {
        if (!cancelled) {
          setError(pollError instanceof Error ? pollError.message : 'Payment status could not be checked.')
          setActivePaymentId('')
        }
      }
    }
    timer = window.setTimeout(check, 1500)
    return () => { cancelled = true; if (timer) window.clearTimeout(timer) }
  }, [activePaymentId, paymentEnrollmentId, navigate])

  useEffect(() => {
    const digits = phone.replace(/\\D/g, '')
    const local = digits.startsWith('250') ? digits.slice(3) : digits.startsWith('0') ? digits.slice(1) : digits
    if (local.startsWith('78') || local.startsWith('79')) setNetwork('MTN_MOMO')
    else if (local.startsWith('72') || local.startsWith('73')) setNetwork('AIRTEL_MONEY')
    else setNetwork('')
  }, [phone])
  async function beginPayment(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!apiClient || !profile || !course) return
    setSubmitting(true); setError(''); setMessage('')
    try {
      const normalized = phone.trim()
      if (!network) throw new Error('Enter an MTN number starting with 078/079 or Airtel number starting with 072/073.')
      const { error: profileError } = await apiClient.from('profiles').update({ phone: normalized, updated_at: new Date().toISOString() }).eq('id', profile.id)
      if (profileError) throw profileError
      const { data: existing, error: existingError } = await apiClient.from('enrollments').select('id,status').eq('student_id', profile.id).eq('course_id', course.id).in('status', ['PENDING','APPROVED']).maybeSingle()
      if (existingError) throw existingError
      let enrollmentId = existing?.id ? String(existing.id) : ''
      if (!enrollmentId) {
        const { data: created, error: enrollmentError } = await apiClient.from('enrollments').insert({
          student_id: profile.id,
          course_id: course.id,
          application_note: 'Student started course enrollment from the program payment page.'
        }).select('id').single()
        if (enrollmentError) throw enrollmentError
        enrollmentId = String(created?.id || '')
      }
      if (!enrollmentId) throw new Error('Your course enrollment could not be created. Please try again.')
      const { data: sessionData, error: sessionError } = await apiClient.auth.getSession()
      if (sessionError || !sessionData?.session?.access_token) throw new Error('Your session expired. Sign in again before paying.')
      const response = await fetch('/api/payments/create', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${sessionData.session.access_token}`,
          'Idempotency-Key': `carepath-${enrollmentId}-${crypto.randomUUID()}`
        },
        body: JSON.stringify({ enrollment_id: enrollmentId, phone: normalized })
      })
      const result = await response.json().catch(() => ({})) as { error?: string; message?: string; data?: { status?: string; paymentId?: string; amount?: number; reference?: string | null; failureReason?: string | null } }
      if (!response.ok) throw new Error(result.error || result.message || 'GetPaid could not start this payment. Please try again.')
      if (result.data?.status === 'SUCCESS') {
        setMessage('Payment is already confirmed. Opening your course lessons now…')
        navigate(`/dashboard/courses?open=${encodeURIComponent(enrollmentId)}`, { replace: true })
      } else if (result.data?.status === 'FAILED') {
        throw new Error(result.data.failureReason || result.message || 'GetPaid declined this payment. Please try a new payment attempt.')
      } else if (result.data?.paymentId) {
        setPaymentEnrollmentId(enrollmentId)
        setActivePaymentId(result.data.paymentId)
        setMessage(`Payment request created${result.data.reference ? ` (reference ${result.data.reference})` : ''}. In GetPaid test mode, no real phone prompt is sent: approve or reject this payment in the GetPaid dashboard simulator. In live mode, approve the prompt on your phone.`)
      } else {
        setMessage(result.message || 'Payment request created. Waiting for GetPaid confirmation.')
      }
    } catch (saveError: unknown) {
      setError(saveError instanceof Error ? saveError.message : 'Unable to start payment. Please try again.')
    } finally { setSubmitting(false) }
  }
  if (loading) return <section className="auth-page"><div className="auth-card"><p>Preparing secure payment…</p></div></section>
  if (!course) return <section className="auth-page"><div className="auth-card"><p role="alert">{error || 'Program unavailable.'}</p><Link className="button button-light" to="/courses">Back to programs</Link></div></section>
  if (!profile) return <section className="auth-page"><div className="auth-card"><h1>{course.title}</h1><p role="alert">{error || 'A Student account is required to continue.'}</p><Link className="button button-primary" to={`/login?next=${encodeURIComponent(`/checkout?course=${course.slug}`)}`}>Sign in as a student</Link><Link className="text-link" to="/courses">Back to programs</Link></div></section>
  const amount = Number(String(course.price ?? '').replace(/[^0-9]/g, ''))
  if (amount <= 0) return <section className="auth-page"><div className="auth-card"><h1>{course.title}</h1><p>This program is free. Continue to create your enrollment.</p><Link className="button button-primary" to="/dashboard">Open student dashboard</Link></div></section>
  return <section className="auth-page"><div className="auth-shell auth-shell--simple"><div className="auth-card login-card">
    <div className="login-heading">Payment method</div>
    <p><strong>{course.title}</strong></p>
    <p>Amount to pay: <strong>{amount.toLocaleString()} RWF</strong></p>
    <div className="hero-actions" style={{ margin: '18px 0' }}>
      <div className={network === 'MTN_MOMO' ? 'info-panel' : 'student-panel'}><strong>MTN Mobile Money</strong><p>Use a number starting with 078 or 079.</p></div>
      <div className={network === 'AIRTEL_MONEY' ? 'info-panel' : 'student-panel'}><strong>Airtel Money</strong><p>Use a number starting with 072 or 073.</p></div>
    </div>
    <form className="login-form" onSubmit={beginPayment}>
      <label className="login-field"><span>Student</span><input value={profile.full_name || ''} disabled /></label>
      <label className="login-field"><span>Mobile money phone number</span><input type="tel" required value={phone} onChange={event => setPhone(event.target.value)} placeholder="078XXXXXXX or 072XXXXXXX" /></label>
      {network && <p className="success-text">{network === 'MTN_MOMO' ? 'MTN Mobile Money selected automatically.' : 'Airtel Money selected automatically.'}</p>}
      {error && <p className="error-text" role="alert">{error}</p>}
      {message && <p className="success-message" role="status">{message}</p>}
      <button className="button login-button" type="submit" disabled={submitting}>{submitting ? 'Sending payment request…' : 'Pay now'} <ArrowRight size={16} /></button>
      <p className="muted-note">Course access is granted only after GetPaid verifies the payment. Preview uses test mode; no real money is charged.</p>
    </form>
    <Link className="text-link" to={`/courses/${course.slug}`}>Back to program details</Link>
  </div></div></section>
}

function CourseDetail() {
  const { slug = '' } = useParams()
  const [course, setCourse] = useState<Course | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [material, setMaterial] = useState<CourseMaterialInfo | null>(null)
  const [materialLoading, setMaterialLoading] = useState(true)
  const [materialError, setMaterialError] = useState('')
  const [materialAction, setMaterialAction] = useState<'view' | 'download' | null>(null)
  const [previewUrl, setPreviewUrl] = useState('')

  useEffect(() => {
    let active = true
    setLoading(true)
    setLoadError('')
    setCourse(null)
    setMaterial(null)
    setMaterialError('')
    setMaterialLoading(true)
    setPreviewUrl('')
    fetchPublishedPublicCourse(slug).then(async result => {
      if (!active) return
      setCourse(result)
      if (result) {
        try {
          const info = await getCourseMaterialInfo(result.slug)
          if (active) setMaterial(info)
        } catch {
          if (active) setMaterialError('Course material status could not be checked. Please try again later.')
        } finally {
          if (active) setMaterialLoading(false)
        }
      } else {
        setMaterialLoading(false)
      }
    }).catch((error: unknown) => {
      if (active) setLoadError(error instanceof Error ? error.message : 'Course details could not be loaded.')
    }).finally(() => {
      if (active) setLoading(false)
    })
    return () => { active = false }
  }, [slug])

  useEffect(() => {
    if (!previewUrl) return
    return () => URL.revokeObjectURL(previewUrl)
  }, [previewUrl])

  async function openCourseMaterial(action: 'view' | 'download') {
    setMaterialAction(action)
    setMaterialError('')
    try {
      const blob = await fetchCourseMaterialFile(slug, action === 'download')
      const url = URL.createObjectURL(blob)
      if (action === 'view') {
        setPreviewUrl(url)
      } else {
        const link = document.createElement('a')
        link.href = url
        link.download = material?.name || 'course-material'
        document.body.appendChild(link)
        link.click()
        link.remove()
        window.setTimeout(() => URL.revokeObjectURL(url), 60000)
      }
    } catch (error: unknown) {
      setMaterialError(error instanceof Error ? error.message : 'Course material could not be opened.')
    } finally {
      setMaterialAction(null)
    }
  }

  if (loading) return <section className="page-intro"><div className="container narrow"><p>Loading program details...</p></div></section>
  if (loadError) return <section className="page-intro"><div className="container narrow"><p role="alert">{loadError}</p></div></section>
  if (!course) return <NotFound />

  return <>
    <section className="detail-hero"><div className="container detail-grid"><div><span className="kicker">{course.category}</span><h1>{course.title}</h1><p>{course.description}</p><div className="detail-stats"><span><Clock3 /> {course.duration}</span><span><Users /> {course.seats || '--'} seats</span><span><Award /> Certificate</span></div><Link className="button button-primary" to={`/checkout?course=${encodeURIComponent(course.slug)}`}>Continue to payment <ArrowRight size={16} /></Link></div></div></section>
    <section className="section"><div className="container content-grid">
      <div>
        <div className="eyebrow">What you will learn</div><h2>Practical knowledge, clearly taught.</h2><p>Work through guided instruction, scenarios and reflection designed to help you use new skills responsibly. Course content and schedules are managed by your Carepath International Health Academy team.</p>
        <ul className="check-list"><li><CheckCircle2 /> Core principles and safe practice</li><li><CheckCircle2 /> Guided scenario-based learning</li><li><CheckCircle2 /> Completion certificate pathway</li></ul>
        {(materialLoading || material?.available || material?.restricted || materialError) && <section className="info-panel course-material-panel" aria-label="Course materials">
          <span className="kicker">Course materials</span>
          {materialLoading && <p>Checking course materials...</p>}
          {!materialLoading && material?.restricted && <p>These materials are available to enrolled learners.</p>}
          {!materialLoading && material?.available && <>
            <p><strong>{material.name}</strong><br /><small>{material.type || 'File'} · {Number(material.size || 0).toLocaleString()} bytes</small></p>
            <div className="hero-actions">
              {material.canPreview && <button type="button" className="button button-light" disabled={materialAction !== null} onClick={() => openCourseMaterial('view')}><Eye size={16} /> {materialAction === 'view' ? 'Opening...' : 'Read PDF'}</button>}
              <button type="button" className="button button-primary" disabled={materialAction !== null} onClick={() => openCourseMaterial('download')}><Download size={16} /> {materialAction === 'download' ? 'Preparing...' : 'Download'}</button>
            </div>
          </>}
          {materialError && <p role="alert">{materialError}</p>}
          {previewUrl && <div style={{ marginTop: 16 }}><button type="button" className="button button-light" onClick={() => setPreviewUrl('')}><X size={15} /> Close PDF</button><iframe title={`${material?.name || 'Course material'} preview`} src={previewUrl} style={{ display: 'block', width: '100%', minHeight: 620, marginTop: 12, border: '1px solid #d7e2e6', borderRadius: 8 }} /></div>}
        </section>}
      </div>
      <aside className="info-panel"><span className="kicker">Program details</span><div><small>Investment</small><strong>{course.price}</strong></div><div><small>Next schedule</small><strong>Available soon</strong></div><div><small>Location</small><strong>Kigali / Online</strong></div><Link className="button button-dark full" to="/contact">Ask a question</Link></aside>
    </div></section>
  </>
}
async function insertPublicRecord(table: 'homecare_requests' | 'contact_messages' | 'partnership_requests', payload: Record<string, string>) {
  if (!apiClient || !isApiConfigured) throw new Error('This service is temporarily unavailable. Please try again later.')
  const { error } = await apiClient.from(table).insert(payload as never)
  if (error) throw error
}
type HomeCareServiceItem = { id: string; name: string; description: string }
async function fetchActiveHomecareServices(): Promise<HomeCareServiceItem[]> {
  if (!apiClient || !isApiConfigured) return []
  const { data, error } = await apiClient.from('homecare_services').select('id, name, description').eq('is_active', true).order('name')
  if (error) return []
  return ((data as HomeCareServiceItem[] | null) ?? []).map((row) => ({ id: row.id, name: row.name, description: row.description }))
}
function HomeCare() {
  const [sent, setSent] = useState(false)
  const homecare = useSiteContent('content.homecare', HOMECARE_DEFAULTS)
  const [dbServices, setDbServices] = useState<HomeCareServiceItem[]>([])
  useEffect(() => { let active = true; fetchActiveHomecareServices().then((rows) => { if (active) setDbServices(rows) }); return () => { active = false } }, [])
  const services = dbServices.length ? dbServices.map((row, i) => ({ title: row.name, text: row.description || homecare.serviceNote, n: `0${i + 1}` })) : homecare.services.map((title, i) => ({ title, text: homecare.serviceNote, n: `0${i + 1}` }))
  return <><PageIntro eyebrow={homecare.eyebrow} title={homecare.title} text={homecare.text} /><section className="section"><div className="container"><div className="service-grid">{services.map((s) => <div className="service-card" key={s.title}><span className="service-number">{s.n}</span><HeartPulse size={21} /><h3>{s.title}</h3><p>{s.text}</p></div>)}</div><div className="form-panel"><div><div className="eyebrow">{homecare.formEyebrow}</div><h2>{homecare.formTitle}</h2><p>{homecare.formText}</p></div>{sent ? <div className="success-message"><CheckCircle2 /><strong>Request received</strong><span>Thank you. A member of our team will contact you soon.</span></div> : <SimpleForm onSubmit={async data => { await insertPublicRecord('homecare_requests', { name: String(data.get('Your name') ?? ''), email: String(data.get('Email address') ?? ''), phone: String(data.get('Phone number') ?? ''), preferred_date: String(data.get('Preferred date') ?? ''), location: String(data.get('Location') ?? ''), message: String(data.get('How can we help?') ?? '') }); setSent(true) }} button="Request support" fields={['Your name', 'Email address', 'Phone number', 'Preferred date', 'Location', 'How can we help?']} />}</div></div></section></>
}
type CareerItem = { slug: string; title: string; department: string; location: string; employment_type: string; summary: string; heading: string; description: string; requirements: string[] }
const careerRoles: CareerItem[] = [
  { slug: 'job-1', title: 'Healthcare Training Facilitator', department: 'Programs', location: 'Kigali', employment_type: 'Full time', summary: 'Help learners translate knowledge into confident, compassionate action.', heading: 'Support people with practical, compassionate care.', description: 'Support program delivery, learner feedback and the continuous improvement of practical training experiences.', requirements: ['Relevant healthcare experience', 'Thoughtful facilitation', 'A genuine interest in developing people'] },
  { slug: 'job-2', title: 'Home Care Coordinator', department: 'Operations', location: 'Kigali', employment_type: 'Full time', summary: 'Coordinate dependable, dignified support for clients and their families.', heading: 'Make every home-care experience feel supported.', description: 'Coordinate schedules, client communication and care-team follow-up so families receive a calm, dependable service.', requirements: ['Strong organization', 'Clear communication', 'Experience supporting people in a care or community setting'] },
  { slug: 'job-3', title: 'Community Outreach Associate', department: 'Community', location: 'Kigali', employment_type: 'Full time', summary: 'Build trusted relationships that connect communities with better care.', heading: 'Bring useful health learning closer to people.', description: 'Develop community relationships, support outreach events and help more people discover practical training and home-care support.', requirements: ['A confident communicator', 'Community insight and initiative', 'A strong commitment to respectful service'] }
]
async function fetchPublishedCareers(): Promise<CareerItem[]> {
  if (!apiClient || !isApiConfigured) return []
  const { data, error } = await apiClient.from('careers').select('slug, job_title, department, location, employment_type, description, requirements').eq('is_published', true).order('created_at')
  if (error) return []
  return ((data as Array<{ slug: string; job_title: string; department: string; location: string; employment_type: string; description: string; requirements: unknown }> | null) ?? []).map((row) => ({ slug: row.slug, title: row.job_title, department: row.department, location: row.location, employment_type: row.employment_type, summary: row.description.slice(0, 120), heading: row.job_title, description: row.description, requirements: Array.isArray(row.requirements) ? row.requirements as string[] : [] }))
}
function Careers() {
  const media = useSiteContent('content.media', MEDIA_DEFAULTS)
  const [roles, setRoles] = useState<CareerItem[]>(careerRoles)
  useEffect(() => { let active = true; fetchPublishedCareers().then((rows) => { if (active && rows.length) setRoles(rows) }); return () => { active = false } }, [])
  return <><PageIntro variant="careers-intro" eyebrow="Careers" title="Bring your care, curiosity and craft." text="Join a growing team helping people build stronger skills and more supported lives." /><section className="section"><div className="container"><div className="job-list">{roles.map((role) => <Link className="job-row" to={`/careers/${role.slug}`} key={role.slug}><span><span className="kicker">{role.department}</span><h3>{role.title}</h3><small>{role.location} · {role.employment_type}</small></span><ArrowRight /></Link>)}</div></div></section></>
}
function JobDetail() {
  const media = useSiteContent('content.media', MEDIA_DEFAULTS)
  const [submitted, setSubmitted] = useState(false)
  const [error, setError] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [resumeFile, setResumeFile] = useState<UploadedFile | null>(null)
  const [applicationId] = useState(() => crypto.randomUUID())
  const { slug } = useParams()
  const [dbRole, setDbRole] = useState<CareerItem | null>(null)
  useEffect(() => { let active = true; fetchPublishedCareers().then((rows) => { const match = rows.find((row) => row.slug === slug); if (active && match) setDbRole(match) }); return () => { active = false } }, [slug])
  const role = dbRole ?? careerRoles.find((item) => item.slug === slug) ?? careerRoles[0]

  const submitApplication = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setError('')
    setSubmitting(true)
    try {
      if (!apiClient || !isApiConfigured) throw new Error('Applications are temporarily unavailable. Please try again later.')
      const data = new FormData(event.currentTarget)
      const { error: applicationError } = await apiClient.from('job_applications').insert({
        id: applicationId,
        full_name: String(data.get('full_name') ?? ''),
        email: String(data.get('email') ?? ''),
        phone: String(data.get('phone') ?? ''),
        resume_path: resumeFile?.path || null,
        resume_name: resumeFile?.name || null,
        resume_type: resumeFile?.type || null,
        resume_size: resumeFile?.size || null,
        cover_message: String(data.get('cover_message') ?? ''),
      } as never)
      if (applicationError) throw applicationError
      setSubmitted(true)
    } catch (submissionError: unknown) {
      setError(submissionError instanceof Error ? submissionError.message : 'Unable to submit your application.')
    } finally { setSubmitting(false) }
  }

  return <>
    <PageIntro variant="career-detail-intro" eyebrow={`${role.department} · Open position`} title={role.title} text={role.summary}><div className="career-photo-reel" aria-hidden="true"><img src={media.careerPhoto1} alt="" /><img src={media.careerPhoto2} alt="" /><img src={media.careerPhoto3} alt="" /></div></PageIntro>
    <section className="section career-detail-section">
      <div className="container career-layout">
        <div className="career-copy-card">
          <div className="eyebrow">The opportunity</div>
          <h2>{role.heading}</h2>
          <p>{role.description} We value clear communicators who are curious, dependable and committed to safe care.</p>
          <h3>What we are looking for</h3>
          <p>{Array.isArray(role.requirements) ? role.requirements.join(' ') : String(role.requirements)}</p>
          {Array.isArray(role.requirements) && role.requirements.length > 0 && <ul className="check-list">{role.requirements.map((requirement) => <li key={requirement}><CheckCircle2 /> {requirement}</li>)}</ul>}
        </div>

        <aside className="career-application-panel">
          {submitted ? (
            <div className="success-message career-success-message">
              <CheckCircle2 />
              <strong>Application sent</strong>
              <span>Thank you for your interest. Our team will review your application shortly.</span>
            </div>
          ) : (
            <form className="career-application-form" onSubmit={submitApplication}>
              <div className="career-form-heading">
                <div><span className="career-form-kicker" aria-hidden="true"></span><h2>Apply for this role</h2><p>Share your details and our team will be in touch.</p></div>
                <span className="career-form-mark"><HeartPulse size={20} /></span>
              </div>

              <div className="career-fields-grid">
                <label className="career-field">
                  <span className="career-field-icon"><UserRound size={17} /></span><span className="sr-only">Full name</span>
                  <input required name="full_name" placeholder="Full Name" type="text" aria-label="Full name" />
                </label>

                <label className="career-field">
                  <span className="career-field-icon"><HeartPulse size={17} /></span><span className="sr-only">Username</span>
                  <input placeholder="Username" type="text" aria-label="Username" />
                </label>

                <label className="career-field">
                  <span className="career-field-icon"><Mail size={17} /></span><span className="sr-only">Email address</span>
                  <input required name="email" placeholder="Email" type="email" aria-label="Email address" />
                </label>

                <label className="career-field">
                  <span className="career-field-icon"><Phone size={17} /></span><span className="sr-only">Phone number</span>
                  <input required name="phone" placeholder="Phone Number" type="tel" aria-label="Phone number" />
                </label>

                <div className="career-field career-file-field"><span className="career-field-icon"><FileText size={17} /></span><span className="sr-only">Resume or CV</span><FileUploader bucket="career-files" pathPrefix={`job-applications/${applicationId}`} value={resumeFile} accept="application/pdf,.pdf,.doc,.docx" maxBytes={10 * 1024 * 1024} label="Resume / CV (optional)" onUploaded={setResumeFile} onRemoved={() => setResumeFile(null)} /></div>

                <label className="career-field">
                  <span className="career-field-icon"><MessageCircle size={17} /></span><span className="sr-only">Cover message</span>
                  <input required name="cover_message" placeholder="Cover Message" type="text" aria-label="Cover message" />
                </label>
              </div>

              <div className="career-consent-row">
                <label className="career-consent"><input required type="checkbox" /><span>Remember me</span></label>
                <label className="career-consent"><input type="checkbox" /><span>Subscribe to updates</span></label>
              </div>

              {error && <p className="error-text">{error}</p>}
              <button className="button button-primary career-submit" type="submit" disabled={submitting}>
                {submitting ? 'Sending…' : 'Register'} <ArrowRight size={17} />
              </button>
            </form>
          )}
        </aside>
      </div>
    </section>
  </>
}
type NewsItem = { slug: string; title: string; category: string; excerpt: string; content: string; image_url: string | null; published_at: string | null }
async function fetchPublishedNews(): Promise<NewsItem[]> {
  if (!apiClient || !isApiConfigured) return []
  const { data, error } = await apiClient.from('news').select('slug, title, category, excerpt, content, image_url, published_at').eq('is_published', true).order('published_at', { ascending: false })
  if (error) return []
  return (data as NewsItem[] | null) ?? []
}
const newsFallbackImg = (i: number, media: MediaContent) => [media.newsFallback1, media.newsFallback2, media.newsFallback3][i % 3]
const newsDateLabel = (value: string | null) => value ? new Date(value).toLocaleDateString('en-GB', { month: 'short', day: 'numeric', year: 'numeric' }) : 'Latest'
function News() {
  const media = useSiteContent('content.media', MEDIA_DEFAULTS)
  const [items, setItems] = useState<NewsItem[]>([])
  const [loading, setLoading] = useState(true)
  useEffect(() => { let active = true; fetchPublishedNews().then((rows) => { if (active) setItems(rows) }).finally(() => { if (active) setLoading(false) }); return () => { active = false } }, [])
  const cards: Array<{ slug: string; title: string; kicker: string; image: string }> = items.length
    ? items.map((item) => ({ slug: item.slug, title: item.title, kicker: `${item.category} · ${newsDateLabel(item.published_at)}`, image: item.image_url || newsFallbackImg(0, media) }))
    : ['Why practical confidence matters in care', 'A closer look at supportive home care', 'Learning that respects the learner'].map((title, i) => ({ slug: `story-${i + 1}`, title, kicker: `Insights · Sep ${10 + i}, 2026`, image: newsFallbackImg(i, media) }))
  return <><PageIntro eyebrow="Ideas & updates" title="What we are learning, building and sharing." text="Stories from the work of preparing people for better care." /><section className="section"><div className="container news-grid">{loading ? <div className="admin-empty"><p>Loading stories…</p></div> : cards.map((card) => <Link className="news-card" to={`/news/${card.slug}`} key={card.slug}><img src={card.image} alt="" /><div><span className="kicker">{card.kicker}</span><h3>{card.title}</h3><span className="card-link">Read story <ArrowRight size={15} /></span></div></Link>)}</div></section></>
}
const sampleArticle: NewsItem = { slug: 'story-1', title: 'Why practical confidence matters in care', category: 'Insights', excerpt: 'The best training creates room for people to think clearly when the moment gets busy.', content: 'Care is full of details. A calm handover, a clear question, an observation shared at the right time. These small acts shape how safe and supported someone feels.\n\nAt Carepath International Health Academy, we design learning around these moments. The goal is not simply to remember information, but to build the confidence to notice, communicate and act responsibly.\n\n> Competence grows when practice is connected to purpose.\n\nOur programs are built to be clear, supportive and practical. That is how learning becomes something people can carry into the communities they serve.', image_url: null, published_at: null }
function Article() {
  const media = useSiteContent('content.media', MEDIA_DEFAULTS)
  const { slug = '' } = useParams()
  const [item, setItem] = useState<NewsItem | null>(null)
  const [loading, setLoading] = useState(true)
  useEffect(() => {
    let active = true
    setLoading(true)
    fetchPublishedNews().then((rows) => { const match = rows.find((row) => row.slug === slug); if (active) setItem(match ?? (slug === 'story-1' ? sampleArticle : null)) }).finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [slug])
  if (loading) return <section className="page-intro"><div className="container narrow"><p>Loading story…</p></div></section>
  if (!item) return <NotFound />
  const paragraphs = item.content.split(/\n+/).filter(Boolean)
  return <><PageIntro eyebrow={`${item.category} · ${newsDateLabel(item.published_at)}`} title={item.title} text={item.excerpt} /><section className="section"><div className="container article"><img className="wide-page-image" src={item.image_url || newsFallbackImg(0, media)} alt="" />{paragraphs.map((paragraph, i) => paragraph.startsWith('>') ? <blockquote key={i}>{paragraph.replace(/^>\s*/, '')}</blockquote> : <p key={i} className={i === 0 ? 'dropcap' : undefined}>{paragraph}</p>)}</div></section></>
}
function VerifyEmail() {
  const navigate = useNavigate()
  const location = useLocation()
  const [email, setEmail] = useState(() => {
    const stateEmail = (location.state as { email?: unknown } | null)?.email
    if (typeof stateEmail === 'string') return stateEmail
    try {
      return window.localStorage.getItem('cpgh_verification_email') || ''
    } catch {
      return ''
    }
  })
  const [code, setCode] = useState('')
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [verifying, setVerifying] = useState(false)
  const [resending, setResending] = useState(false)
  const verificationLock = useRef(false)
  const resendLock = useRef(false)
  const [resendAvailableAt, setResendAvailableAt] = useState(() => {
    try {
      return Number(window.localStorage.getItem('cpgh_verification_resend_at')) || 0
    } catch {
      return 0
    }
  })
  const [resendSeconds, setResendSeconds] = useState(0)
  const client = apiClient
  const configured = Boolean(client && isApiConfigured)

  useEffect(() => {
    const updateCountdown = () => setResendSeconds(Math.max(0, Math.ceil((resendAvailableAt - Date.now()) / 1000)))
    updateCountdown()
    const timer = window.setInterval(updateCountdown, 1000)
    return () => window.clearInterval(timer)
  }, [resendAvailableAt])

  const verify = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (verificationLock.current) return
    setError('')
    setMessage('')
    if (!configured) { setError('Verification is temporarily unavailable. Please try again later.'); return }
    verificationLock.current = true
    setVerifying(true)
    try {
      const { error: verifyError } = await client!.auth.verifyEmail({ email: email.trim(), code })
      if (verifyError) { setError(verifyError.message); return }
      try {
        window.localStorage.removeItem('cpgh_verification_email')
        window.localStorage.removeItem('cpgh_verification_resend_at')
      } catch {
        // Verification already succeeded; preference cleanup is best effort.
      }
      navigate(`/login${((location.state as { next?: string } | null)?.next ? `?next=${encodeURIComponent(String((location.state as { next?: string }).next))}` : '')}`, { replace: true, state: { email: email.trim() } })
    } catch {
      setError('Unable to verify your email right now. Please try again.')
    } finally {
      verificationLock.current = false
      setVerifying(false)
    }
  }

  const resend = async () => {
    if (resendLock.current) return
    setError('')
    setMessage('')
    if (!configured) { setError('Authentication is not configured. Please contact support.'); return }
    if (!email.trim()) { setError('Enter the email address used to create your account.'); return }
    resendLock.current = true
    setResending(true)
    try {
      const { error: resendError } = await client!.auth.resend({ type: 'signup', email: email.trim() })
      if (resendError) {
        if (resendError.retryAfterSeconds) {
          const nextAllowed = Date.now() + resendError.retryAfterSeconds * 1000
          setResendAvailableAt(nextAllowed)
          try {
            window.localStorage.setItem('cpgh_verification_resend_at', String(nextAllowed))
          } catch {
            // The in-page countdown still applies when storage is unavailable.
          }
        }
        setError(resendError.message)
        return
      }
      const nextAllowed = Date.now() + 60_000
      setResendAvailableAt(nextAllowed)
      try {
        window.localStorage.setItem('cpgh_verification_resend_at', String(nextAllowed))
        window.localStorage.setItem('cpgh_verification_email', email.trim())
      } catch {
        // The in-page email and countdown remain available for this visit.
      }
      setMessage('If the account is eligible, a verification email has been queued for delivery.')
    } catch {
      setError('Unable to send a new verification code right now. Please try again.')
    } finally {
      resendLock.current = false
      setResending(false)
    }
  }

  return <section className="auth-page confirmation-page">
    <div className="auth-card confirmation-card">
      <div className="success-message centered">
        <Mail />
        <div className="eyebrow">Email verification</div>
        <h1>Verify your email.</h1>
        <span>Enter the 6-digit code sent to your email address.</span>
        <form className="login-form" onSubmit={verify}>
          <label className="login-field"><span>Email address</span><input type="email" autoComplete="email" required value={email} onChange={event => setEmail(event.target.value)} placeholder="Email address" /></label>
          <label className="login-field"><span>6-digit verification code</span><input type="text" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} required value={code} onChange={event => setCode(event.target.value.replace(/[^0-9]/g, '').slice(0, 6))} placeholder="000000" /></label>
          {error && <p className="error-text" role="alert">{error}</p>}
          {message && <p className="success-text" role="status">{message}</p>}
          <button className="button button-primary" type="submit" disabled={!configured || verifying || code.length !== 6}>{verifying ? 'Verifying…' : 'Verify account'}</button>
        </form>
        <button className="text-link" type="button" onClick={resend} disabled={!configured || resending || resendSeconds > 0 || !email.trim()}>
          {resending ? 'Sending…' : resendSeconds > 0 ? `Resend code in ${resendSeconds}s` : 'Resend code'}
        </button>
        <Link className="text-link" to="/login">Back to login <ArrowRight size={15} /></Link>
      </div>
    </div>
  </section>
}
function Gallery() {
  const media = useSiteContent('content.media', MEDIA_DEFAULTS)
  const [galleryItems, setGalleryItems] = useState<Array<{ id: string | number; image_url: string; caption?: string | null; category?: string | null }>>([])
  const [galleryLoading, setGalleryLoading] = useState(true)
  const [galleryError, setGalleryError] = useState('')

  useEffect(() => {
    let active = true
    async function loadGallery() {
      try {
        const { data, error } = await apiClient
          .from('gallery')
          .select('id,category,caption,image_url,created_at')
          .order('created_at', { ascending: false })
          .limit(60)
        if (error) throw error
        if (active) {
          const validItems = Array.isArray(data)
            ? data.filter((item: { image_url?: unknown }) => typeof item.image_url === 'string' && item.image_url.trim())
            : []
          setGalleryItems(validItems)
          setGalleryError('')
        }
      } catch (error: unknown) {
        if (active) setGalleryError(error instanceof Error ? error.message : 'Gallery photos could not be loaded.')
      } finally {
        if (active) setGalleryLoading(false)
      }
    }
    void loadGallery()
    return () => { active = false }
  }, [])

  const fallbackImages = [
    media.galleryFallback1, media.galleryFallback2, media.galleryFallback3,
    media.galleryFallback4, media.galleryFallback5, media.galleryFallback6,
  ]

  return (
    <>
      <PageIntro eyebrow="Gallery" title="A glimpse into learning and care." text="A growing collection of moments from our programs and community work." />
      <section className="section">
        <div className="container">
          {media.galleryVideo && (
            <div className="gallery-video">
              <h2>CarePath in action</h2>
              <video controls preload="metadata" src={media.galleryVideo}>
                Your browser does not support video playback.
              </video>
            </div>
          )}
          {galleryLoading ? (
            <p role="status" aria-live="polite">Loading photos…</p>
          ) : galleryItems.length > 0 ? (
            <div className="gallery-grid">
              {galleryItems.map((item, index) => (
                <img
                  key={String(item.id)}
                  src={item.image_url}
                  alt={item.caption?.trim() || item.category?.trim() || `Carepath International Health Academy moment ${index + 1}`}
                  loading="lazy"
                />
              ))}
            </div>
          ) : (
            <>
              {galleryError && <p role="status">The latest gallery photos could not be loaded. Showing the saved website images instead.</p>}
              <div className="gallery-grid">
                {fallbackImages.filter((image): image is string => typeof image === 'string' && image.trim().length > 0).map((image, index) => (
                  <img key={image} src={image} alt={`Carepath International Health Academy moment ${index + 1}`} loading="lazy" />
                ))}
              </div>
            </>
          )}
        </div>
      </section>
    </>
  )
}
const contactTopics = ['Programs & Training', 'Home Care Support', 'Admissions', 'Certificates', 'Partnerships', 'Careers', 'General enquiry']
const partnershipTopics = ['Training & Capacity Building', 'Home Care Referrals', 'Community Outreach', 'Institutional Collaboration', 'Other']
function Contact() {
  const [sent, setSent] = useState(false)
  const contact = useSiteContent('content.contact', CONTACT_DEFAULTS)
  const socials = buildSocialLinks(contact.socials)

  return <>
    <section className="contact-page-shell">
      <div className="container contact-page-inner">
        <div className="contact-copy">
          <div className="eyebrow">Contact</div>
          <h1>Let’s start a useful conversation.</h1>
          <p>Questions about programs, partnerships or home care? Our team is ready to listen.</p>

          <div className="contact-details">
            <div><Mail /><span><small>Email us</small><strong>{contact.email}</strong></span></div>
            <div><HomeIcon /><span><small>Our base</small><strong>{contact.base}</strong></span></div>
            <div><Bell /><span><small>Response time</small><strong>{contact.responseNote}</strong></span></div>
          </div>

          <div className="social-card">
            <span className="eyebrow">Stay connected</span>
            <div className="social-links contact-socials">
              {socials.map((social) => (
                <a key={social.label} href={social.href} target="_blank" rel="noreferrer" aria-label={social.label} title={social.label}>
                  <social.icon size={18} strokeWidth={2.1} />
                </a>
              ))}
            </div>
          </div>
        </div>

        <div className="contact-form-area">
          {sent ? (
            <div className="success-message contact-success">
              <CheckCircle2 />
              <strong>Message received</strong>
              <span>Thank you. We will be in touch.</span>
            </div>
          ) : (
            <div className="form-panel compact contact-form-card">
              <SimpleForm onSubmit={async data => { await insertPublicRecord('contact_messages', { name: String(data.get('Your name') ?? ''), email: String(data.get('Email address') ?? ''), phone: String(data.get('Phone number') ?? ''), subject: String(data.get('Subject') ?? ''), message: String(data.get('Message') ?? '') }); setSent(true) }} button="Send message" fields={['Your name', 'Email address', 'Phone number', 'Subject', 'Message']} selectFields={{ Subject: { placeholder: 'Choose a subject', options: contactTopics } }} />
            </div>
          )}
        </div>
      </div>
    </section>
  </>
}
function Partnership() {
  const partners = useSiteContent('content.partners', PARTNERS_DEFAULTS)
  const [sent, setSent] = useState(false)
  return <>
    <PageIntro eyebrow={partners.eyebrow} title={partners.title} text={partners.text} />
    <section className="section">
      <div className="container">
        <div className="partner-grid">
          {partners.names.map((name) => (
            <div className="partner-card" key={name}><span className="partner-monogram">{name.split(' ').map(word => word[0]).join('').slice(0, 2).toUpperCase()}</span><strong>{name}</strong></div>
          ))}
        </div>
      </div>
    </section>
    <section className="section soft">
      <div className="container narrow">
        <div className="form-panel compact">
          <div className="eyebrow">Become a partner</div>
          <h2>Tell us how you would like to work together.</h2>
          <p>Share a few details and our team will reach out to explore the partnership.</p>
          {sent ? <div className="success-message"><CheckCircle2 /><strong>Request received</strong><span>Thank you. We will be in touch about a potential partnership.</span></div> : <SimpleForm onSubmit={async data => { await insertPublicRecord('partnership_requests', { organization_name: String(data.get('Organization name') ?? ''), contact_person: String(data.get('Contact person') ?? ''), email: String(data.get('Email address') ?? ''), partnership_type: String(data.get('Partnership type') ?? ''), message: String(data.get('Tell us about your idea') ?? '') }); setSent(true) }} button="Send partnership request" fields={['Organization name', 'Contact person', 'Email address', 'Partnership type', 'Tell us about your idea']} selectFields={{ 'Partnership type': { placeholder: 'Choose a partnership type', options: partnershipTopics } }} />}
        </div>
      </div>
    </section>
  </>
}
function FAQ() { const faqContent = useSiteContent('content.faq', FAQ_DEFAULTS); const faqs = faqContent.items; const [open, setOpen] = useState(0); return <><PageIntro eyebrow="Questions, answered" title="A clearer start." text="Find quick answers about learning, support and working with Carepath International Health Academy." /><section className="section"><div className="container faq-list">{faqs.map((item, i) => <div className={`faq-item ${open === i ? 'open' : ''}`} key={item.question}><button onClick={() => setOpen(open === i ? -1 : i)}><span>{item.question}</span><ChevronDown size={18} /></button>{open === i && <p>{item.answer}</p>}</div>)}</div></section></> }
function VerifyCertificate() {
  type VerificationResult = { found: boolean; name?: string; course?: string; date?: string; number?: string; code?: string; status?: string; template?: Record<string, unknown> }
  const [code, setCode] = useState('')
  const [checking, setChecking] = useState(false)
  const [result, setResult] = useState<VerificationResult | null>(null)

  async function verify(value = code) {
    const lookupCode = value.trim()
    if (!lookupCode) return
    setChecking(true)
    setResult(null)
    if (!apiClient) { setResult({ found: false }); setChecking(false); return }
    try {
      const { data, error } = await apiClient.rpc('verify_certificate', { p_code: lookupCode })
      const certificate = (data as { certificate_number?: string; verification_code?: string; holder_name?: string; course_title?: string; issue_date?: string; status?: string; template_config?: Record<string, unknown> }[] | null)?.[0]
      if (!error && certificate) {
        setResult({
          found: true,
          name: certificate.holder_name,
          course: certificate.course_title,
          date: certificate.issue_date,
          number: certificate.certificate_number,
          code: certificate.verification_code || lookupCode,
          status: String(certificate.status || 'VALID').toUpperCase(),
          template: certificate.template_config || {},
        })
      } else setResult({ found: false })
    } catch { setResult({ found: false }) }
    finally { setChecking(false) }
  }

  useEffect(() => {
    const queryCode = new URLSearchParams(window.location.search).get('code')?.trim()
    if (queryCode) {
      setCode(queryCode)
      void verify(queryCode)
    }
  }, [])

  const valid = result?.status === 'VALID'
  return <><PageIntro eyebrow="Certificate verification" title="Confirm a certificate with confidence." text="Scan the QR code or enter a certificate number to verify an issued Carepath International Health Academy certificate." /><section className="section"><div className="container verify-box"><ShieldCheck size={38} /><h2>Certificate lookup</h2><p>This public page confirms the certificate's authenticity and current status.</p><div className="verify-form"><input value={code} onChange={e => setCode(e.target.value)} placeholder="Certificate number or code" onKeyDown={e => e.key === 'Enter' && verify()} /><button className="button button-primary" onClick={() => void verify()} disabled={checking}>{checking ? 'Checking…' : 'Verify'}</button></div>{result && <div className={`verify-result ${result.found && valid ? 'valid' : 'invalid'}`}>{result.found ? <><CheckCircle2 /><strong>{valid ? 'Certificate is VALID' : 'Certificate is REVOKED'}</strong><span>Holder: {result.name} · Course: {result.course} · Certificate No.: {result.number} · Issued: {result.date}</span>{valid && <button type="button" className="button button-primary" style={{ marginTop: 12 }} onClick={() => void downloadCertificatePdf({ student: result.name || 'Certificate holder', course: result.course || 'Training course', number: result.number || '', code: result.code || code, date: result.date || '' }, result.template || {})}>View / Download Certificate</button>}</> : <><X /><strong>Certificate Not Found</strong><span>No certificate matches that identifier. Contact Carepath International Health Academy if you believe this is an error.</span></>}</div>}</div></section></>
}
function AuthForm({ mode }: { mode: 'login' | 'register' | 'forgot' }) {
  const brand = useSiteContent('brand', BRAND_DEFAULTS)
  const enroll = useSiteContent('content.enroll', ENROLL_DEFAULTS)
  const [submitted, setSubmitted] = useState(false)
  const [error, setError] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [fullName, setFullName] = useState('')
  const [passwordConfirmation, setPasswordConfirmation] = useState('')
  const [phoneLocal, setPhoneLocal] = useState('')
  const [phoneCountry, setPhoneCountry] = useState<CountryOption>(defaultCountry)
  const [countryOptions, setCountryOptions] = useState<CountryOption[]>([defaultCountry])
  const [phoneCountryOpen, setPhoneCountryOpen] = useState(false)
  const [phoneCountrySearch, setPhoneCountrySearch] = useState('')
  const [age, setAge] = useState('')
  const [sex, setSex] = useState('')
  const [diploma, setDiploma] = useState('')
  const [languages, setLanguages] = useState('')
  const [identificationNumber, setIdentificationNumber] = useState('')
  const [residence, setResidence] = useState('')
  const [address, setAddress] = useState('')
  const [country, setCountry] = useState('Rwanda')
  const [countryOpen, setCountryOpen] = useState(false)
  const [countrySearch, setCountrySearch] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [googleSubmitting, setGoogleSubmitting] = useState(false)
  const [googleAccountCreated, setGoogleAccountCreated] = useState<boolean | null>(null)
  const submitLock = useRef(false)
  const googleRequestLock = useRef(false)
  const isRegister = mode === 'register'
  const isForgot = mode === 'forgot'
  const passwordStrengthScore = [
    password.length >= 8,
    password.length >= 12,
    /[a-z]/.test(password) && /[A-Z]/.test(password),
    /\d/.test(password),
    /[^A-Za-z0-9]/.test(password),
  ].filter(Boolean).length
  const passwordStrengthLabel = !password
    ? 'Choose a password'
    : password.length < 8
      ? 'Too short'
      : passwordStrengthScore <= 2
        ? 'Fair'
        : passwordStrengthScore <= 4
          ? 'Good'
          : 'Strong'
  const passwordStrengthClass = password.length < 8 ? 'weak' : passwordStrengthScore <= 2 ? 'fair' : passwordStrengthScore <= 4 ? 'good' : 'strong'
  const passwordsMatch = passwordConfirmation.length > 0 && password === passwordConfirmation
  const passwordsMismatch = passwordConfirmation.length > 0 && password !== passwordConfirmation
  const navigate = useNavigate()
  const location = useLocation()
  useEffect(() => {
    if (!isRegister) return
    let active = true
    import('./lib/countryOptions.json').then(({ default: options }) => {
      if (!active) return
      setCountryOptions(options)
      setPhoneCountry(options.find(countryOption => countryOption.code === 'RW') ?? defaultCountry)
    }).catch((err: unknown) => {
      console.error('[auth] country list failed to load:', err)
      if (active) setError('Country options could not be loaded. Refresh the page and try again.')
    })
    return () => { active = false }
  }, [isRegister])
  // Optional safe ?next= destination, used by flows such as the admissions application.
  const nextSearchParam = new URLSearchParams(location.search).get('next')
  const nextPath = nextSearchParam && nextSearchParam.startsWith('/') && !nextSearchParam.startsWith('//') ? nextSearchParam : ''

  // Close the country-code dropdown when clicking anywhere outside it.
  const phoneCountryRef = useRef<HTMLDivElement>(null)
  const countryRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!phoneCountryOpen) return
    const handlePointerDown = (event: PointerEvent) => {
      if (phoneCountryRef.current && !phoneCountryRef.current.contains(event.target as Node)) setPhoneCountryOpen(false)
    }
    document.addEventListener('pointerdown', handlePointerDown)
    return () => document.removeEventListener('pointerdown', handlePointerDown)
  }, [phoneCountryOpen])

  useEffect(() => {
    if (!countryOpen) return
    const handlePointerDown = (event: PointerEvent) => {
      if (countryRef.current && !countryRef.current.contains(event.target as Node)) setCountryOpen(false)
    }
    document.addEventListener('pointerdown', handlePointerDown)
    return () => document.removeEventListener('pointerdown', handlePointerDown)
  }, [countryOpen])

  const filteredPhoneCountries = searchCountryOptions(phoneCountrySearch, countryOptions)
  const filteredCountries = searchCountryOptions(countrySearch, countryOptions)

  const selectPhoneCountry = (countryOption: CountryOption) => {
    setPhoneCountry(countryOption)
    setPhoneCountryOpen(false)
    setPhoneCountrySearch('')
  }

  const selectCountry = (countryOption: CountryOption) => {
    setCountry(countryOption.name)
    setCountryOpen(false)
    setCountrySearch('')
  }

  const handleGoogleCredential = async (credential: string) => {
    if (googleRequestLock.current) return
    googleRequestLock.current = true
    setError('')
    setGoogleSubmitting(true)
    try {
      let googleResult = await apiClient.auth.signInWithGoogle({
        credential,
        intent: isRegister ? 'signup' : 'login',
      })
      // A verified Google identity may be new to an isolated Preview database.
      // On the Login screen, safely provision/link the student account instead
      // of leaving the user stranded with GOOGLE_ACCOUNT_NOT_FOUND.
      const googleErrorCode = (googleResult.error as { code?: string } | null)?.code
      if (!isRegister && googleErrorCode === 'GOOGLE_ACCOUNT_NOT_FOUND') {
        googleResult = await apiClient.auth.signInWithGoogle({ credential, intent: 'signup' })
      }
      const { data, error: googleError } = googleResult
      if (googleError || !data.user) {
        setError(googleError?.message || 'Google sign-in could not complete. Please try again.')
        return
      }
      if (isRegister) {
        setGoogleAccountCreated(data.created)
        setSubmitted(true)
        return
      }
      const profile = await getProfileByUserId(String(data.user.id))
      if (!profile) {
        await apiClient.auth.signOut()
        setError('Account profile unavailable.')
        return
      }
      navigate(isAdminRole(profile.role) ? '/admin' : nextPath || '/dashboard', { replace: true })
    } catch {
      setError('Unable to complete Google sign-in. Please check your connection and try again.')
    } finally {
      googleRequestLock.current = false
      setGoogleSubmitting(false)
    }
  }

  const selectedCountry = countryOptions.find((countryOption) => countryOption.name === country) ?? countryOptions.find((countryOption) => countryOption.code === 'RW')

  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (submitLock.current) return
    setError('')
    const normalizedPhone = formatPhoneNumber(phoneCountry.dialCode, phoneLocal)
    if (isRegister && password !== passwordConfirmation) {
      setError('Passwords do not match.')
      return
    }
    if (isRegister && !/^\+\d{8,15}$/.test(normalizedPhone)) {
      setError('Enter a valid phone number.')
      return
    }
    if (isRegister && (Number(age) < 10 || Number(age) > 100 || !sex)) {
      setError('Enter a valid age and select sex.')
      return
    }
    if (!apiClient || !isApiConfigured) {
      setError('Authentication is temporarily unavailable. Please try again later.')
      return
    }
    submitLock.current = true
    setSubmitting(true)
    try {
      const normalizedEmail = email.trim().toLowerCase()
      if (!isRegister && !isForgot) {
        const { data, error: loginError } = await apiClient.auth.signInWithPassword({ email: normalizedEmail, password })
        if (loginError || !data.user) {
          setError(loginError?.code === 'INVALID_CREDENTIALS'
            ? 'Invalid email or password.'
            : loginError?.message || 'Unable to sign in. Please try again.')
          return
        }
        const profile = await getProfileByUserId(data.user.id)
        if (!profile) { await apiClient.auth.signOut(); setError('Account profile unavailable.'); return }
        if (isAdminRole(profile.role)) { navigate('/admin', { replace: true }); return }
        navigate(nextPath || '/dashboard', { replace: true })
        return
      }
      const authResult = isRegister
        ? await apiClient.auth.signUp({ email: normalizedEmail, password, options: { data: { full_name: fullName.trim(), phone: normalizedPhone.trim(), age: Number(age), sex, diploma: diploma.trim(), languages: languages.trim(), identification_number: identificationNumber.trim(), residence: residence.trim(), address: address.trim(), country: country.trim(), request_status: 'PENDING' } } })
        : await apiClient.auth.resetPasswordForEmail(normalizedEmail, { redirectTo: `${window.location.origin}/reset-password` })
      const authError = authResult.error
      if (authError) { setError(authError.message); return }
      if (isRegister) {
        try {
          window.localStorage.setItem('cpgh_verification_email', normalizedEmail)
        } catch {
          // Verification email is also passed in route state for this navigation.
        }
        setSubmitted(true)
        return
      }
      setSubmitted(true)
    } catch (requestError: unknown) {
      setError(requestError instanceof Error ? requestError.message : 'Unable to reach authentication services. Please check your connection and try again.')
    } finally {
      submitLock.current = false
      setSubmitting(false)
    }
  }

  return <section className={`auth-page ${submitted ? 'confirmation-page' : ''}`}>
    {submitted ? (
      <div className="auth-shell auth-shell--confirmation">
        <div className="auth-card confirmation-card">
          <Link to="/" className="brand auth-brand">{brand.logoUrl ? <img className="brand-logo-img" src={brand.logoUrl} alt="Carepath International Health Academy" /> : <span className="brand-mark"><HeartPulse size={21} /></span>}<span>Carepath International Health Academy</span></Link>
          <div className={`success-message centered ${isRegister ? 'registration-success-message' : ''}`}>
            <CheckCircle2 />
            <strong>{isForgot ? 'Check your inbox' : isRegister ? googleAccountCreated === null ? 'Verify your email address' : googleAccountCreated ? 'Google account created successfully.' : 'Google account connected successfully.' : 'Welcome back'}</strong>
            <span>{isRegister ? googleAccountCreated === null ? 'Your account is pending verification. A verification email has been queued for delivery.' : 'Your Google sign-in is ready. Continue to your student dashboard.' : isForgot ? 'If an active account exists for that email, a six-digit reset code has been queued for delivery.' : 'Your secure session is ready.'}</span>
            <Link className="button button-primary" to={isRegister ? googleAccountCreated === null ? '/verify-email' : nextPath || '/dashboard' : isForgot ? '/reset-password' : '/dashboard'} state={isRegister && googleAccountCreated === null ? { email: email.trim().toLowerCase(), next: nextPath } : undefined}>{isRegister ? googleAccountCreated === null ? 'Enter verification code' : 'Continue to dashboard' : isForgot ? 'Enter reset code' : 'Open dashboard'}</Link>
          </div>
        </div>
      </div>
    ) : (
      <div className={`auth-shell ${isRegister ? 'auth-shell--register' : 'auth-shell--simple'}`}>
        {isRegister && (
          <aside className="auth-visual-panel">
            <div className="auth-panel-brand">
              <Link to="/" className="brand auth-brand">{brand.logoUrl ? <img className="brand-logo-img" src={brand.logoUrl} alt="Carepath International Health Academy" /> : <span className="brand-mark"><HeartPulse size={21} /></span>}<span>Carepath International Health Academy</span></Link>
            </div>
            <div className="auth-visual-content">
              <div className="auth-kicker">Trusted healthcare access</div>
              <h1>Create your account</h1>
              <p>Apply for programs, follow your application and manage your learning details in one secure place.</p>
              <div className="auth-benefit-list">
                <div className="auth-benefit-item"><ShieldCheck size={18} /><span>Secure &amp; Private</span></div>
                <div className="auth-benefit-item"><Stethoscope size={18} /><span>Quality Care</span></div>
                <div className="auth-benefit-item"><Clock3 size={18} /><span>24/7 Access</span></div>
              </div>
            </div>
            <div className="auth-visual-footer">
              <strong>Your health, our priority</strong>
              <span>We are committed to providing compassionate and quality care.</span>
            </div>
          </aside>
        )}

        {!isRegister && (
          <div className="auth-card login-card">
            <div className="login-heading">{isForgot ? 'Reset your password' : 'Sign in to your account'}</div>
            {!isForgot && <div className="google-signin-section">
              <GoogleSignInButton clientId={import.meta.env.VITE_GOOGLE_CLIENT_ID?.trim() || ''} disabled={googleSubmitting} onCredential={handleGoogleCredential} onError={setError} />
              <div className="google-signin-divider"><span>or continue with email</span></div>
            </div>}
            <form onSubmit={submit} className="login-form">
              {!isForgot && <label className="login-field"><span>Email address</span><input required type="email" value={email} onChange={event => setEmail(event.target.value)} placeholder="Email address" /></label>}
              {isForgot && <label className="login-field"><span>Email address</span><input required type="email" value={email} onChange={event => setEmail(event.target.value)} placeholder="Email address" /></label>}
              {!isForgot && <label className="login-field"><span>Password</span><PasswordField required minLength={8} value={password} onChange={setPassword} placeholder="Password" label="Password" autoComplete="current-password" /></label>}
              {!isRegister && !isForgot && <div className="login-row"><label className="remember-box"><input type="checkbox" /><span>Remember me</span></label><Link to="/forgot-password" className="login-link">Forgot Password?</Link></div>}
              {error && <p className="error-text">{error}</p>}
              <button className="button login-button" type="submit" disabled={submitting || !isApiConfigured}>{submitting ? 'Please wait…' : isRegister ? 'Create account' : isForgot ? 'Send reset code' : 'Login'} <ArrowRight size={16} /></button>
              {mode === 'login' && <div className="login-meta"><Link to="/register">Create account</Link></div>}
              {mode === 'forgot' && <div className="login-meta"><Link to="/login">Back to login</Link></div>}
            </form>
          </div>
        )}

        {isRegister && (
          <div className="auth-card auth-register-card">
            <div className="auth-card-header">
              <div className="auth-welcome-banner">
                <span className="auth-welcome-eyebrow">{enroll.welcomeEyebrow}</span>
                <h1 className="auth-welcome-title">{enroll.welcomeTitle}</h1>
                <p className="auth-welcome-text">{enroll.welcomeText}</p>
              </div>
              <span className="auth-security-pill"><ShieldCheck size={14} /> Your information is secure</span>
              <h2>Create your account</h2>
              <p>Fill in the information below to get started.</p>
            </div>
            <div className="google-signin-section">
              <GoogleSignInButton clientId={import.meta.env.VITE_GOOGLE_CLIENT_ID?.trim() || ''} disabled={googleSubmitting} onCredential={handleGoogleCredential} onError={setError} />
              <div className="google-signin-divider"><span>or create an account with email</span></div>
            </div>
            <form onSubmit={submit} className="register-form">
              <div className="register-form-section">
                <div className="auth-section-header"><span>01</span><h3>Personal Information</h3></div>
                <div className="auth-field-grid auth-field-grid--2">
                  <label className="auth-field"><span>Full name</span><input required autoComplete="name" value={fullName} onChange={event => setFullName(event.target.value)} placeholder="Full name" /></label>
                  <label className="auth-field auth-field--phone">
                    <span>Phone number</span>
                    <div className="auth-phone-field" aria-label="Phone number input">
                      <div className="auth-phone-select-wrap" ref={phoneCountryRef}>
                        <button type="button" className="auth-country-button" aria-expanded={phoneCountryOpen} aria-haspopup="listbox" onClick={(event) => {
                          if (event.detail !== 0) setPhoneCountryOpen(!phoneCountryOpen)
                        }} onKeyDown={(event) => {
                          if (event.key === 'Enter' || event.key === ' ') {
                            event.preventDefault()
                            setPhoneCountryOpen(true)
                          }
                        }}>
                          <span className="auth-country-flag">{phoneCountry.flag}</span>
                          <span className="auth-country-name">{phoneCountry.name}</span>
                          <span className="auth-country-dial">{phoneCountry.dialCode}</span>
                          <ChevronDown size={14} className="auth-country-caret" />
                        </button>
                        {phoneCountryOpen && (
                          <div className="auth-country-menu" role="listbox" aria-label="Select a country code">
                            <div className="auth-country-search-wrap">
                              <Search size={14} />
                              <input
                                value={phoneCountrySearch}
                                onChange={(event) => setPhoneCountrySearch(event.target.value)}
                                placeholder="Search country or code"
                                aria-label="Search country"
                              />
                            </div>
                            <div className="auth-country-options">
                              {filteredPhoneCountries.map((countryOption) => (
                                <button
                                  key={countryOption.code}
                                  type="button"
                                  className={`auth-country-option${countryOption.code === phoneCountry.code ? ' selected' : ''}`}
                                  onClick={() => selectPhoneCountry(countryOption)}
                                  onKeyDown={(event) => {
                                    if (event.key === 'Enter' || event.key === ' ') {
                                      event.preventDefault()
                                      selectPhoneCountry(countryOption)
                                    }
                                  }}
                                >
                                  <span>{countryOption.flag}</span>
                                  <span className="auth-country-label">{countryOption.name}</span>
                                  <span className="auth-country-code">{countryOption.dialCode}</span>
                                </button>
                              ))}
                            </div>
                          </div>
                        )}
                      </div>
                      <input
                        required
                        type="tel"
                        autoComplete="tel-national"
                        value={phoneLocal}
                        onChange={(event) => setPhoneLocal(formatLocalPhoneNumber(event.target.value))}
                        placeholder={phoneCountry.code === 'RW' ? '78X XXX XXX' : 'Phone number'}
                        aria-label="Phone number"
                      />
                    </div>
                  </label>
                  <label className="auth-field"><span>Age</span><input required type="number" min="10" max="100" value={age} onChange={event => setAge(event.target.value)} placeholder="Age" /></label>
                  <label className="auth-field"><span>Sex</span><select required value={sex} onChange={event => setSex(event.target.value)}><option value="">Select sex</option><option value="FEMALE">Female</option><option value="MALE">Male</option><option value="OTHER">Other</option></select></label>
                </div>
              </div>

              <div className="register-form-section">
                <div className="auth-section-header"><span>02</span><h3>Professional Information</h3></div>
                <div className="auth-field-grid auth-field-grid--2">
                  <label className="auth-field"><span>Highest diploma</span><select required value={diploma} onChange={event => setDiploma(event.target.value)}><option value="">Select diploma</option><option value="PRIMARY">Primary education</option><option value="SECONDARY">Secondary education</option><option value="DIPLOMA">Healthcare diploma</option><option value="BACHELOR">Bachelor degree</option><option value="MASTER">Master degree</option><option value="OTHER">Other qualification</option></select></label>
                  <label className="auth-field"><span>Primary language</span><select required value={languages} onChange={event => setLanguages(event.target.value)}><option value="">Select language</option><option value="KINYARWANDA">Kinyarwanda</option><option value="ENGLISH">English</option><option value="FRENCH">French</option><option value="OTHER">Other language</option></select></label>
                </div>
              </div>

              <div className="register-form-section">
                <div className="auth-section-header"><span>03</span><h3>Identification</h3></div>
                <div className="auth-field-grid auth-field-grid--2">
                  <label className="auth-field auth-field--full"><span>National ID or passport</span><input required value={identificationNumber} onChange={event => setIdentificationNumber(event.target.value)} placeholder="National ID or passport" /></label>
                  <label className="auth-field"><span>Residence</span><select required value={residence} onChange={event => setResidence(event.target.value)}><option value="">Select residence</option><option value="KIGALI">Kigali City</option><option value="EASTERN">Eastern Province</option><option value="NORTHERN">Northern Province</option><option value="SOUTHERN">Southern Province</option><option value="WESTERN">Western Province</option><option value="OTHER">Outside Rwanda</option></select></label>
                  <label className="auth-field auth-field--full"><span>Address</span><textarea required value={address} onChange={event => setAddress(event.target.value)} placeholder="Full address" rows={3} /></label>
                  <label className="auth-field"><span>Country</span><div className="auth-country-select-wrap" ref={countryRef}>
                    <button type="button" className="auth-country-button auth-country-name-button" aria-expanded={countryOpen} aria-haspopup="listbox" onClick={(event) => {
                      if (event.detail !== 0) setCountryOpen(!countryOpen)
                    }} onKeyDown={(event) => {
                      if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault()
                        setCountryOpen(true)
                      }
                    }}>
                      <span className="auth-country-flag">{selectedCountry?.flag}</span>
                      <span className="auth-country-name">{selectedCountry?.name}</span>
                      <span className="auth-country-dial">{selectedCountry?.code}</span>
                      <ChevronDown size={14} className="auth-country-caret" />
                    </button>
                    {countryOpen && (
                      <div className="auth-country-menu" role="listbox" aria-label="Select your country">
                        <div className="auth-country-search-wrap">
                          <Search size={14} />
                          <input
                            value={countrySearch}
                            onChange={(event) => setCountrySearch(event.target.value)}
                            placeholder="Search country or ISO code"
                            aria-label="Search your country"
                          />
                        </div>
                        <div className="auth-country-options">
                          {filteredCountries.map((countryOption) => (
                            <button
                              key={countryOption.code}
                              type="button"
                              className={`auth-country-option${countryOption.name === country ? ' selected' : ''}`}
                              onClick={() => selectCountry(countryOption)}
                              onKeyDown={(event) => {
                                if (event.key === 'Enter' || event.key === ' ') {
                                  event.preventDefault()
                                  selectCountry(countryOption)
                                }
                              }}
                            >
                              <span>{countryOption.flag}</span>
                              <span className="auth-country-label">{countryOption.name}</span>
                              <span className="auth-country-code">{countryOption.code}</span>
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                  </div></label>
                </div>
              </div>

              <div className="register-form-section">
                <div className="auth-section-header"><span>04</span><h3>Account Security</h3></div>
                <div className="auth-field-grid auth-field-grid--2">
                  <label className="auth-field auth-field--full"><span>Email address</span><input required type="email" autoComplete="email" value={email} onChange={event => setEmail(event.target.value)} placeholder="Email address" /></label>
                  <label className="auth-field"><span>Password</span><PasswordField required minLength={8} value={password} onChange={setPassword} placeholder="Password" label="Password" autoComplete="new-password" />
                    <div className={`auth-password-guidance ${passwordStrengthClass}`}>
                      <div className="auth-password-meter" role="progressbar" aria-label="Password strength" aria-valuemin={0} aria-valuemax={5} aria-valuenow={passwordStrengthScore} aria-valuetext={passwordStrengthLabel}>
                        {Array.from({ length: 5 }, (_, index) => <span key={index} className={index < passwordStrengthScore ? 'active' : ''} />)}
                      </div>
                      <span aria-live="polite">{passwordStrengthLabel}. Use 12 or more characters and mix letter cases, numbers and symbols for a stronger password.</span>
                    </div>
                  </label>
                  <label className="auth-field"><span>Confirm password</span><PasswordField required minLength={8} value={passwordConfirmation} onChange={setPasswordConfirmation} placeholder="Confirm password" label="Confirm password" autoComplete="new-password" />
                    {passwordsMatch && <span className="auth-password-match" role="status">Passwords match.</span>}
                    {passwordsMismatch && <span className="auth-password-mismatch" role="status">Passwords do not match yet.</span>}
                  </label>
                </div>
              </div>

              {error && <p className="error-text" role="alert">{error}</p>}
              <button className="button register-button" type="submit" disabled={submitting || !isApiConfigured}>
                {submitting ? 'Please wait…' : 'CREATE ACCOUNT →'}
              </button>

              <div className="auth-footer-text">
                Already have an account? <Link to="/login">Sign in</Link>
              </div>
            </form>
          </div>
        )}
      </div>
    )}
  </section>
}
function AuthFlow({ mode }: { mode: 'login' | 'register' | 'forgot' }) { return <AuthForm key={mode} mode={mode} /> }
function ResetPassword() {
  const [email, setEmail] = useState('')
  const [code, setCode] = useState('')
  const [password, setPassword] = useState('')
  const [confirmation, setConfirmation] = useState('')
  const [error, setError] = useState('')
  const [updated, setUpdated] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const submitLock = useRef(false)

  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (submitLock.current) return
    setError('')
    if (password.length < 8) { setError('Password must be at least 8 characters.'); return }
    if (password !== confirmation) { setError('Passwords do not match.'); return }
    if (!apiClient) { setError('Password reset is temporarily unavailable.'); return }
    submitLock.current = true
    setSubmitting(true)
    try {
      const { error: updateError } = await apiClient.auth.completePasswordReset({ email: email.trim(), code, password })
      if (updateError) setError(updateError.message)
      else setUpdated(true)
    } catch (requestError: unknown) {
      setError(requestError instanceof Error ? requestError.message : 'Unable to reset your password right now.')
    } finally {
      submitLock.current = false
      setSubmitting(false)
    }
  }

  return <section className="auth-page"><div className="auth-shell"><div className="login-title">Carepath International Health Academy</div><div className="auth-card login-card">
    {updated ? <div className="success-message centered"><CheckCircle2 /><strong>Password updated</strong><span>Your password has been changed securely.</span><Link className="button button-primary" to="/login">Return to login <ArrowRight size={16} /></Link></div> : <><div className="login-heading">Create a new password</div><form onSubmit={submit} className="login-form">
      <label className="login-field"><span>Email address</span><input required type="email" autoComplete="email" value={email} onChange={event => setEmail(event.target.value)} placeholder="Email address" /></label>
      <label className="login-field"><span>Six-digit reset code</span><input required inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} value={code} onChange={event => setCode(event.target.value.replace(/[^0-9]/g, '').slice(0, 6))} placeholder="000000" /></label>
      <label className="login-field"><span>New password</span><PasswordField required minLength={8} value={password} onChange={setPassword} placeholder="At least 8 characters" label="New password" autoComplete="new-password" /></label>
      <label className="login-field"><span>Confirm password</span><PasswordField required minLength={8} value={confirmation} onChange={setConfirmation} placeholder="Confirm password" label="Confirm password" autoComplete="new-password" /></label>
      {error && <p className="error-text">{error}</p>}
      <button className="button login-button" type="submit" disabled={submitting}>{submitting ? 'Updating…' : 'Update password'} <ArrowRight size={16} /></button>
    </form></>}
  </div></div></section>
}
type SocialLink = { label: string; href: string; icon: typeof FaInstagram }
function buildSocialLinks(socials: ContactContent['socials']): SocialLink[] {
  return [
    { label: 'Instagram', href: socials.instagram || 'https://instagram.com', icon: FaInstagram },
    { label: 'LinkedIn', href: socials.linkedin || 'https://linkedin.com', icon: FaLinkedinIn },
    { label: 'WhatsApp', href: socials.whatsapp || 'https://wa.me/250000000000', icon: FaWhatsapp },
    { label: 'Facebook', href: socials.facebook || 'https://facebook.com', icon: FaFacebookF },
    { label: 'TikTok', href: socials.tiktok || 'https://tiktok.com', icon: FaTiktok },
    { label: 'X', href: socials.x || 'https://x.com', icon: FaXTwitter }
  ]
}
function SocialLinks() { const contact = useSiteContent('content.contact', CONTACT_DEFAULTS); const links = buildSocialLinks(contact.socials); return <section className="social-strip"><div className="container social-strip-inner"><div><span className="eyebrow">Stay connected</span><strong>Care, learning and community updates.</strong></div><div className="social-links">{links.map((link) => <a key={link.label} href={link.href} target="_blank" rel="noreferrer" aria-label={link.label} title={link.label}><link.icon /></a>)}</div></div></section> }
function Dashboard() {
  const navigate = useNavigate()
  const [authorized, setAuthorized] = useState(false)
  const [checkingAccess, setCheckingAccess] = useState(true)

  useEffect(() => {
    let active = true
    getCurrentProfile().then(profile => {
      if (!active) return
      if (!profile) { navigate('/login', { replace: true }); return }
      if (isAdminRole(profile.role)) { navigate('/admin', { replace: true }); return }
      setAuthorized(true)
    }).catch(() => {
      if (active) navigate('/login', { replace: true })
    }).finally(() => {
      if (active) setCheckingAccess(false)
    })

    return () => { active = false }
  }, [navigate])

  if (checkingAccess) return <section className="auth-page"><div className="auth-card"><p>Checking your secure session…</p></div></section>
  if (!authorized) return null

  return (
    <Routes>
      <Route element={<StudentDashboardLayout />}>
        <Route path="/dashboard" element={<StudentOverview />} />
        <Route path="/dashboard/profile" element={<StudentProfile />} />
        <Route path="/dashboard/courses" element={<StudentCourses />} />
        <Route path="/dashboard/enrollments" element={<StudentEnrollments />} />
        <Route path="/dashboard/schedule" element={<StudentSchedule />} />
        <Route path="/dashboard/certificates" element={<StudentCertificates />} />
        <Route path="/dashboard/notifications" element={<StudentNotifications />} />
        <Route path="/dashboard/settings" element={<StudentSettings />} />
        <Route path="*" element={<Navigate to="/dashboard" replace />} />
      </Route>
    </Routes>
  )
}
function Admin() {
  return (
    <Suspense fallback={<div role="status" style={{ minHeight: '60vh', display: 'grid', placeItems: 'center', color: '#7598a5' }}>Loading admin portal…</div>}>
      <AdminPortal />
    </Suspense>
  )
}

const dashboardNav = [
  { label: 'Overview', to: '/dashboard', icon: LayoutDashboard },
  { label: 'My Profile', to: '/dashboard/profile', icon: UserRound },
  { label: 'My Courses', to: '/dashboard/courses', icon: BookOpen },
  { label: 'My Enrollments', to: '/dashboard/enrollments', icon: ClipboardList },
  { label: 'Training Schedule', to: '/dashboard/schedule', icon: CalendarDays },
  { label: 'Certificates', to: '/dashboard/certificates', icon: Award },
  { label: 'Notifications', to: '/dashboard/notifications', icon: Bell },
  { label: 'Settings', to: '/dashboard/settings', icon: Settings },
]

function StudentDashboardLayout() {
  const navigate = useNavigate()
  const location = useLocation()
  const [sidebarOpen, setSidebarOpen] = useState(false)
  const [profile, setProfile] = useState<Profile | null>(null)
  const [unreadNotifications, setUnreadNotifications] = useState(0)

  useEffect(() => {
    let active = true
    async function loadProfile() {
      try {
        const currentProfile = await getCurrentProfile()
        if (!active) return
        setProfile(currentProfile)
        if (!apiClient || !currentProfile) return
        const { data, error } = await apiClient.from('notifications').select('id,read_at').eq('user_id', currentProfile.id)
        if (!error && data) setUnreadNotifications(data.filter((item: { read_at?: string | null }) => !item.read_at).length)
      } catch {
        setProfile(null)
      }
    }
    loadProfile()
    return () => { active = false }
  }, [])

  const signOut = async () => {
    await apiClient?.auth.signOut()
    navigate('/login', { replace: true })
  }

  const activeNav = dashboardNav.find(item => location.pathname === item.to || location.pathname.startsWith(`${item.to}/`)) ?? dashboardNav[0]
  const page = location.pathname === '/dashboard/profile' ? <StudentProfile />
    : location.pathname === '/dashboard/courses' ? <StudentCourses />
      : location.pathname === '/dashboard/enrollments' ? <StudentEnrollments />
        : location.pathname === '/dashboard/schedule' ? <StudentSchedule />
          : location.pathname === '/dashboard/certificates' ? <StudentCertificates />
            : location.pathname === '/dashboard/notifications' ? <StudentNotifications />
              : location.pathname === '/dashboard/settings' ? <StudentSettings />
                : <StudentOverview />

  return (
    <section className="student-dashboard-page">
      <div className="student-dashboard-shell">
        <aside className={`student-sidebar ${sidebarOpen ? 'open' : ''}`}>
          <div className="student-sidebar-header">
            <Link className="brand student-brand" to="/" onClick={() => setSidebarOpen(false)}>
              <span className="brand-mark"><HeartPulse size={21} /></span>
              <span>Carepath International Health Academy</span>
            </Link>
            <button className="student-close-btn" aria-label="Close navigation" onClick={() => setSidebarOpen(false)}>
              <X size={18} />
            </button>
          </div>
          <div className="student-sidebar-meta">Student workspace</div>
          <nav className="student-sidebar-nav">
            {dashboardNav.map(item => {
              const Icon = item.icon
              const isActive = activeNav.to === item.to
              return (
                <NavLink key={item.to} to={item.to} className={`student-nav-item ${isActive ? 'active' : ''}`} onClick={() => setSidebarOpen(false)}>
                  <Icon size={17} />
                  <span>{item.label}</span>
                  {item.label === 'Notifications' && unreadNotifications > 0 && <em>{unreadNotifications}</em>}
                </NavLink>
              )
            })}
          </nav>
          <button className="student-logout" onClick={signOut}><LogOut size={16} /> Sign out</button>
        </aside>

        <div className="student-dashboard-main">
          <header className="student-topbar">
            <div className="student-topbar-left">
              <button className="student-mobile-trigger" aria-label="Open sidebar" onClick={() => setSidebarOpen(true)}>
                <Menu size={20} />
              </button>
              <div>
                <span className="eyebrow">Student portal</span>
                <h1>{profile?.full_name ? `Good morning, ${profile.full_name.split(' ')[0]}` : 'Student portal'}</h1>
              </div>
            </div>
            <div className="student-topbar-actions">
              <Link className="student-topbar-icon" to="/dashboard/notifications" aria-label="Notifications">
                <Bell size={18} />
                {unreadNotifications > 0 && <span className="student-badge">{unreadNotifications}</span>}
              </Link>
              <Link className="student-profile-chip" to="/dashboard/profile">
                <span className="student-avatar">{profile?.full_name?.split(' ').map(part => part[0]).join('').slice(0, 2).toUpperCase() || 'ST'}</span>
                <span>{profile?.full_name || 'Student'}</span>
              </Link>
            </div>
          </header>

          <main className="student-content">{page}</main>
        </div>
      </div>
      {sidebarOpen && <button className="student-overlay" aria-label="Close navigation" onClick={() => setSidebarOpen(false)} />}
    </section>
  )
}

function formatStatusLabel(value: string | null | undefined): string {
  const normalized = (value || 'NOT_STARTED').toUpperCase()
  const labels: Record<string, string> = {
    NOT_STARTED: 'Not Started',
    DRAFT: 'Draft',
    SUBMITTED: 'Submitted',
    PENDING: 'Pending Review',
    APPROVED: 'Approved',
    REJECTED: 'Rejected',
    WAITLISTED: 'Waitlisted',
    COMPLETED: 'Completed',
    CANCELLED: 'Cancelled',
    ACTIVE: 'Active',
    VALID: 'Valid',
  }
  return labels[normalized] || normalized.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase())
}

function formatDate(value: string | null | undefined): string {
  if (!value) return '—'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '—'
  return date.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })
}

function formatDateTime(value: string | null | undefined): string {
  if (!value) return '—'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '—'
  return date.toLocaleString(undefined, { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}

function firstRelation<T>(value: T | T[] | null | undefined): T | undefined {
  if (Array.isArray(value)) return value[0]
  return value ?? undefined
}

function StudentOverview() {
  const [profile, setProfile] = useState<Profile | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [stats, setStats] = useState({ registration: 'Not Started', review: 'Not Started', notifications: 0, enrollment: 'No active enrollment' })

  useEffect(() => {
    let active = true
    async function load() {
      try {
        if (!apiClient) throw new Error('The PHP API is unavailable.')
        const currentProfile = await getCurrentProfile()
        if (!currentProfile) throw new Error('Your profile is unavailable. Please sign in again.')
        setProfile(currentProfile)
        const [enrollmentResult, notificationResult] = await Promise.all([
          apiClient.from('enrollments').select('id,status,created_at,course_id').eq('student_id', currentProfile.id).order('created_at', { ascending: false }),
          apiClient.from('notifications').select('id,read_at').eq('user_id', currentProfile.id)
        ])
        if (enrollmentResult.error) throw enrollmentResult.error
        if (notificationResult.error) throw notificationResult.error
        const enrollments = enrollmentResult.data ?? []
        const latestEnrollment = enrollments[0]
        const courseResult = latestEnrollment?.course_id
          ? await apiClient.from('courses').select('id,title').eq('id', latestEnrollment.course_id).maybeSingle()
          : { data: null, error: null }
        if (courseResult.error) throw courseResult.error
        const latestCourse = courseResult.data
        const unreadCount = (notificationResult.data ?? []).filter((item: { read_at?: string | null }) => !item.read_at).length
        setStats({
          registration: latestEnrollment ? formatStatusLabel(latestEnrollment.status) : 'Not Started',
          review: latestEnrollment ? formatStatusLabel(latestEnrollment.status) : 'Not Started',
          notifications: unreadCount,
          enrollment: latestEnrollment ? `${latestCourse?.title || 'Program'} · ${formatStatusLabel(latestEnrollment.status)}` : 'No active enrollment',
        })
      } catch (loadError: unknown) {
        setError(loadError instanceof Error ? loadError.message : 'Unable to load your dashboard.')
      } finally {
        if (active) setLoading(false)
      }
    }
    load()
    return () => { active = false }
  }, [])

  if (loading) return <div className="student-section"><div className="student-panel"><p>Loading your student dashboard…</p></div></div>
  if (error) return <div className="student-section"><div className="student-panel student-error"><p>{error}</p></div></div>

  return (
    <div className="student-section">
      <div className="student-hero-card">
        <div>
          <span className="eyebrow">Your learning journey</span>
          <h2>Welcome back, {profile?.full_name?.split(' ')[0] || 'Student'}.</h2>
        </div>
        <Link className="button button-primary" to="/dashboard/profile">Review profile</Link>
      </div>

      <div className="student-metrics">
        <div className="student-metric-card">
          <div className="student-metric-label">Registration Status</div>
          <div className="student-metric-value">{stats.registration}</div>
          <div className="student-metric-foot">Latest application status</div>
        </div>
        <div className="student-metric-card">
          <div className="student-metric-label">Admin Review Status</div>
          <div className="student-metric-value">{stats.review}</div>
          <div className="student-metric-foot">Decision timeline</div>
        </div>
        <div className="student-metric-card">
          <div className="student-metric-label">Notifications</div>
          <div className="student-metric-value">{stats.notifications}</div>
          <div className="student-metric-foot">Unread updates</div>
        </div>
        <div className="student-metric-card">
          <div className="student-metric-label">Current Enrollment</div>
          <div className="student-metric-value student-metric-compact">{stats.enrollment}</div>
          <div className="student-metric-foot">Active learning status</div>
        </div>
      </div>

      <div className="student-columns">
        <div className="student-panel">
          <div className="student-panel-header">
            <h3>Complete your registration</h3>
            <span className="student-pill pill-primary">New</span>
          </div>
          <RegistrationPanel />
        </div>
        <div className="student-panel">
          <div className="student-panel-header">
            <h3>Recent updates</h3>
            <Link to="/dashboard/notifications">View all</Link>
          </div>
          <RecentNotifications />
        </div>
      </div>
    </div>
  )
}

function RegistrationPanel() {
  const [profile, setProfile] = useState<Profile | null>(null)
  const [courses, setCourses] = useState<Array<{ id: string; title: string; description: string; duration: string; slug: string; price: number | string }>>([])
  const [schedules, setSchedules] = useState<Array<{ id: string; course_id: string; starts_at: string; ends_at: string; location?: string; trainer?: string; status?: string; available_seats?: number }>>([])
  const [selectedCourseId, setSelectedCourseId] = useState('')
  const [enrollments, setEnrollments] = useState<Array<{ id: string; status: string; created_at: string; courses?: { title?: string }[] | { title?: string } }>>([])
  const [loading, setLoading] = useState(true)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')

  const fetchData = async () => {
    if (!apiClient) return
    const currentProfile = await getCurrentProfile()
    if (!currentProfile) return
    setProfile(currentProfile)

    const [coursesResult, schedulesResult, enrollmentsResult] = await Promise.all([
      apiClient.from('courses').select('id,title,description,duration,slug,price').eq('is_published', true).order('created_at', { ascending: false }),
      apiClient.from('course_schedules').select('id,course_id,starts_at,ends_at,location,trainer,status,available_seats').order('starts_at', { ascending: true }),
      apiClient.from('enrollments').select('id,status,created_at,courses(title)').eq('student_id', currentProfile.id).order('created_at', { ascending: false })
    ])

    if (coursesResult.error) throw coursesResult.error
    if (schedulesResult.error) throw schedulesResult.error
    if (enrollmentsResult.error) throw enrollmentsResult.error

    setCourses(coursesResult.data ?? [])
    setSchedules((schedulesResult.data ?? []).filter((schedule: { status?: string; available_seats?: number; ends_at: string }) => !['CLOSED','CANCELLED','FULL'].includes(String(schedule.status ?? '').toUpperCase()) && Number(schedule.available_seats ?? 1) > 0 && new Date(schedule.ends_at).getTime() > Date.now()))
    setEnrollments(enrollmentsResult.data ?? [])
  }

  useEffect(() => {
    let active = true
    async function load() {
      try {
        await fetchData()
      } catch (loadError: unknown) {
        setError(loadError instanceof Error ? loadError.message : 'Unable to load your registration options.')
      } finally {
        if (active) setLoading(false)
      }
    }
    load()
    return () => { active = false }
  }, [])

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const form = event.currentTarget
    if (!apiClient || !profile) return
    const formData = new FormData(form)
    const courseId = String(formData.get('course_id') || '')
    const scheduleId = String(formData.get('schedule_id') || '')
    const note = String(formData.get('note') || '').trim()
    const phone = String(formData.get('phone') || '').trim()
    const location = String(formData.get('location') || '').trim()

    const hasAvailableSchedule = schedules.some(schedule => String(schedule.course_id) === courseId)
    if (!courseId || (hasAvailableSchedule && !scheduleId) || !phone || !location || !note) {
      setError('Please choose a course and an available training schedule when one is offered, then complete the phone number, location and note fields.')
      return
    }

    try {
      setSubmitting(true)
      setError('')
      setSuccess('')

      const selectedCourse = courses.find(course => String(course.id) === courseId)
      if (!selectedCourse) throw new Error('Choose an available course.')
      const coursePrice = Number(selectedCourse.price ?? 0)
      if (!Number.isSafeInteger(coursePrice) || coursePrice < 0) throw new Error('This course has an invalid price. Please contact the institute.')

      const { data: existing, error: existingError } = await apiClient.from('enrollments').select('id,status').eq('student_id', profile.id).eq('course_id', courseId).in('status', ['PENDING', 'APPROVED', 'WAITLISTED']).maybeSingle()
      if (existingError) throw existingError
      if (existing && coursePrice <= 0) {
        setError('You already have an active registration for this course.')
        return
      }

      const { error: profileError } = await apiClient.from('profiles').update({ phone, updated_at: new Date().toISOString() }).eq('id', profile.id)
      if (profileError) throw profileError

      let enrollmentId = existing?.id ? String(existing.id) : ''
      if (!enrollmentId) {
        // The API assigns the initial PENDING status server-side.
        // Students must not submit or override workflow status themselves.
        const { data: createdEnrollment, error: enrollmentError } = await apiClient.from('enrollments').insert({
          student_id: profile.id,
          course_id: courseId,
          schedule_id: scheduleId,
          application_note: `Location: ${location}\n\nRegistration details: ${note}`
        }).select('id').single()
        if (enrollmentError) throw enrollmentError
        enrollmentId = String(createdEnrollment?.id ?? '')
        if (!enrollmentId) throw new Error('The enrollment could not be confirmed.')
      }

      if (coursePrice > 0) {
        const { data: sessionData, error: sessionError } = await apiClient.auth.getSession()
        if (sessionError || !sessionData?.session?.access_token) throw new Error('Your session expired. Sign in again before paying.')
        const paymentResponse = await fetch('/api/payments/create', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${sessionData.session.access_token}`,
            'Idempotency-Key': `carepath-enrollment-${enrollmentId}-${crypto.randomUUID()}`,
          },
          body: JSON.stringify({ enrollment_id: enrollmentId, phone }),
        })
        let paymentResult: { error?: string; data?: { status?: string; amount?: number; reference?: string | null }; message?: string } = {}
        try { paymentResult = await paymentResponse.json() as typeof paymentResult } catch { /* handled by the status check below */ }
        if (!paymentResponse.ok) throw new Error(paymentResult.error || 'GetPaid could not start the payment. Please try again.')
        if (paymentResult.data?.status === 'SUCCESS') {
          setSuccess(`Payment for ${selectedCourse.title} is already confirmed. Your course access is being updated.`)
        } else {
          setSuccess(`Payment request for ${selectedCourse.title} (${coursePrice.toLocaleString()} RWF) has been sent to ${phone}. Approve the prompt on your phone. Access opens automatically after GetPaid confirms payment.`)
        }
      } else {
        setSuccess('Registration submitted successfully. The admin team will review your application.')
      }

      await fetchData()
      form.reset()
      setSelectedCourseId('')
    } catch (saveError: unknown) {
      setError(saveError instanceof Error ? saveError.message : 'Unable to submit your course registration.')
    } finally {
      setSubmitting(false)
    }
  }

  if (loading) return <p className="student-empty-state">Loading open courses…</p>

  return (
    <div className="student-registration-block">
      {courses.length === 0 ? (
        <p className="student-empty-state">No published courses are currently available.</p>
      ) : (
        <form className="student-form" onSubmit={handleSubmit}>
          <div className="student-form-grid">
            <label>
              <span>Full name</span>
              <input value={profile?.full_name || ''} disabled />
            </label>
            <label>
              <span>Phone</span>
              <input name="phone" type="tel" defaultValue={profile?.phone || ''} required />
            </label>
            <label>
              <span>Course</span>
              <select name="course_id" value={selectedCourseId} onChange={event => setSelectedCourseId(event.target.value)} required>
                <option value="" disabled>Select a course</option>
                {courses.map(course => <option key={course.id} value={course.id}>{course.title} — {Number(course.price ?? 0).toLocaleString()} RWF</option>)}
              </select>
            </label>
            <label>
              <span>Training schedule</span>
              <select name="schedule_id" defaultValue="" required={schedules.some(schedule => String(schedule.course_id) === selectedCourseId)} disabled={!selectedCourseId || schedules.filter(schedule => String(schedule.course_id) === selectedCourseId).length === 0}>
                <option value="" disabled>{selectedCourseId ? 'Select an available schedule' : 'Choose a course first'}</option>
                {schedules.filter(schedule => String(schedule.course_id) === selectedCourseId).map(schedule => <option key={schedule.id} value={schedule.id}>{formatDateTime(schedule.starts_at)} – {formatDateTime(schedule.ends_at)}{schedule.location ? ` · ${schedule.location}` : ''}{schedule.trainer ? ` · ${schedule.trainer}` : ''}</option>)}
              </select>
              {selectedCourseId && schedules.every(schedule => String(schedule.course_id) !== selectedCourseId) && <small>No future schedule is available yet. You may still submit your registration; the institute will assign your training schedule.</small>}
            </label>
            <label>
              <span>Location</span>
              <input name="location" placeholder="District or city" required />
            </label>
            <label className="student-form-wide">
              <span>Application note</span>
              <textarea name="note" rows={4} placeholder="Tell us why you want to attend this program" required />
            </label>
          </div>
          {error && <div className="student-alert error">{error}</div>}
          {success && <div className="student-alert success">{success}</div>}
          <button className="button button-primary" type="submit" disabled={submitting}>{submitting ? 'Processing…' : (Number(courses.find(course => String(course.id) === selectedCourseId)?.price ?? 0) > 0 ? 'Continue to payment' : 'Submit enrollment')}</button>
        </form>
      )}

      {enrollments.length > 0 && (
        <div className="student-mini-list">
          <h4>Your recent applications</h4>
          {enrollments.slice(0, 3).map(item => {
            const itemCourse = firstRelation(item.courses)
            return <div className="student-mini-item" key={item.id}>
              <div>
                <strong>{itemCourse?.title || 'Program application'}</strong>
                <small>{formatDate(item.created_at)}</small>
              </div>
              <span className={`student-status-badge status-${(item.status || 'PENDING').toLowerCase()}`}>{formatStatusLabel(item.status)}</span>
            </div>
          })}
        </div>
      )}
    </div>
  )
}

function RecentNotifications() {
  const [items, setItems] = useState<Array<{ id: string; title: string; message: string; created_at: string; read_at?: string }>>([])
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    let active = true
    async function load() {
      if (!apiClient) return
      const currentProfile = await getCurrentProfile()
      if (!currentProfile) return
      const { data, error } = await apiClient.from('notifications').select('*').eq('user_id', currentProfile.id).order('created_at', { ascending: false }).limit(4)
      if (!active) return
      if (!error) setItems(data ?? [])
      setLoading(false)
    }
    load()
    return () => { active = false }
  }, [])

  if (loading) return <p className="student-empty-state">Loading updates…</p>
  if (items.length === 0) return <p className="student-empty-state">No notifications yet.</p>

  return (
    <div className="student-notification-list">
      {items.map(item => (
        <div key={item.id} className={`student-notification-item ${item.read_at ? 'read' : 'unread'}`}>
          <strong>{item.title}</strong>
          <p>{item.message}</p>
          <small>{formatDateTime(item.created_at)}</small>
        </div>
      ))}
    </div>
  )
}

function StudentProfile() {
  const [profile, setProfile] = useState<Profile | null>(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')
  const [formData, setFormData] = useState({ full_name: '', phone: '', address: '', country: '', residence: '', email: '' })
  const [avatarFile, setAvatarFile] = useState<UploadedFile | null>(null)

  useEffect(() => {
    let active = true
    async function load() {
      try {
        const currentProfile = await getCurrentProfile()
        if (!currentProfile) throw new Error('Your profile is unavailable.')
        if (!active) return
        setProfile(currentProfile)
        setAvatarFile(currentProfile.avatar_path ? { path: currentProfile.avatar_path, name: 'Current profile photo', type: 'image/*', size: 0 } : null)
        setFormData({
          full_name: currentProfile.full_name || '',
          phone: currentProfile.phone || '',
          address: currentProfile.address || '',
          country: currentProfile.country || '',
          residence: currentProfile.residence || '',
          email: currentProfile.email || '',
        })
      } catch (loadError: unknown) {
        setError(loadError instanceof Error ? loadError.message : 'Unable to load your profile.')
      } finally {
        if (active) setLoading(false)
      }
    }
    load()
    return () => { active = false }
  }, [])

  const handleChange = (field: keyof typeof formData, value: string) => setFormData(prev => ({ ...prev, [field]: value }))

  const handleSave = async (event: React.FormEvent) => {
    event.preventDefault()
    if (!profile || !apiClient) return
    setSaving(true)
    setError('')
    setSuccess('')
    try {
      const { error: updateError } = await apiClient.from('profiles').update({
        full_name: formData.full_name.trim(),
        phone: formData.phone.trim(),
        address: formData.address.trim(),
        country: formData.country.trim(),
        residence: formData.residence.trim(),
        avatar_path: avatarFile?.path || null,
        updated_at: new Date().toISOString(),
      }).eq('id', profile.id)

      if (updateError) throw updateError
      setSuccess('Profile updated successfully.')
      setProfile({ ...profile, full_name: formData.full_name.trim(), phone: formData.phone.trim(), address: formData.address.trim(), country: formData.country.trim(), residence: formData.residence.trim() })
    } catch (saveError: unknown) {
      setError(saveError instanceof Error ? saveError.message : 'Unable to update your profile.')
    } finally {
      setSaving(false)
    }
  }

  if (loading) return <div className="student-section"><div className="student-panel"><p>Loading your profile…</p></div></div>

  return (
    <div className="student-section">
      <div className="student-panel">
        <div className="student-panel-header">
          <h3>My profile</h3>
          <span className="student-pill">{profile?.role || 'STUDENT'}</span>
        </div>

        <form className="student-form" onSubmit={handleSave}>
                    <div className="profile-upload-row">
                      <div className="student-avatar student-avatar-large">{formData.full_name.split(' ').map(part => part[0]).join('').slice(0, 2).toUpperCase() || 'ST'}</div>
                      <div><strong>Profile photo</strong><FileUploader bucket="profile-images" pathPrefix={profile?.id || 'profile'} value={avatarFile} accept="image/jpeg,image/png,image/webp" maxBytes={5 * 1024 * 1024} onUploaded={setAvatarFile} onRemoved={() => setAvatarFile(null)} /></div>
                    </div>
          <div className="student-form-grid">
            <label><span>Full name</span><input value={formData.full_name} onChange={event => handleChange('full_name', event.target.value)} required /></label>
            <label><span>Email</span><input value={formData.email} disabled /></label>
            <label><span>Phone</span><input value={formData.phone} onChange={event => handleChange('phone', event.target.value)} /></label>
            <label><span>Country</span><input value={formData.country} onChange={event => handleChange('country', event.target.value)} /></label>
            <label><span>Residence</span><input value={formData.residence} onChange={event => handleChange('residence', event.target.value)} /></label>
            <label className="student-form-wide"><span>Address</span><textarea rows={3} value={formData.address} onChange={event => handleChange('address', event.target.value)} /></label>
          </div>
          {error && <div className="student-alert error">{error}</div>}
          {success && <div className="student-alert success">{success}</div>}
          <button className="button button-primary" type="submit" disabled={saving}>{saving ? 'Saving…' : 'Save profile'}</button>
        </form>
      </div>
    </div>
  )
}


type LearningQuestion = { id: string; question: string; question_type: string; options: string[]; points: number }
type LearningData = {
  enrollment: { id: string; course_id: string; status: string }
  lessons: Array<{ id: string; title: string; description: string; content_type: string; content: string; completed: boolean }>
  exam: null | { id: string; title: string; instructions: string; pass_mark: number; duration_minutes: number | null; max_attempts: number; attempt_count: number; attempts: Array<{ id: string; attempt_number: number; score: number | null; passed: boolean | null; started_at: string; submitted_at: string | null }>; questions: LearningQuestion[] }
}
function CourseLearningPanel({ enrollmentId, autoOpen = false }: { enrollmentId: string; autoOpen?: boolean }) {
  const [opened, setOpened] = useState(autoOpen)
  const [data, setData] = useState<LearningData | null>(null)
  const [answers, setAnswers] = useState<Record<string, string | string[]>>({})
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [clock, setClock] = useState(Date.now())
  const [activeAttemptId, setActiveAttemptId] = useState('')
  const [certificateIssued, setCertificateIssued] = useState(false)
  useEffect(() => { if (!opened) return; const timer = window.setInterval(() => setClock(Date.now()), 1000); return () => window.clearInterval(timer) }, [opened])
  const load = async () => {
    if (!apiClient) throw new Error('The learning service is unavailable.')
    const { data: sessionData, error: sessionError } = await apiClient.auth.getSession()
    if (sessionError || !sessionData.session?.access_token) throw new Error('Sign in again to access your course.')
    const response = await fetch(`/api/learning?enrollment_id=${encodeURIComponent(enrollmentId)}`, {
      headers: { Authorization: `Bearer ${sessionData.session.access_token}` },
    })
    const payload = await response.json() as { data?: LearningData; error?: string }
    if (!response.ok || !payload.data) throw new Error(payload.error || 'Course learning is not available yet. Confirm your enrollment and payment.')
    setData(payload.data)
    const active = payload.data.exam?.attempts.find(attempt => !attempt.submitted_at)
    setActiveAttemptId(active?.id || '')
  }
  const open = async () => {
    setOpened(true)
    if (data) return
    setLoading(true); setError('')
    try { await load() } catch (e) { setError(e instanceof Error ? e.message : 'Unable to load lessons.') }
    finally { setLoading(false) }
  }
  useEffect(() => { if (autoOpen) void open() }, [autoOpen, enrollmentId])
  const markComplete = async (lessonId: string) => {
    if (!apiClient) return
    setSaving(true); setError(''); setNotice('')
    try {
      const { data: sessionData } = await apiClient.auth.getSession()
      const response = await fetch('/api/learning', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sessionData.session?.access_token || ''}` },
        body: JSON.stringify({ operation: 'complete_lesson', enrollment_id: enrollmentId, lesson_id: lessonId }),
      })
      const payload = await response.json() as { error?: string }
      if (!response.ok) throw new Error(payload.error || 'Could not save lesson progress.')
      await load()
      setNotice('Lesson marked complete.')
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not save lesson progress.') }
    finally { setSaving(false) }
  }

  const startExam = async () => {
    if (!apiClient || !data?.exam) return
    setSaving(true); setError(''); setNotice('')
    try {
      const { data: sessionData } = await apiClient.auth.getSession()
      const response = await fetch('/api/learning', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sessionData.session?.access_token || ''}` },
        body: JSON.stringify({ operation: 'start_exam', enrollment_id: enrollmentId, exam_id: data.exam.id }),
      })
      const payload = await response.json() as { data?: { attempt_id: string; resumed?: boolean }; error?: string }
      if (!response.ok || !payload.data) throw new Error(payload.error || 'Could not start the exam.')
      setActiveAttemptId(payload.data.attempt_id)
      setAnswers({})
      setNotice(payload.data.resumed ? 'Resuming your active exam attempt.' : 'Exam started. Your time limit is now running.')
      await load()
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not start the exam.') }
    finally { setSaving(false) }
  }
  const submitExam = async () => {
    if (!apiClient || !data?.exam) return
    setSaving(true); setError(''); setNotice('')
    try {
      const { data: sessionData } = await apiClient.auth.getSession()
      const response = await fetch('/api/learning', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sessionData.session?.access_token || ''}` },
        body: JSON.stringify({ operation: 'submit_exam', enrollment_id: enrollmentId, exam_id: data.exam.id, attempt_id: activeAttemptId, answers }),
      })
      const payload = await response.json() as { data?: { score: number; passed: boolean; timed_out?: boolean; certificate?: { certificate_number: string; verification_code: string } | null }; error?: string }
      if (!response.ok || !payload.data) throw new Error(payload.error || 'Exam submission failed.')
      setNotice(payload.data.passed ? `You passed with ${payload.data.score}%. Your certificate has been issued.` : payload.data.timed_out ? 'Your exam time expired. This attempt was recorded as not passed.' : `Your score is ${payload.data.score}%. Review the lessons and try again if you have attempts remaining.`)
      setCertificateIssued(Boolean(payload.data.passed && payload.data.certificate))
      if (payload.data.passed && payload.data.certificate?.verification_code) {
        try {
          await downloadIssuedCertificate(payload.data.certificate.verification_code)
          setNotice('You passed with ' + payload.data.score + '%. Your original Carepath certificate PDF has been downloaded.')
        } catch (downloadError) {
          setNotice('You passed with ' + payload.data.score + '% and your certificate is issued. Automatic download could not finish: ' + (downloadError instanceof Error ? downloadError.message : 'Please use Certificates to download it.'))
        }
      }
      setAnswers({})
      await load()
    } catch (e) { setError(e instanceof Error ? e.message : 'Exam submission failed.') }
    finally { setSaving(false) }
  }
  const allLessonsComplete = Boolean(data && data.lessons.every(lesson => lesson.completed))
  const hasPassedExam = Boolean(data?.exam?.attempts.some(attempt => attempt.passed))
  const activeAttempt = data?.exam?.attempts.find(attempt => attempt.id === activeAttemptId)
  const remainingMs = activeAttempt && data?.exam?.duration_minutes ? Math.max(0, Date.parse(activeAttempt.started_at) + data.exam.duration_minutes * 60000 - clock) : null
  const timeExpired = remainingMs !== null && remainingMs <= 0
  if (!opened) return <button type="button" className="button button-light" onClick={open}>Open lessons & exam</button>
  return <div className="student-learning-panel">
    <div className="student-panel-header"><h4>Course learning</h4><button type="button" className="button button-light" onClick={() => setOpened(false)}>Close</button></div>
    {loading && <p>Loading course lessons…</p>}
    {error && <div className="student-alert error" role="alert">{error}</div>}
    {notice && <div className="student-alert success" role="status">{notice}{certificateIssued && <> <Link to="/dashboard/certificates">Open your certificate</Link></>}</div>}
    {data && <>
      <p>{data.lessons.filter(lesson => lesson.completed).length} of {data.lessons.length} lessons completed.</p>
      {data.lessons.map((lesson, index) => <article className="student-lesson-item" key={lesson.id}>
        <div className="student-course-header"><strong>{index + 1}. {lesson.title}</strong><span className="student-status-badge">{lesson.completed ? 'Completed' : 'In progress'}</span></div>
        {lesson.description && <p>{lesson.description}</p>}
        {lesson.content_type === 'LINK' ? <p><a href={lesson.content} target="_blank" rel="noreferrer">Open lesson resource</a></p>
          : lesson.content_type === 'VIDEO' ? <video controls preload="metadata" src={lesson.content} />
          : lesson.content_type === 'PDF' || lesson.content_type === 'FILE' ? <a href={lesson.content} target="_blank" rel="noreferrer">Open lesson file</a>
          : <div className="student-lesson-content">{lesson.content}</div>}
        {!lesson.completed && <button type="button" className="button button-light" disabled={saving} onClick={() => markComplete(lesson.id)}>Mark lesson complete</button>}
      </article>)}
      {data.exam && <section className="student-exam-panel">
        <h4>{data.exam.title}</h4>
        {data.exam.instructions && <p>{data.exam.instructions}</p>}
        <p>Pass mark: {data.exam.pass_mark}% · Attempts: {data.exam.attempt_count}/{data.exam.max_attempts}{data.exam.duration_minutes ? ` · ${data.exam.duration_minutes} minutes` : ''}</p>
        {data.exam.attempts.filter(attempt => attempt.submitted_at).map(attempt => <p key={attempt.id}>Attempt {attempt.attempt_number}: {attempt.score}% — {attempt.passed ? 'Passed' : 'Not passed'}</p>)}
        {!allLessonsComplete && <p>Complete every lesson before starting the final exam.</p>}
        {allLessonsComplete && !hasPassedExam && !activeAttemptId && data.exam.attempt_count < data.exam.max_attempts && <button type="button" className="button button-primary" disabled={saving} onClick={startExam}>{saving ? 'Starting…' : 'Start Exam'}</button>}{hasPassedExam && <p className="student-alert success" role="status">You have passed this course exam. <Link to="/dashboard/certificates">Download your certificate</Link></p>}
        {remainingMs !== null && <p>{timeExpired ? 'Time expired. Submit now to record this attempt.' : `Time remaining: ${Math.floor(remainingMs / 60000)} min ${Math.floor((remainingMs / 1000) % 60)} sec`}</p>}
        {allLessonsComplete && activeAttemptId && data.exam.questions.map((question, index) => <fieldset className="student-exam-question" key={question.id}>
          <legend>{index + 1}. {question.question}</legend>
          {question.options.map(option => <label key={option}><input type={question.question_type === 'MULTIPLE_CHOICE' ? 'checkbox' : 'radio'} name={question.id} checked={question.question_type === 'MULTIPLE_CHOICE' ? (Array.isArray(answers[question.id]) && (answers[question.id] as string[]).includes(option)) : answers[question.id] === option} onChange={event => setAnswers(current => ({ ...current, [question.id]: question.question_type === 'MULTIPLE_CHOICE' ? event.target.checked ? [...(Array.isArray(current[question.id]) ? current[question.id] as string[] : []), option] : (Array.isArray(current[question.id]) ? current[question.id] as string[] : []).filter(value => value !== option) : option }))} /> {option}</label>)}
        </fieldset>)}
        {allLessonsComplete && activeAttemptId && <button type="button" className="button button-primary" disabled={saving || (!timeExpired && data.exam.questions.some(question => !answers[question.id] || Array.isArray(answers[question.id]) && !(answers[question.id] as string[]).length))} onClick={submitExam}>{saving ? 'Submitting…' : 'Submit final exam'}</button>}
        {data.exam.attempt_count >= data.exam.max_attempts && !activeAttemptId && !data.exam.attempts.some(attempt => attempt.passed) && <p>You have used all exam attempts. Contact the institute for assistance.</p>}
      </section>}
      {!data.exam && <p>The final exam has not been published yet.</p>}
    </>}
  </div>
}

function StudentCourses() {
  const location = useLocation()
  const autoOpenEnrollmentId = new URLSearchParams(location.search).get('open') || ''
  type StudentCourseRow = {
    id: string
    status: string
    courses?: { title?: string; description?: string; duration?: string; slug?: string; image_url?: string }[] | { title?: string; description?: string; duration?: string; slug?: string; image_url?: string }
    course_schedules?: { location?: string; trainer?: string; starts_at?: string; ends_at?: string }[] | { location?: string; trainer?: string; starts_at?: string; ends_at?: string }
  }
  const [items, setItems] = useState<StudentCourseRow[]>([])
  const [materials, setMaterials] = useState<Record<string, CourseMaterialInfo>>({})
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [downloading, setDownloading] = useState('')
  const [downloadErrors, setDownloadErrors] = useState<Record<string, string>>({})

  const downloadMaterial = async (itemId: string, slug: string, name?: string) => {
    try {
      setDownloading(itemId)
      setDownloadErrors(current => ({ ...current, [itemId]: '' }))
      const file = await fetchCourseMaterialFile(slug, true)
      const url = URL.createObjectURL(file)
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = name || `${slug}-course-material`
      document.body.appendChild(anchor)
      anchor.click()
      anchor.remove()
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000)
    } catch (downloadError: unknown) {
      setDownloadErrors(current => ({ ...current, [itemId]: downloadError instanceof Error ? downloadError.message : 'Course material download failed.' }))
    } finally {
      setDownloading('')
    }
  }

  useEffect(() => {
    let active = true
    async function load() {
      try {
        if (!apiClient) throw new Error('The application API is unavailable.')
        const currentProfile = await getCurrentProfile()
        if (!currentProfile) throw new Error('Your profile is unavailable.')
        const { error: issuanceError } = await apiClient.rpc('issue_eligible_certificates')
        if (issuanceError) throw issuanceError
        const [{ data, error: queryError }, { data: certificateRows, error: certificateError }] = await Promise.all([
          apiClient.from('enrollments')
            .select('id,status,created_at,course_id,courses(title,description,duration,slug,image_url),course_schedules(location,trainer,starts_at,ends_at)')
            .eq('student_id', currentProfile.id)
            .order('created_at', { ascending: false }),
          apiClient.from('certificates').select('course_id').eq('student_id', currentProfile.id),
        ])
        if (queryError) throw queryError
        if (certificateError) throw certificateError
        const issuedCourseIds = new Set((certificateRows ?? []).map((certificate: { course_id: string }) => String(certificate.course_id)))
        const rows = ((data ?? []) as (StudentCourseRow & { course_id?: string })[]).filter(item => !issuedCourseIds.has(String(item.course_id)))
        if (!active) return
        setItems(rows)

        // Ask the API whether each published course file is available to this signed-in student.
        // Student access does not depend on enrollment approval status.
        const materialEntries = await Promise.all(rows.map(async item => {
          const course = firstRelation(item.courses)
          if (!course?.slug) return [item.id, { available: false }] as const
          try {
            return [item.id, await getCourseMaterialInfo(course.slug)] as const
          } catch {
            return [item.id, { available: false }] as const
          }
        }))
        if (active) setMaterials(Object.fromEntries(materialEntries))
      } catch (loadError: unknown) {
        setError(loadError instanceof Error ? loadError.message : 'Unable to load your courses.')
      } finally {
        if (active) setLoading(false)
      }
    }
    load()
    return () => { active = false }
  }, [])

  if (loading) return <div className="student-section"><div className="student-panel"><p>Loading your courses…</p></div></div>
  if (error) return <div className="student-section"><div className="student-panel student-error"><p>{error}</p></div></div>
  if (items.length === 0) return <div className="student-section"><div className="student-panel"><p className="student-empty-state">No courses found for your account yet. Browse the Courses page to explore available programs.</p><Link className="button button-primary" to="/courses">Browse courses</Link></div></div>

  return (
    <div className="student-section">
      <div className="student-panel">
        <div className="student-panel-header">
          <h3>My courses & learning materials</h3>
          <Link to="/courses">Browse all courses</Link>
        </div>
        <div className="student-card-grid">
          {items.map(item => {
            const course = firstRelation(item.courses)
            const schedule = firstRelation(item.course_schedules)
            const material = materials[item.id]
            const fileLabel = material?.type?.toLowerCase().includes('pdf') || material?.name?.toLowerCase().endsWith('.pdf')
              ? 'Download PDF'
              : material?.type?.toLowerCase().includes('word') || /\\.docx?$/i.test(material?.name || '')
                ? 'Download Word'
                : 'Download course file'
            return (
              <article key={item.id} className="student-course-card">
                <div className="student-course-header">
                  <div>
                    <span className="student-course-tag">Course</span>
                    <h4>{course?.title || 'Course'}</h4>
                  </div>
                  <span className={`student-status-badge status-${(item.status || 'PENDING').toLowerCase()}`}>{formatStatusLabel(item.status)}</span>
                </div>
                <p>{course?.description || 'No description available.'}</p>
                <ul>
                  <li><strong>Duration:</strong> {course?.duration || '—'}</li>
                  <li><strong>Schedule:</strong> {schedule?.starts_at ? formatDateTime(schedule.starts_at) : '—'}</li>
                  <li><strong>Location:</strong> {schedule?.location || '—'}</li>
                  <li><strong>Trainer:</strong> {schedule?.trainer || '—'}</li>
                </ul>
                <div className="student-card-actions">
                  <Link to={course?.slug ? `/courses/${course.slug}` : '/courses'}>View course</Link>
                  <Link to="/dashboard/schedule">View schedule</Link>
                  {['APPROVED','COMPLETED'].includes(String(item.status || '').toUpperCase()) ? <CourseLearningPanel enrollmentId={item.id} autoOpen={autoOpenEnrollmentId === item.id} /> : <p className="student-material-note">Your course lessons will unlock automatically after payment is confirmed and your enrollment is approved.</p>}
                  {material?.available && course?.slug && <button type="button" className="button button-primary" onClick={() => downloadMaterial(item.id, course.slug!, material.name)} disabled={downloading === item.id}>{downloading === item.id ? 'Preparing download…' : fileLabel}</button>}
                </div>
                {!material?.available && <p className="student-material-note">Course material has not been uploaded yet. Please check again later.</p>}
                {downloadErrors[item.id] && <p className="student-error" role="alert">{downloadErrors[item.id]}</p>}
              </article>
            )
          })}
        </div>
      </div>
    </div>
  )
}
function StudentEnrollments() {
  const [items, setItems] = useState<Array<{ id: string; status: string; created_at: string; updated_at: string; application_note?: string; courses?: { title?: string }[] | { title?: string }; course_schedules?: { location?: string }[] | { location?: string } }>>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    let active = true
    async function load() {
      try {
        if (!apiClient) throw new Error('The PHP API is unavailable.')
        const currentProfile = await getCurrentProfile()
        if (!currentProfile) throw new Error('Your profile is unavailable.')
        const { data, error: queryError } = await apiClient.from('enrollments').select('id,status,created_at,updated_at,application_note,courses(title),course_schedules(location)').eq('student_id', currentProfile.id).order('created_at', { ascending: false })
        if (!active) return
        if (queryError) throw queryError
        setItems(data ?? [])
      } catch (loadError: unknown) {
        setError(loadError instanceof Error ? loadError.message : 'Unable to load enrollments.')
      } finally {
        if (active) setLoading(false)
      }
    }
    load()
    return () => { active = false }
  }, [])

  if (loading) return <div className="student-section"><div className="student-panel"><p>Loading enrollments…</p></div></div>
  if (error) return <div className="student-section"><div className="student-panel student-error"><p>{error}</p></div></div>

  return (
    <div className="student-section">
      <div className="student-panel">
        <div className="student-panel-header">
          <h3>My enrollments</h3>
          <Link to="/dashboard/courses">My courses</Link>
        </div>

        {items.length === 0 ? (
          <p className="student-empty-state">No enrollments yet.</p>
        ) : (
          <div className="student-table-wrap">
            <table className="student-table">
              <thead>
                <tr><th>Course</th><th>Schedule</th><th>Application date</th><th>Status</th><th>Last updated</th></tr>
              </thead>
              <tbody>
                {items.map(item => {
                  const itemCourse = firstRelation(item.courses)
                  const itemSchedule = firstRelation(item.course_schedules)
                  return <tr key={item.id}>
                    <td>{itemCourse?.title || 'Course'}</td>
                    <td>{itemSchedule?.location || 'Pending schedule'}</td>
                    <td>{formatDate(item.created_at)}</td>
                    <td><span className={`student-status-badge status-${(item.status || 'PENDING').toLowerCase()}`}>{formatStatusLabel(item.status)}</span></td>
                    <td>{formatDate(item.updated_at)}</td>
                  </tr>
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  )
}

function StudentSchedule() {
  const [items, setItems] = useState<Array<{ id: string; status: string; course_schedules?: { starts_at?: string; ends_at?: string; location?: string; trainer?: string }[] | { starts_at?: string; ends_at?: string; location?: string; trainer?: string }; courses?: { title?: string }[] | { title?: string } }>>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    let active = true
    async function load() {
      try {
        if (!apiClient) throw new Error('The PHP API is unavailable.')
        const currentProfile = await getCurrentProfile()
        if (!currentProfile) throw new Error('Your profile is unavailable.')
        const { data, error: queryError } = await apiClient.from('enrollments').select('id,status,courses(title),course_schedules(starts_at,ends_at,location,trainer)').eq('student_id', currentProfile.id).in('status', ['APPROVED', 'COMPLETED', 'WAITLISTED']).order('created_at', { ascending: false })
        if (!active) return
        if (queryError) throw queryError
        setItems(data ?? [])
      } catch (loadError: unknown) {
        setError(loadError instanceof Error ? loadError.message : 'Unable to load your schedule.')
      } finally {
        if (active) setLoading(false)
      }
    }
    load()
    return () => { active = false }
  }, [])

  if (loading) return <div className="student-section"><div className="student-panel"><p>Loading schedule…</p></div></div>
  if (error) return <div className="student-section"><div className="student-panel student-error"><p>{error}</p></div></div>

  return (
    <div className="student-section">
      <div className="student-panel">
        <div className="student-panel-header">
          <h3>Training schedule</h3>
          <span className="student-pill">Approved</span>
        </div>

        {items.length === 0 ? (
          <p className="student-empty-state">No approved training schedule is available yet.</p>
        ) : (
          <div className="student-schedule-list">
            {items.map(item => {
              const schedule = firstRelation(item.course_schedules)
              const course = firstRelation(item.courses)
              return (
                <div key={item.id} className="student-schedule-item">
                  <div>
                    <span className="student-course-tag">{course?.title || 'Course'}</span>
                    <h4>{schedule?.starts_at ? formatDate(schedule.starts_at) : 'Schedule pending'}</h4>
                  </div>
                  <ul>
                    <li><strong>Start:</strong> {schedule?.starts_at ? formatDateTime(schedule.starts_at) : '—'}</li>
                    <li><strong>End:</strong> {schedule?.ends_at ? formatDateTime(schedule.ends_at) : '—'}</li>
                    <li><strong>Location:</strong> {schedule?.location || '—'}</li>
                    <li><strong>Trainer:</strong> {schedule?.trainer || '—'}</li>
                  </ul>
                </div>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}

function openCertificatePrintWindow(info: { student: string; course: string; number: string; code: string; date: string }, template: Record<string, unknown> = {}): void {
  const escapeHtml = (value: string) => String(value || '').replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[character] || character))
  const student = escapeHtml(info.student)
  const course = escapeHtml(info.course || 'Training course')
  const number = escapeHtml(info.number)
  const code = escapeHtml(info.code)
  const date = escapeHtml(formatDate(info.date))
  const templateText = (key: string, fallback: string) => escapeHtml(typeof template[key] === 'string' && String(template[key]).trim() ? String(template[key]) : fallback)
  const heading = templateText('heading', 'BASIC LIFE SUPPORT')
  const brandName = templateText('brandName', 'Carepath International Health Academy')
  const introText = templateText('introText', 'This is to certify that')
  const completionText = templateText('completionText', 'has successfully completed the required learning and skills assessments for')
  const footerText = templateText('footerText', 'Scan this QR code to view the certificate holder, course and issue date on our official verification page.')
  const directorName = templateText('directorName', '')
  const signatureTitle = templateText('signatureTitle', 'Director')
  const cityCountry = templateText('cityCountry', 'Kigali, Rwanda')
  const providerLabel = templateText('providerLabel', 'BLS Provider')
  const orientation = template.orientation === 'portrait' ? 'portrait' : 'landscape'
  const pageWidth = orientation === 'landscape' ? '297mm' : '210mm'
  const pageHeight = orientation === 'landscape' ? '210mm' : '297mm'
  const showQr = true
  const safeColor = (value: unknown, fallback: string) => typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value) ? value : fallback
  const primaryColor = safeColor(template.primaryColor, '#0879b9')
  const backgroundColor = safeColor(template.backgroundColor, '#ffffff')
  const requestedBackgroundImage = typeof template.backgroundImageUrl === 'string' ? template.backgroundImageUrl.trim() : ''
  const backgroundImageUrl = /^https?:\/\//i.test(requestedBackgroundImage) ? escapeHtml(requestedBackgroundImage) : ''
  const borderColor = safeColor(template.borderColor, primaryColor)
  const borderStyle = ['solid', 'double', 'dashed'].includes(String(template.borderStyle)) ? String(template.borderStyle) : 'double'
  const requestedLogo = typeof template.logoUrl === 'string' ? template.logoUrl.trim() : ''
  const logoUrl = /^https?:\/\//i.test(requestedLogo) ? escapeHtml(requestedLogo) : 'https://www.cpgiranezahealth.rw/cp-giraneza-health-logo.png'
  const verifyUrl = window.location.origin + '/verify-certificate?code=' + encodeURIComponent(info.code)
  const qrUrl = 'https://api.qrserver.com/v1/create-qr-code/?size=320x320&margin=2&data=' + encodeURIComponent(verifyUrl)
  const printWindow = window.open('', '_blank', 'width=1000,height=1200')
  if (!printWindow) throw new Error('Please allow pop-ups to download or print your certificate.')
  let html = '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>' + number + ' - Carepath International Health Academy Certificate</title><style>' +
    '@page{size:A4 ' + orientation + ';margin:0}*{box-sizing:border-box}html,body{margin:0;width:' + pageWidth + ';min-height:' + pageHeight + ';background:#fff;color:#172033;font-family:Arial,Helvetica,sans-serif;-webkit-print-color-adjust:exact;print-color-adjust:exact}' +
    '.sheet{position:relative;width:' + pageWidth + ';min-height:' + pageHeight + ';margin:0 auto;padding:8mm 13mm 10mm;overflow:hidden;background-color:' + backgroundColor + ';background-image:' + (backgroundImageUrl ? 'url("' + backgroundImageUrl + '")' : 'none') + ';background-size:cover;background-position:center;border:5px ' + borderStyle + ' ' + borderColor + '}.top{height:15mm;margin:-8mm -13mm 9mm;background:' + primaryColor + ';color:#fff;display:flex;align-items:center;justify-content:center;font-size:19pt;font-weight:800;letter-spacing:1.2px;text-align:center;padding:0 8mm}.head{display:flex;align-items:center;justify-content:space-between;min-height:43mm;gap:8mm}.provider{font-size:25pt;line-height:1.03;font-weight:800;color:' + primaryColor + ';white-space:pre-line}.brand{display:flex;align-items:center;gap:3mm;max-width:92mm}.brand img{width:30mm;height:25mm;object-fit:contain}.brand strong{display:block;color:' + primaryColor + ';font-size:14pt;line-height:1.15}.brand span{display:block;color:#258b55;font-size:8pt;margin-top:1.5mm}.number{text-align:right;font-size:8.5pt;color:#475569;margin:3mm 0 7mm}.number b{color:' + primaryColor + '}.intro{text-align:center;font-size:12pt;margin:0 0 3mm}.student{text-align:center;font-size:23pt;font-weight:800;color:#101827;margin:0 0 5mm;overflow-wrap:anywhere}.complete{text-align:center;font-size:11pt;line-height:1.55;margin:0 auto 3mm;max-width:165mm}.course{text-align:center;color:#07549a;font-size:17pt;font-weight:800;margin:0 auto 8mm;max-width:170mm}.details{display:grid;grid-template-columns:1fr 1fr;gap:7mm 14mm;margin:0 auto;width:88%;text-align:center}.detail b{display:block;color:#07549a;font-size:11pt;margin-bottom:2mm}.detail span{display:block;color:#374151;font-size:10pt;overflow-wrap:anywhere}.verification{display:flex;flex-direction:column;align-items:center;margin:9mm auto 0;text-align:center}.verification b{color:#07549a;font-size:11pt;margin-bottom:2mm}.verification img{width:38mm;height:38mm;object-fit:contain;margin:1mm auto}.verification span{font-size:8pt;color:#475569;overflow-wrap:anywhere;max-width:150mm}.verify-url{font-size:8pt;color:#07549a;margin-top:2mm;overflow-wrap:anywhere}.watermark{position:absolute;z-index:0;left:0;right:0;top:105mm;text-align:center;font-size:100pt;font-weight:900;color:rgba(8,121,185,.035);pointer-events:none}.sheet>*{position:relative;z-index:1}.top{z-index:2}.head{z-index:1}' +
    '@media screen{body{width:100%;min-height:100vh;background:#e9eef4;padding:12px}.sheet{box-shadow:0 8px 32px #10233b22}}@media print{html,body{width:' + pageWidth + ';height:' + pageHeight + '}.sheet{margin:0;box-shadow:none}}' +
    '</style></head><body><main class="sheet"><div class="watermark">✚</div><div class="top">' + heading + '</div>' +
    '<header class="head"><div class="provider">' + providerLabel + '</div><div class="brand"><img src="' + logoUrl + '" alt="Carepath International Health Academy logo"><div><strong>' + brandName + '</strong><span>' + cityCountry + '</span></div></div></header>' +
    '<div class="number">Certificate No. <b>' + number + '</b></div><p class="intro">' + introText + '</p><h1 class="student">' + student + '</h1><p class="complete">' + completionText + '</p><h2 class="course">' + course + '</h2>' +
    '<div class="details"><div class="detail"><b>Issue Date</b><span>' + date + '</span></div><div class="detail"><b>Academy</b><span>' + brandName + '</span></div><div class="detail"><b>Certificate Status</b><span>Issued</span></div><div class="detail"><b>Verification Code</b><span>' + code + '</span></div>' + (directorName ? '<div class="detail"><b>' + signatureTitle + '</b><span>' + directorName + '</span></div>' : '') + '</div>' +
    '<section class="verification">' + (showQr ? '<b>SCAN TO VERIFY CERTIFICATE</b><img src="' + qrUrl + '" alt="QR code linking to the official certificate verification page">' : '') + '<span>' + footerText + '</span><div class="verify-url">' + verifyUrl + '</div></section>' +
    '</main><script>window.addEventListener("load",function(){setTimeout(function(){window.focus();window.print()},900)})</script></body></html>'
  printWindow.document.open()
  printWindow.document.write(html)
  printWindow.document.close()
}

async function downloadCertificatePdf(info: { student: string; course: string; number: string; code: string; date: string }, template: Record<string, unknown> = {}): Promise<void> {
  const portrait = template.orientation === 'portrait'
  const width = portrait ? 2480 : 3508
  const height = portrait ? 3508 : 2480
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Your browser could not prepare the certificate PDF.')
  const color = (value: unknown, fallback: string) => typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value) ? value : fallback
  const primary = color(template.primaryColor, '#0879b9')
  const background = color(template.backgroundColor, '#ffffff')
  const border = color(template.borderColor, primary)
  const text = (key: string, fallback: string) => typeof template[key] === 'string' && String(template[key]).trim() ? String(template[key]).trim() : fallback
  const loadImage = async (url: string): Promise<HTMLImageElement | null> => {
    if (!/^https?:\/\//i.test(url)) return null
    return new Promise(resolve => { const image = new Image(); image.crossOrigin = 'anonymous'; image.onload = () => resolve(image); image.onerror = () => resolve(null); image.src = url })
  }
  const wrap = (value: string, x: number, y: number, maxWidth: number, lineHeight: number, maxLines: number) => {
    const lines: string[] = []
    let line = ''
    for (const word of value.trim().split(/\s+/).filter(Boolean)) {
      const candidate = line ? line + ' ' + word : word
      if (ctx.measureText(candidate).width > maxWidth && line) { lines.push(line); line = word } else line = candidate
    }
    if (line) lines.push(line)
    lines.slice(0, maxLines).forEach((lineText, index) => ctx.fillText(lineText, x, y + index * lineHeight, maxWidth))
    return Math.min(lines.length, maxLines) * lineHeight
  }

  ctx.fillStyle = background
  ctx.fillRect(0, 0, width, height)
  const margin = Math.round(width * 0.035)
  const left = margin + 80
  const right = width - margin - 80
  const qrSize = Math.round(Math.min(height * 0.205, width * (portrait ? 0.19 : 0.145)))
  const qrX = right - qrSize
  const qrY = Math.round(height * 0.57)
  const contentRight = qrX - 115
  const contentWidth = contentRight - left
  const center = left + contentWidth / 2

  ctx.strokeStyle = border
  ctx.lineWidth = 12
  ctx.strokeRect(margin, margin, width - margin * 2, height - margin * 2)
  if (template.borderStyle === 'double') { ctx.lineWidth = 4; ctx.strokeRect(margin + 24, margin + 24, width - (margin + 24) * 2, height - (margin + 24) * 2) }
  ctx.fillStyle = primary
  ctx.fillRect(left, margin + 34, width - margin * 2 - 160, 16)

  const brand = text('brandName', 'Carepath International Health Academy')
  const logo = await loadImage(text('logoUrl', 'https://www.cpgiranezahealth.rw/cp-giraneza-health-logo.png'))
  const headerY = margin + 160
  if (logo) {
    const scale = Math.min(contentWidth * 0.19 / logo.width, height * 0.105 / logo.height)
    ctx.drawImage(logo, left + 18, headerY - logo.height * scale / 2, logo.width * scale, logo.height * scale)
  }
  ctx.textAlign = 'left'
  ctx.fillStyle = '#334155'
  ctx.font = 'bold ' + Math.round(width * 0.012) + 'px Arial'
  ctx.fillText(brand, left + contentWidth * 0.22, headerY - 8, contentWidth * 0.70)
  ctx.fillStyle = '#64748b'
  ctx.font = Math.round(width * 0.008) + 'px Arial'
  ctx.fillText(text('cityCountry', 'Kigali, Rwanda'), left + contentWidth * 0.22, headerY + height * 0.027, contentWidth * 0.70)
  ctx.textAlign = 'right'
  ctx.fillStyle = '#475569'
  ctx.font = 'bold ' + Math.round(width * 0.008) + 'px Arial'
  ctx.fillText('CERTIFICATE NO. ' + info.number, right, headerY)

  let y = height * 0.255
  ctx.textAlign = 'center'
  ctx.fillStyle = primary
  ctx.font = 'bold ' + Math.round(width * 0.025) + 'px Arial'
  ctx.fillText(text('heading', 'CERTIFICATE OF COMPLETION'), center, y, contentWidth - 80)
  y += height * 0.085
  ctx.fillStyle = '#475569'
  ctx.font = Math.round(width * 0.012) + 'px Arial'
  ctx.fillText(text('introText', 'This is to certify that'), center, y, contentWidth - 80)
  y += height * 0.075
  ctx.fillStyle = '#111827'
  ctx.font = 'bold ' + Math.round(width * 0.037) + 'px Arial'
  wrap(info.student, center, y, contentWidth - 100, height * 0.052, 2)
  y += height * 0.105
  ctx.fillStyle = '#475569'
  ctx.font = Math.round(width * 0.011) + 'px Arial'
  y += wrap(text('completionText', 'has successfully completed the required learning and skills assessments for'), center, y, contentWidth - 120, height * 0.027, 3) + height * 0.035
  ctx.fillStyle = primary
  ctx.font = 'bold ' + Math.round(width * 0.025) + 'px Arial'
  wrap(info.course, center, y, contentWidth - 100, height * 0.04, 2)

  const detailsY = height * 0.70
  ctx.strokeStyle = '#dbe4ec'
  ctx.lineWidth = 3
  ctx.beginPath(); ctx.moveTo(left + 70, detailsY - 52); ctx.lineTo(contentRight - 70, detailsY - 52); ctx.stroke()
  ctx.textAlign = 'left'
  ctx.fillStyle = '#64748b'
  ctx.font = 'bold ' + Math.round(width * 0.008) + 'px Arial'
  ctx.fillText('DATE OF ISSUE', left + 110, detailsY)
  ctx.fillText('STATUS', center + 100, detailsY)
  ctx.fillStyle = '#1f2937'
  ctx.font = Math.round(width * 0.010) + 'px Arial'
  ctx.fillText(formatDate(info.date), left + 110, detailsY + height * 0.035)
  ctx.fillText('VALID', center + 100, detailsY + height * 0.035)

  const signatureY = height - margin - height * 0.105
  ctx.strokeStyle = '#64748b'
  ctx.lineWidth = 2
  ctx.beginPath(); ctx.moveTo(left + 110, signatureY - 45); ctx.lineTo(left + contentWidth * 0.40, signatureY - 45); ctx.stroke()
  if (text('directorName', '')) {
    ctx.fillStyle = '#1f2937'; ctx.font = 'bold ' + Math.round(width * 0.010) + 'px Arial'; ctx.fillText(text('directorName', ''), left + 110, signatureY)
    ctx.fillStyle = '#64748b'; ctx.font = Math.round(width * 0.008) + 'px Arial'; ctx.fillText(text('signatureTitle', 'Director'), left + 110, signatureY + height * 0.027)
  }

  const qrUrl = 'https://api.qrserver.com/v1/create-qr-code/?size=600x600&margin=2&data=' + encodeURIComponent(window.location.origin + '/verify-certificate?code=' + info.code)
  const qrResponse = await fetch(qrUrl, { mode: 'cors' })
  if (!qrResponse.ok) throw new Error('The certificate QR code could not be generated. Please try again.')
  const qrImage = await createImageBitmap(await qrResponse.blob())
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(qrX - 34, qrY - 34, qrSize + 68, qrSize + 118)
  ctx.strokeStyle = '#dbe4ec'; ctx.lineWidth = 3; ctx.strokeRect(qrX - 34, qrY - 34, qrSize + 68, qrSize + 118)
  ctx.drawImage(qrImage, qrX, qrY, qrSize, qrSize)
  ctx.textAlign = 'center'; ctx.fillStyle = primary; ctx.font = 'bold ' + Math.round(width * 0.0075) + 'px Arial'
  ctx.fillText('SCAN TO VERIFY', qrX + qrSize / 2, qrY + qrSize + 55, qrSize + 30)
  qrImage.close()

  const jpegBlob = await new Promise<Blob>((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('Could not render the certificate PDF.')), 'image/jpeg', 0.96))
  const jpeg = new Uint8Array(await jpegBlob.arrayBuffer())
  const encoder = new TextEncoder(), chunks: Uint8Array[] = [], offsets = [0]
  let length = 0
  const append = (part: Uint8Array) => { chunks.push(part); length += part.length }
  const addObject = (id: number, body: string, stream?: Uint8Array) => {
    offsets[id] = length; append(encoder.encode(id + ' 0 obj\n' + body + (stream ? '\nstream\n' : '')))
    if (stream) append(stream)
    append(encoder.encode((stream ? '\nendstream\n' : '') + 'endobj\n'))
  }
  append(encoder.encode('%PDF-1.4\n'))
  addObject(1, '<< /Type /Catalog /Pages 2 0 R >>')
  addObject(2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>')
  const pageW = portrait ? 595.28 : 841.89, pageH = portrait ? 841.89 : 595.28
  addObject(3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ' + pageW + ' ' + pageH + '] /Resources << /XObject << /Im0 5 0 R >> >> /Contents 4 0 R >>')
  const stream = encoder.encode('q\n' + pageW + ' 0 0 ' + pageH + ' 0 0 cm\n/Im0 Do\nQ\n')
  addObject(4, '<< /Length ' + stream.length + ' >>', stream)
  addObject(5, '<< /Type /XObject /Subtype /Image /Width ' + width + ' /Height ' + height + ' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ' + jpeg.length + ' >>', jpeg)
  const xref = length
  let xrefText = 'xref\n0 6\n0000000000 65535 f \n'
  for (let id = 1; id <= 5; id++) xrefText += String(offsets[id]).padStart(10, '0') + ' 00000 n \n'
  append(encoder.encode(xrefText + 'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF'))
  const pdfBytes = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0))
  let offset = 0
  for (const chunk of chunks) { pdfBytes.set(chunk, offset); offset += chunk.length }
  const objectUrl = URL.createObjectURL(new Blob([pdfBytes], { type: 'application/pdf' }))
  const link = document.createElement('a')
  link.href = objectUrl
  link.download = 'Carepath_Certificate_' + info.number.replace(/[^A-Za-z0-9_-]/g, '_') + '.pdf'
  document.body.appendChild(link); link.click(); link.remove()
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 60000)
}
async function downloadIssuedCertificate(code: string): Promise<void> {
  if (!apiClient) throw new Error('Certificate service is unavailable.')
  const { data, error } = await apiClient.rpc('verify_certificate', { p_code: code })
  if (error) throw error
  const certificate = (data as { certificate_number?: string; verification_code?: string; holder_name?: string; course_title?: string; issue_date?: string; status?: string; template_config?: Record<string, unknown> }[] | null)?.[0]
  if (!certificate || String(certificate.status).toUpperCase() !== 'VALID') throw new Error('Your certificate could not be verified yet. Open Certificates and try again.')
  await downloadCertificatePdf({
    student: certificate.holder_name || 'Certificate holder',
    course: certificate.course_title || 'Training course',
    number: certificate.certificate_number || '',
    code: certificate.verification_code || code,
    date: certificate.issue_date || '',
  }, certificate.template_config || {})
}

function StudentCertificates() {
  type CertificateRow = { id: string; course_id?: string; certificate_number: string; issue_date: string; status: string; verification_code: string; file_path?: string; file_name?: string; courses?: { title?: string }[] | { title?: string } }
  type EnrollmentRow = { id: string; course_id: string; status: string; courses?: { title?: string }[] | { title?: string }; course_schedules?: { ends_at?: string }[] | { ends_at?: string } }
  const [items, setItems] = useState<CertificateRow[]>([])
  const [enrollments, setEnrollments] = useState<EnrollmentRow[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [downloading, setDownloading] = useState('')

  const downloadCertificate = async (item: CertificateRow) => {
    try {
      setDownloading(item.id)
      const profile = await getCurrentProfile()
      let template: Record<string, unknown> = {}
      if (apiClient) {
        const { data: sessionData } = await apiClient.auth.getSession()
        if (sessionData.session?.access_token) {
          const response = await fetch(`/api/certificate-template?certificate_id=${encodeURIComponent(item.id)}`, { headers: { Authorization: `Bearer ${sessionData.session.access_token}` } })
          if (response.ok) {
            const payload = await response.json() as { data?: Record<string, unknown> }
            template = payload.data ?? {}
          }
        }
      }
      await downloadCertificatePdf({ student: profile?.full_name || 'Student', course: firstRelation(item.courses)?.title || 'Training course', number: item.certificate_number, code: item.verification_code, date: item.issue_date }, template)
    } catch (downloadError: unknown) {
      setError(downloadError instanceof Error ? downloadError.message : 'Certificate download failed.')
    } finally { setDownloading('') }
  }

  useEffect(() => {
    let active = true
    async function load() {
      try {
        if (!apiClient) throw new Error('The application API is unavailable.')
        const currentProfile = await getCurrentProfile()
        if (!currentProfile) throw new Error('Your profile is unavailable.')
        // Eligible certificates are issued automatically by the server. No separate admin approval is required.
        const { error: issuanceError } = await apiClient.rpc('issue_eligible_certificates')
        if (issuanceError) throw issuanceError
        const { data: studentRecord, error: studentError } = await apiClient
          .from('health').select('id').eq('email', currentProfile.email)
          .order('id', { ascending: true }).limit(1).maybeSingle()
        if (studentError) throw studentError
        if (!studentRecord?.id) {
          if (active) { setItems([]); setEnrollments([]) }
          return
        }
        const [certificateResult, enrollmentResult] = await Promise.all([
          apiClient.from('certificates')
            .select('id,course_id,certificate_number,issue_date,status,verification_code,file_path,file_name,courses(title)')
            .eq('student_id', studentRecord.id).order('issue_date', { ascending: false }),
          apiClient.from('enrollments')
            .select('id,course_id,status,courses(title),course_schedules(ends_at)')
            .eq('student_id', studentRecord.id).order('created_at', { ascending: false }),
        ])
        if (certificateResult.error) throw certificateResult.error
        if (enrollmentResult.error) throw enrollmentResult.error
        if (!active) return
        setItems((certificateResult.data ?? []) as CertificateRow[])
        setEnrollments((enrollmentResult.data ?? []) as EnrollmentRow[])
      } catch (loadError: unknown) {
        if (active) setError(loadError instanceof Error ? loadError.message : 'Unable to load certificates.')
      } finally {
        if (active) setLoading(false)
      }
    }
    load()
    return () => { active = false }
  }, [])

  if (loading) return <div className="student-section"><div className="student-panel"><p>Loading certificates…</p></div></div>
  if (error) return <div className="student-section"><div className="student-panel student-error"><p>{error}</p><button type="button" className="button button-light" onClick={() => window.location.reload()}>Try again</button></div></div>

  const issuedCourseIds = new Set(items.map(item => String(item.course_id ?? '')))
  const pendingCourses = enrollments.filter(item => !issuedCourseIds.has(String(item.course_id)))
  const isCompleted = (status: string) => status.trim().toUpperCase() === 'COMPLETED'

  return (
    <div className="student-section">
      <div className="student-panel">
        <div className="student-panel-header">
          <h3>Certificates</h3>
          <Link to="/verify-certificate">Verify certificate</Link>
        </div>
        <p className="student-empty-state">Certificates are issued automatically when your course is marked COMPLETED and your student account is active and verified. You do not need to wait for a separate certificate approval from an administrator.</p>
        {items.length === 0 && pendingCourses.length === 0 ? (
          <p className="student-empty-state">No course enrollments were found for your account yet.</p>
        ) : (
          <div className="student-card-grid">
            {items.map(item => {
              const course = firstRelation(item.courses)
              return <article key={item.id} className="student-certificate-card">
                <div className="student-course-header">
                  <div><span className="student-course-tag">Certificate</span><h4>{course?.title || 'Course certificate'}</h4></div>
                  <span className={`student-status-badge status-${(item.status || 'VALID').toLowerCase()}`}>{formatStatusLabel(item.status)}</span>
                </div>
                <ul>
                  <li><strong>Number:</strong> {item.certificate_number}</li>
                  <li><strong>Issue date:</strong> {formatDate(item.issue_date)}</li>
                  <li><strong>Verification code:</strong> {item.verification_code}</li>
                </ul>
                <div className="student-card-actions">
                  <Link to="/verify-certificate">Verify certificate</Link>
                  <button type="button" className="button button-light" onClick={() => downloadCertificate(item)} disabled={downloading === item.id}>{downloading === item.id ? 'Preparing…' : 'Download certificate PDF'}</button>
                </div>
              </article>
            })}
            {pendingCourses.map(item => {
              const course = firstRelation(item.courses)
              const completed = isCompleted(item.status || '')
              return <article key={`pending-${item.id}`} className="student-certificate-card">
                <div className="student-course-header">
                  <div><span className="student-course-tag">Course certificate</span><h4>{course?.title || 'Training course'}</h4></div>
                  <span className={`student-status-badge status-${completed ? 'pending' : 'in-progress'}`}>{completed ? 'Preparing certificate' : formatStatusLabel(item.status)}</span>
                </div>
                <p>{completed ? 'Your course is marked completed. If your account is active and verified, the certificate will be generated automatically. Refresh this page in a moment.' : 'Complete this course first. The Download Certificate button will become available automatically after completion.'}</p>
                <div className="student-card-actions">
                  <button type="button" className="button button-light" disabled>{completed ? 'Certificate being prepared' : 'Available after completion'}</button>
                </div>
              </article>
            })}
          </div>
        )}
      </div>
    </div>
  )
}

function StudentNotifications() {
  const [items, setItems] = useState<Array<{ id: string; title: string; message: string; type: string; read_at?: string; created_at: string }>>([])
  const [loading, setLoading] = useState(true)

  const refresh = async () => {
    if (!apiClient) return
    const currentProfile = await getCurrentProfile()
    if (!currentProfile) return
    const { data, error } = await apiClient.from('notifications').select('*').eq('user_id', currentProfile.id).order('created_at', { ascending: false })
    if (!error) setItems(data ?? [])
  }

  useEffect(() => {
    let active = true
    async function load() {
      try {
        await refresh()
      } finally {
        if (active) setLoading(false)
      }
    }
    load()
    return () => { active = false }
  }, [])

  const markRead = async (id: string) => {
    if (!apiClient) return
    await apiClient.from('notifications').update({ read_at: new Date().toISOString() }).eq('id', id)
    await refresh()
  }

  const markAllRead = async () => {
    if (!apiClient) return
    const currentProfile = await getCurrentProfile()
    if (!currentProfile) return
    await apiClient.from('notifications').update({ read_at: new Date().toISOString() }).eq('user_id', currentProfile.id).is('read_at', null)
    await refresh()
  }

  if (loading) return <div className="student-section"><div className="student-panel"><p>Loading notifications…</p></div></div>

  return (
    <div className="student-section">
      <div className="student-panel">
        <div className="student-panel-header">
          <h3>Notifications</h3>
          <button className="button button-light" type="button" onClick={markAllRead}>Mark all as read</button>
        </div>

        {items.length === 0 ? (
          <p className="student-empty-state">No notifications yet.</p>
        ) : (
          <div className="student-notification-feed">
            {items.map(item => (
              <div key={item.id} className={`student-notification-item ${item.read_at ? 'read' : 'unread'}`}>
                <div>
                  <strong>{item.title}</strong>
                  <p>{item.message}</p>
                  <small>{item.type} · {formatDateTime(item.created_at)}</small>
                </div>
                {!item.read_at && <button type="button" className="button button-light" onClick={() => markRead(item.id)}>Mark read</button>}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

function StudentSettings() {
  const [profile, setProfile] = useState<Profile | null>(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [notificationsEnabled, setNotificationsEnabled] = useState(true)

  useEffect(() => {
    let active = true
    async function load() {
      try {
        const currentProfile = await getCurrentProfile()
        if (!active) return
        setProfile(currentProfile)
      } catch (loadError: unknown) {
        setError(loadError instanceof Error ? loadError.message : 'Unable to load settings.')
      } finally {
        if (active) setLoading(false)
      }
    }
    load()
    return () => { active = false }
  }, [])

  const handlePasswordUpdate = async (event: React.FormEvent) => {
    event.preventDefault()
    if (!apiClient) return
    if (newPassword.length < 8) {
      setError('Password must be at least 8 characters long.')
      return
    }
    if (newPassword !== confirmPassword) {
      setError('Passwords do not match.')
      return
    }
    setSaving(true)
    setError('')
    setSuccess('')
    try {
      const { error: updateError } = await apiClient.auth.updateUser({ password: newPassword })
      if (updateError) throw updateError
      setSuccess('Password updated securely.')
      setNewPassword('')
      setConfirmPassword('')
    } catch (saveError: unknown) {
      setError(saveError instanceof Error ? saveError.message : 'Unable to update your password.')
    } finally {
      setSaving(false)
    }
  }

  if (loading) return <div className="student-section"><div className="student-panel"><p>Loading settings…</p></div></div>

  return (
    <div className="student-section">
      <div className="student-panel">
        <div className="student-panel-header">
          <h3>Settings</h3>
          <span className="student-pill">Profile</span>
        </div>

        <div className="student-settings-grid">
          <div className="student-settings-card">
            <h4>Profile preferences</h4>
            <p><strong>Name:</strong> {profile?.full_name || '—'}</p>
            <p><strong>Email:</strong> {profile?.email || '—'}</p>
            <p><strong>Role:</strong> {profile?.role || 'STUDENT'}</p>
            <p><strong>Joined:</strong> {formatDate(profile?.created_at)}</p>
          </div>

          <div className="student-settings-card">
            <h4>Notification preferences</h4>
            <label className="student-toggle-row">
              <input type="checkbox" checked={notificationsEnabled} onChange={() => setNotificationsEnabled(value => !value)} />
              <span>Enable account notifications</span>
            </label>
            <p className="student-settings-note">Notifications are managed through your student account and admin updates.</p>
          </div>
        </div>

        <form className="student-form" onSubmit={handlePasswordUpdate}>
          <div className="student-panel-header"><h4>Security</h4></div>
          <div className="student-form-grid">
            <label><span>New password</span><PasswordField value={newPassword} onChange={setNewPassword} placeholder="At least 8 characters" label="New password" autoComplete="new-password" /></label>
            <label><span>Confirm password</span><PasswordField value={confirmPassword} onChange={setConfirmPassword} placeholder="Confirm password" label="Confirm password" autoComplete="new-password" /></label>
          </div>
          {error && <div className="student-alert error">{error}</div>}
          {success && <div className="student-alert success">{success}</div>}
          <button className="button button-primary" type="submit" disabled={saving}>{saving ? 'Updating…' : 'Update password'}</button>
        </form>
      </div>
    </div>
  )
}
function SimpleForm({ fields, button, onSubmit, selectFields = {} }: { fields: string[]; button: string; onSubmit: (data: FormData) => Promise<void> | void; selectFields?: Record<string, { placeholder: string; options: string[] }> }) {
  const [error, setError] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const form = event.currentTarget
    setError('')
    setSubmitting(true)
    try { await onSubmit(new FormData(form)); form.reset() }
    catch (submissionError: unknown) {
      const message = submissionError instanceof Error
        ? submissionError.message
        : typeof submissionError === 'object' && submissionError !== null && 'message' in submissionError && typeof submissionError.message === 'string'
          ? submissionError.message
          : 'Unable to submit this form.'
      setError(message)
    }
    finally { setSubmitting(false) }
  }
  return <form onSubmit={submit}>{fields.map((field, i) => <label key={field}>{field}{i === 0 || i === 1 ? <span className="required">*</span> : null}{selectFields[field] ? <select name={field} required={i < 2} defaultValue=""><option value="" disabled>{selectFields[field].placeholder}</option>{selectFields[field].options.map(option => <option key={option} value={option}>{option}</option>)}</select> : field.toLowerCase().includes('message') || field.toLowerCase().includes('idea') || field.toLowerCase().includes('help') || field.toLowerCase().includes('cover') ? <textarea name={field} required={i < 2} placeholder={field} rows={4} /> : <input name={field} required={i < 2} type={field.toLowerCase().includes('email') ? 'email' : field.toLowerCase().includes('date') ? 'date' : field.toLowerCase().includes('password') ? 'password' : 'text'} placeholder={field} />}</label>)}{error && <p className="error-text">{error}</p>}<button className="button button-primary" type="submit" disabled={submitting}>{submitting ? 'Sending…' : button} <ArrowRight size={16} /></button></form>
}
function CTA() { return <section className="cta"><div className="container cta-inner"><div><div className="eyebrow">Your next step</div><h2>Make room for better care.</h2><p>Explore a program, ask a question or tell us how we can support your work.</p></div><Link className="button button-light" to="/contact">Talk to our team <ArrowRight size={16} /></Link></div></section> }
function EmptyState({ text }: { text: string }) { return <div className="empty-state"><Search size={24} /><p>{text}</p></div> }
function NotFound() { return <PageIntro eyebrow="404" title="This page has moved." text="The link you followed does not point to an available page. Let’s get you back to something useful." /> }
function Footer() { const footer = useSiteContent('content.footer', FOOTER_DEFAULTS); const brand = useSiteContent('brand', BRAND_DEFAULTS); return <footer><div className="container footer-grid"><div className="footer-brand"><Link to="/" className="brand">{brand.logoUrl ? <img className="brand-logo-img" src={brand.logoUrl} alt="Carepath International Health Academy" /> : <span className="brand-mark"><HeartPulse size={21} /></span>}<span>Carepath International Health Academy</span></Link><p>{footer.description}</p></div><div><h4>Explore</h4><Link to="/courses">Programs</Link><Link to="/home-care">Home care</Link><Link to="/careers">Careers</Link><Link to="/news">News</Link></div><div><h4>Support</h4><Link to="/contact">Contact</Link><Link to="/faq">FAQ</Link><Link to="/partnership">Partnerships</Link><Link to="/verify-certificate">Verify certificate</Link></div><div><h4>Connect</h4><span>{footer.location}</span><a href={`mailto:${footer.email}`}>{footer.email}</a><span>{footer.website}</span><span>{footer.hours}</span></div></div><div className="container footer-bottom"><span>{footer.copyright}</span><span>{footer.legal}</span></div></footer> }
