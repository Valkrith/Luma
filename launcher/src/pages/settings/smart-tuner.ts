import { icons, launchFields } from '../../controls'
import { setNotice } from '../../feedback'
import { t } from '../../i18n'
import { flushSettingWrites, saveConfig } from '../../persistence'
import { settingValue, tx } from '../../render'
import { state } from '../../state'
import type { Hardware, LaunchOptions, Values } from '../../types'
import { esc } from '../../ui'

export type SmartGoal = 'balanced' | 'steady' | 'performance' | 'vram_safe'

export interface SmartChange {
  key: string
  label: string
  target: 'launch' | 'setting'
  from: string
  to: string
  rawValue: string | number | boolean
  reason: string
}

export interface SmartPlan {
  goal: SmartGoal
  score: number
  tier: string
  bottleneck: string
  vramGb: number
  usableVramGb: number
  isNvidia: boolean
  isBlackwell: boolean
  isHybridOrManyCore: boolean
  changes: SmartChange[]
  summary: string
}

let activeGoal: SmartGoal = 'balanced'
let dismissedPlan = false
let lastUndo: { launch: Partial<LaunchOptions>; settings: Values } | null = null

export function setSmartGoal(goal: SmartGoal): void {
  activeGoal = goal
  dismissedPlan = false
}

export function clearSmartDismissal(): void {
  dismissedPlan = false
}

export function dismissSmartPlan(): void {
  dismissedPlan = true
}

function formatVal(v: unknown): string {
  if (v === true) return 'On'
  if (v === false) return 'Off'
  if (v === undefined || v === null || v === '') return 'Default'
  return String(v)
}

function labelFor(key: string): string {
  const lf = launchFields.find(f => f.key === key)
  if (lf) return lf.label
  const def = state.definitions.get(key)
  if (def) return def.label
  const fallback: Record<string, string> = {
    upscaler: 'Upscaler',
    upscaler_mode: 'Upscaler Mode',
    frame_generator: 'Frame Generator',
    frame_generation: 'Frame Generation',
    ray_reconstruction: 'Ray Reconstruction',
    neural_rendering: 'Neural Rendering (DLSS 5)',
    reflex: 'NVIDIA Reflex',
    frame_rate: 'Frame Rate Cap',
  }
  return fallback[key] ?? key
}

