import { friendlyDescriptions, launchFields } from './controls'
import {
  applySmartPlan, buildSmartPlan, dismissSmartPlan, setSmartGoal, undoSmartPlan, type SmartGoal,
} from './pages/settings/smart-tuner'
import { clearSmartDismissal } from './pages/settings/smart-tuner'
import { state } from './state'
import { views } from './views'

let tooltipEl: HTMLDivElement | null = null

function ensureTooltip(): HTMLDivElement {
  if (tooltipEl) return tooltipEl
  const el = document.createElement('div')
  el.id = 'luma-tooltip'
  el.setAttribute('role', 'tooltip')
  document.body.appendChild(el)
  tooltipEl = el
  return el
}

function getTooltipForRow(row: HTMLElement): { title: string; body: string } | null {
  const key = row.dataset.rowKey ?? row.dataset.pathRow ?? ''
  const title = row.querySelector<HTMLElement>('.setting-label')?.textContent?.trim() || key
  let body = row.dataset.tooltip?.trim() || ''

  if (!body) {
    const descEl = row.querySelector<HTMLElement>('.setting-desc')
    if (descEl?.textContent?.trim()) body = descEl.textContent.trim()
  }
  if (!body && key) {
    if (friendlyDescriptions[key]) body = friendlyDescriptions[key]
    else {
      const lf = launchFields.find(f => f.key === key)
      if (lf?.description) body = lf.description
      else {
        const def = state.definitions.get(key)
        if (def?.description) body = def.description
      }
    }
  }
  if (!body) return null
  return { title, body }
}

function positionTooltip(tip: HTMLDivElement, x: number, y: number): void {
  const pad = 14
  const rect = tip.getBoundingClientRect()
  let left = x + pad
  let top = y + pad
  if (left + rect.width > window.innerWidth - 10) left = Math.max(10, x - rect.width - pad)
  if (top + rect.height > window.innerHeight - 10) top = Math.max(10, y - rect.height - pad)
  tip.style.left = `${left}px`
  tip.style.top = `${top}px`
}

function mountCreditsBadge(): void {
  const mount = () => {
    const rail = document.querySelector('.rail')
    if (!rail || rail.querySelector('.luma-credits-badge')) return
    const badge = document.createElement('div')
    badge.className = 'luma-credits-badge'
    badge.innerHTML = '<b>Luma</b> · Made by <b>Jokey</b><br>forked by vodka <b>_skuza_</b>'
    rail.appendChild(badge)
  }
  mount()
  const observer = new MutationObserver(mount)
  observer.observe(document.body, { childList: true, subtree: true })
}

export function initLumaUi(): void {
  let activeRow: HTMLElement | null = null

  document.addEventListener('pointerover', (e) => {
    const target = e.target as HTMLElement | null
    const row = target?.closest<HTMLElement>('.setting-row')
    if (!row) {
      if (activeRow) {
        activeRow = null
        ensureTooltip().classList.remove('is-visible')
      }
      return
    }
    if (row === activeRow) return
    const info = getTooltipForRow(row)
    const tip = ensureTooltip()
    if (!info) {
      activeRow = null
      tip.classList.remove('is-visible')
      return
    }
    activeRow = row
    tip.innerHTML = ''
    const strong = document.createElement('strong')
    strong.textContent = info.title
    const span = document.createElement('span')
    span.textContent = info.body
    tip.append(strong, span)
    tip.classList.add('is-visible')
    positionTooltip(tip, e.clientX, e.clientY)
  })

  document.addEventListener('pointermove', (e) => {
    if (!activeRow || !tooltipEl?.classList.contains('is-visible')) return
    positionTooltip(tooltipEl, e.clientX, e.clientY)
  })

  document.addEventListener('pointerout', (e) => {
    if (!activeRow) return
    const related = e.relatedTarget as HTMLElement | null
    if (related && activeRow.contains(related)) return
    activeRow = null
    tooltipEl?.classList.remove('is-visible')
  })

  document.addEventListener('click', (e) => {
    const target = e.target as HTMLElement | null
    const goalBtn = target?.closest<HTMLButtonElement>('[data-smart-goal]')
    if (goalBtn) {
      setSmartGoal(goalBtn.dataset.smartGoal as SmartGoal)
      views.refreshSettingsViewPreservingFocus()
      return
    }
    const actionBtn = target?.closest<HTMLButtonElement>('[data-action]')
    const action = actionBtn?.dataset.action
    if (action === 'smart-apply') {
      const plan = buildSmartPlan(state.hardware)
      applySmartPlan(plan)
      views.refreshSettingsViewPreservingFocus()
    } else if (action === 'smart-dismiss') {
      dismissSmartPlan()
      views.refreshSettingsViewPreservingFocus()
    } else if (action === 'smart-rescan') {
      clearSmartDismissal()
      views.refreshSettingsViewPreservingFocus()
    } else if (action === 'smart-undo') {
      undoSmartPlan()
      views.refreshSettingsViewPreservingFocus()
    }
  })

  document.addEventListener('change', (e) => {
    const input = e.target as HTMLInputElement | null
    if (!input || input.id !== 'launcher-autoUpdate') return
    state.config.autoUpdate = input.checked
    import('./persistence').then(({ saveConfig }) => {
      void saveConfig(input.checked ? 'Auto-updater: On' : 'Auto-updater: Off').catch(() => undefined)
    })
  })

  mountCreditsBadge()
}
