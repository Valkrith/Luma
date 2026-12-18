/*
 * LUMA v0.0.2 — Liquid Glass interaction layer.
 *
 * Pure add-on: attaches delegated listeners to `document`, so it keeps
 * working no matter how many times the app's own render functions replace
 * `#app`'s innerHTML. It never reaches into app state — only DOM + CSS vars.
 */

const GLARE_SELECTOR =
  '.btn, .rail-status-btn, .card, .hero-card, .quick-card, .preset-card, .onboarding-card, .nav-item, .live-chip, .palette-trigger'

const RIPPLE_SELECTOR = '.btn, .win-btn, .nav-item, .quick-card, .preset-card, .rail-status-btn, .link-btn'

let rafPending = false
let lastPointer: { x: number; y: number; el: HTMLElement } | null = null

function applyGlare(): void {
  rafPending = false
  if (!lastPointer) return
  const { x, y, el } = lastPointer
  const rect = el.getBoundingClientRect()
  if (rect.width === 0 || rect.height === 0) return
  const mx = ((x - rect.left) / rect.width) * 100
  const my = ((y - rect.top) / rect.height) * 100
  el.style.setProperty('--mx', `${mx}%`)
  el.style.setProperty('--my', `${my}%`)
}

function onPointerMove(e: PointerEvent): void {
  const target = e.target as HTMLElement | null
  const match = target?.closest<HTMLElement>(GLARE_SELECTOR)
  if (!match) return
  lastPointer = { x: e.clientX, y: e.clientY, el: match }
  if (!rafPending) {
    rafPending = true
    requestAnimationFrame(applyGlare)
  }
}

function spawnRipple(host: HTMLElement, x: number, y: number): void {
  const rect = host.getBoundingClientRect()
  const size = Math.max(rect.width, rect.height) * 1.4
  const span = document.createElement('span')
  span.className = 'lg-ripple'
  span.style.width = `${size}px`
  span.style.height = `${size}px`
  span.style.left = `${x - rect.left}px`
  span.style.top = `${y - rect.top}px`
  const computed = getComputedStyle(host)
  if (computed.position === 'static') host.style.position = 'relative'
  host.appendChild(span)
  span.addEventListener('animationend', () => span.remove(), { once: true })
  window.setTimeout(() => span.remove(), 900)
}

function onPointerDown(e: PointerEvent): void {
  const target = e.target as HTMLElement | null
  const host = target?.closest<HTMLElement>(RIPPLE_SELECTOR)
  if (!host || host.hasAttribute('disabled')) return
  spawnRipple(host, e.clientX, e.clientY)
}

/* ---- Gliding lens behind the active nav item ------------------------------ */

let lastLensTop = -1
let lastLensHeight = -1

function tickLens(): void {
  const nav = document.querySelector<HTMLElement>('.rail-nav')
  if (nav) {
    let lens = nav.querySelector<HTMLElement>('.nav-lens')
    if (!lens) {
      lens = document.createElement('div')
      lens.className = 'nav-lens'
      nav.prepend(lens)
    }
    const active = nav.querySelector<HTMLElement>('.nav-item[aria-selected="true"]')
    if (active) {
      const top = active.offsetTop
      const height = active.offsetHeight
      if (top !== lastLensTop || height !== lastLensHeight) {
        lens.style.transform = `translateY(${top}px)`
        lens.style.height = `${height}px`
        lastLensTop = top
        lastLensHeight = height
      }
      lens.classList.add('is-live')
    } else {
      lens.classList.remove('is-live')
    }
  }
  requestAnimationFrame(tickLens)
}

/* ---- Decorative aurora backdrop, mounted once outside #app --------------- */

function ensureAurora(): void {
  if (document.querySelector('.lg-aurora')) return
  const aurora = document.createElement('div')
  aurora.className = 'lg-aurora'
  aurora.setAttribute('aria-hidden', 'true')
  aurora.innerHTML = '<span></span><span></span><span></span><span></span>'
  document.body.prepend(aurora)
}

export function initLiquidGlass(): void {
  ensureAurora()
  document.addEventListener('pointermove', onPointerMove, { passive: true })
  document.addEventListener('pointerdown', onPointerDown, { passive: true })
  requestAnimationFrame(tickLens)
}