export function buildSmartPlan(hw: Hardware | undefined, goal: SmartGoal = activeGoal): SmartPlan {
  const vramGb = hw?.vramBytes ? hw.vramBytes / 2 ** 30 : 8
  const usableVramGb = Math.round(vramGb * 0.88 * 100) / 100
  const arch = hw?.arch ?? 'unknown'
  const isNvidia = hw?.vendorId === 0x10de || ['turing', 'ampere', 'ada', 'blackwell'].includes(arch)
  const isBlackwell = arch === 'blackwell' || /rtx\s*50\d\d/i.test(hw?.gpu ?? '')
  const cores = hw?.logicalCores ?? 8
  const isHybridOrManyCore = cores >= 16
  const lowVram = vramGb <= 8.6
  const highVram = vramGb >= 11.5

  let tier = 'Mid-Range'
  if (vramGb >= 15.5) tier = 'Enthusiast'
  else if (vramGb >= 11.5) tier = 'High-End'
  else if (isBlackwell || arch === 'ada') tier = 'Modern 8 GB Class'
  else if (lowVram) tier = '8 GB Tight VRAM'

  const bottleneck = lowVram
    ? `VRAM-bound (${vramGb.toFixed(1)} GB physical ≈ ${usableVramGb.toFixed(2)} GB usable)`
    : cores <= 8
      ? `CPU-bound (${cores} logical threads)`
      : 'Well-balanced CPU & VRAM'

  const rawRecs: Array<{ key: string; target: 'launch' | 'setting'; value: string | number | boolean; reason: string }> = []
  const addLaunch = (key: keyof LaunchOptions, value: string | number | boolean, reason: string) =>
    rawRecs.push({ key, target: 'launch', value, reason })
  const addSetting = (key: string, value: string, reason: string) =>
    rawRecs.push({ key, target: 'setting', value, reason })

  // Console profile & resolution
  if (goal === 'vram_safe' || lowVram) {
    addLaunch('console', 'series-s', 'Keeps base VRAM around 5.40 GB so 8 GB cards avoid PCIe paging hitches.')
  } else if (highVram && goal === 'balanced') {
    addLaunch('console', 'series-x', 'Your VRAM headroom comfortably supports the Series X profile.')
  }

  // Upscaler & Frame Gen
  const up = isNvidia ? 'dlss' : 'fsr'
  addSetting('upscaler', up, isNvidia ? 'Uses NVIDIA DLSS Tensor cores for best image clarity and FPS.' : 'Uses FidelityFX Super Resolution.')
  if (goal === 'performance') {
    addSetting('upscaler_mode', 'performance', 'Maximizes base frame rate with minimal visual loss.')
  } else if (goal === 'vram_safe') {
    addSetting('upscaler_mode', 'balanced', 'Reduces internal buffer footprint while preserving crisp detail.')
  } else {
    addSetting('upscaler_mode', lowVram ? 'quality' : 'quality', 'Best balance of native sharpness and ~1.4+ GB VRAM headroom at 1080p.')
  }

  if (isNvidia) {
    addSetting('reflex', 'on', 'Reduces input latency and stabilizes frame queueing.')
  }

  if (goal === 'steady') {
    addSetting('frame_rate', lowVram ? '35' : '40', 'Locks frame pacing via Luma hybrid spin-sleep timer to eliminate drops and thermal spikes.')
    addSetting('frame_generation', 'off', 'Keeps pure native rendered frames with zero extra FG VRAM overhead.')
  } else if (goal === 'performance' && isNvidia) {
    addSetting('frame_generator', 'dlss', 'Enables native Streamline DLSS Frame Generation.')
    addSetting('frame_generation', '2x', 'Doubles perceived fluidity while staying inside 8 GB budget (+0.45 GB).')
    addLaunch('useMfgUnlocker', true, 'Enables built-in MFG-Unlocker for DLSS FG support.')
  } else if (goal === 'balanced' && isNvidia && !lowVram) {
    addSetting('frame_generator', 'dlss', 'Enables native Streamline DLSS Frame Generation.')
    addSetting('frame_generation', '2x', 'Smooth 2x frame generation with ample VRAM headroom.')
  }

  // Memory-heavy experimental features
  if (lowVram || goal === 'vram_safe' || goal === 'steady') {
    addSetting('ray_reconstruction', 'off', 'Saves ~0.90 GB VRAM — biggest stutter prevention win on 8 GB GPUs.')
    addSetting('neural_rendering', 'off', 'Saves ~0.80 GB VRAM to keep total usage below usable DXGI budget.')
    addLaunch('dlssKeepSr', 'off', 'Releases idle DLSS SR context if RR is ever toggled on.')
    addLaunch('adaptiveMipLimits', false, 'Prevents 4x texture burst requests that spike 8 GB VRAM.')
  }

  // Engine threading & stutter control
  addLaunch('prepareMode', 'full', 'Pre-warms shaders and driver pipelines before gameplay for zero first-visit stutter.')
  addLaunch('lazyPipelines', false, 'Keeps eager pipeline preload on for smoothest traversal.')
  addLaunch('asyncCompute', true, 'Runs compute queues concurrently on D3D12 for higher 1% lows.')

  if (isHybridOrManyCore) {
    addLaunch('bgEcores', true, 'Offloads decompression and in-world compiles to E-cores, keeping P-cores clean.')
    addLaunch('thinThreads', 5, 'Avoids throttling command-list translators to 3 on 8P+16E non-SMT CPUs.')
    addLaunch('subrenderWorkers', 7, 'Uses 7 of your fast P-core lanes for city geometry recording.')
    addLaunch('sendPrepParts', 3, 'Splits large GPU submits into 3 dependency-closed groups for better overlap.')
    addLaunch('inWorldPipelineWorkers', 2, 'Caps background shader compiles during play to eliminate CPU spikes.')
  } else if (cores >= 12) {
    addLaunch('thinThreads', 4, 'Balanced translator thread count for 6C/12T CPUs.')
    addLaunch('subrenderWorkers', 6, 'Avoids oversubscribing recording threads.')
    addLaunch('inWorldPipelineWorkers', 2, 'Limits background compilation spikes in-world.')
  } else {
    addLaunch('thinThreads', 3, 'Prevents translator threads from starving title workers.')
    addLaunch('inWorldPipelineWorkers', 1, 'Minimal background compile overhead during play.')
  }

  if (goal === 'steady') {
    addLaunch('submitAhead', true, 'Moves queue submits off the main title thread to smooth frame-time spikes.')
    addLaunch('hitchMs', 50, 'Logs any frame interval over 50 ms so remaining hitches are easy to catch.')
  } else {
    addLaunch('hitchMs', 65, 'Standard diagnostic threshold for long frame intervals.')
  }

  // Build diff against current state
  const changes: SmartChange[] = []
  for (const rec of rawRecs) {
    const current = rec.target === 'launch'
      ? state.config.launch[rec.key as keyof LaunchOptions]
      : settingValue(rec.key)
    const fromStr = formatVal(current)
    const toStr = formatVal(rec.value)
    if (fromStr.toLowerCase() === toStr.toLowerCase()) continue
    changes.push({
      key: rec.key,
      label: labelFor(rec.key),
      target: rec.target,
      from: fromStr,
      to: toStr,
      rawValue: rec.value,
      reason: rec.reason,
    })
  }

  // Compute optimization score (0..100)
  const penalty = Math.min(changes.length * 6, 48)
  const score = Math.max(40, 100 - penalty)
  const summary = changes.length === 0
    ? 'Your current configuration already matches the optimal Luma profile for this hardware.'
    : `Detected ${changes.length} setting${changes.length === 1 ? '' : 's'} that can improve stability, VRAM headroom, or frame pacing.`

  return { goal, score, tier, bottleneck, vramGb, usableVramGb, isNvidia, isBlackwell, isHybridOrManyCore, changes, summary }
}

export function applySmartPlan(plan: SmartPlan): void {
  const undoLaunch: Partial<LaunchOptions> = {}
  const undoSettings: Values = {}
  let touchedLaunch = false
  let touchedSettings = false

  for (const ch of plan.changes) {
    if (ch.target === 'launch') {
      const k = ch.key as keyof LaunchOptions
      ;(undoLaunch as Record<string, unknown>)[k] = state.config.launch[k]
      ;(state.config.launch as unknown as Record<string, unknown>)[k] = ch.rawValue
      touchedLaunch = true
    } else {
      undoSettings[ch.key] = settingValue(ch.key)
      const val = String(ch.rawValue)
      state.pendingSettingWrites[ch.key] = val
      if (val === 'default') delete state.values[ch.key]
      else state.values[ch.key] = val
      touchedSettings = true
    }
  }

  lastUndo = { launch: undoLaunch, settings: undoSettings }
  dismissedPlan = false
  if (touchedLaunch) void saveConfig(t('Smart Tuner applied')).catch(() => undefined)
  if (touchedSettings) void flushSettingWrites(t('Smart Tuner applied'))
  setNotice(t('Applied {0} Smart Tuner optimizations.', plan.changes.length))
}

export function undoSmartPlan(): void {
  if (!lastUndo) return
  if (Object.keys(lastUndo.launch).length) {
    Object.assign(state.config.launch, lastUndo.launch)
    void saveConfig(t('Smart Tuner reverted')).catch(() => undefined)
  }
  if (Object.keys(lastUndo.settings).length) {
    for (const [k, v] of Object.entries(lastUndo.settings)) {
      state.pendingSettingWrites[k] = v
      if (v === 'default') delete state.values[k]
      else state.values[k] = v
    }
    void flushSettingWrites(t('Smart Tuner reverted'))
  }
  lastUndo = null
  setNotice(t('Reverted Smart Tuner changes.'))
}

export function renderSmartTuner(): string {
  const hw = state.hardware
  const plan = buildSmartPlan(hw, activeGoal)
  const goals: { id: SmartGoal; label: string }[] = [
    { id: 'balanced', label: 'Balanced' },
    { id: 'steady', label: 'Zero Hitches (35+ FPS)' },
    { id: 'performance', label: 'Max FPS' },
    { id: 'vram_safe', label: '8 GB VRAM Safe' },
  ]

  const gpuName = hw?.gpu ?? 'Detecting GPU…'
  const cpuThreads = hw?.logicalCores ? `${hw.logicalCores} threads` : 'Unknown CPU'
  const archLabel = (hw?.arch ?? 'unknown').toUpperCase()

  return `<div class="luma-smart-wrap">
    <div class="luma-smart-hero">
      <div class="luma-smart-hero-copy">
        <span class="luma-eyebrow">LUMA SMART TUNER · HARDWARE ENGINE</span>
        <h2 class="luma-serif-title">Adaptive Optimization</h2>
        <p class="luma-smart-lead">${esc(plan.summary)}</p>
        <div class="luma-spec-pills">
          <span class="luma-pill-tag">${esc(gpuName)}</span>
          <span class="luma-pill-tag">${plan.vramGb.toFixed(1)} GB VRAM (${plan.usableVramGb.toFixed(2)} GB usable)</span>
          <span class="luma-pill-tag">${esc(archLabel)}</span>
          <span class="luma-pill-tag">${esc(cpuThreads)}</span>
        </div>
        <div class="luma-bottleneck-note">
          <strong>${tx('Primary Bottleneck')}:</strong> ${esc(plan.bottleneck)} · <strong>${tx('Tier')}:</strong> ${esc(plan.tier)}
        </div>
      </div>
      <div class="luma-score-ring-card" aria-label="Optimization score ${plan.score}%">
        <div class="luma-halftone-ring" aria-hidden="true"></div>
        <div class="luma-score-inner">
          <span class="luma-score-num">${plan.score}</span>
          <span class="luma-score-pct">%</span>
          <span class="luma-score-label">FIT SCORE</span>
        </div>
      </div>
    </div>

    <div class="luma-goal-bar" role="group" aria-label="Optimization goal">
      ${goals.map(g => `<button type="button" class="luma-goal-pill${g.id === activeGoal ? ' is-active' : ''}" data-smart-goal="${g.id}">${tx(g.label)}</button>`).join('')}
    </div>

    ${dismissedPlan ? `<div class="luma-smart-empty">
      <p>${tx('Keeping your current configuration. Switch goals or re-run analysis anytime.')}</p>
      <button type="button" class="btn sm" data-action="smart-rescan">${icons.refresh}<span>${tx('Show Recommendations')}</span></button>
    </div>` : plan.changes.length === 0 ? `<div class="luma-smart-empty is-optimal">
      <p>${tx('All settings are already tuned to the optimal Luma profile.')}</p>
      ${lastUndo ? `<button type="button" class="btn sm" data-action="smart-undo">${icons.revert}<span>${tx('Undo Last Apply')}</span></button>` : ''}
    </div>` : `<div class="luma-diff-card">
      <div class="luma-diff-head">
        <h3>${tx('Proposed Changes')} <span class="luma-diff-count">${plan.changes.length}</span></h3>
        <div class="luma-diff-actions">
          ${lastUndo ? `<button type="button" class="btn sm ghost" data-action="smart-undo">${icons.revert}<span>${tx('Undo')}</span></button>` : ''}
          <button type="button" class="btn sm ghost" data-action="smart-dismiss">${tx('No, keep current')}</button>
          <button type="button" class="luma-btn-white" data-action="smart-apply">${icons.spark}<span>${tx('Yes, apply all')}</span></button>
        </div>
      </div>
      <div class="luma-diff-table">
        ${plan.changes.map(ch => `<div class="luma-diff-row">
          <div class="luma-diff-meta">
            <span class="luma-diff-name">${esc(ch.label)}</span>
            <span class="luma-diff-reason">${esc(ch.reason)}</span>
          </div>
          <div class="luma-diff-values">
            <span class="luma-val-from">${esc(ch.from)}</span>
            <span class="luma-val-arrow" aria-hidden="true">→</span>
            <span class="luma-val-to">${esc(ch.to)}</span>
          </div>
        </div>`).join('')}
      </div>
    </div>`}
  </div>`
}
