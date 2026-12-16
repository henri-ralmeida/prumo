export function createGuideDemoFrameController(frames, onState = () => {}) {
  const cache = { board: false, results: false, security: false }
  let active = null, target = null, generation = 0
  function focus(mode) {
    const frame = frames[mode]
    if (active !== mode || !cache[mode]) return
    if (typeof frame.contentWindow?.prumoGuideDemo?.focus !== 'function') {
      cache[mode] = false
      onState(mode, 'error')
      return
    }
    try {
      frame.contentWindow.prumoGuideDemo.focus(target)
      onState(mode, 'ready')
    } catch {
      onState(mode, 'error')
    }
  }
  function show(mode, nextTarget) {
    if (!frames[mode]) return
    if (active && active !== mode) onState(active, 'idle')
    active = mode; target = nextTarget
    if (cache[mode]) return focus(mode)
    onState(mode, 'loading')
    const frame = frames[mode]
    if (frame.dataset.guideLoading === 'true') return
    const started = generation
    frame.dataset.guideLoading = 'true'
    frame.onload = () => {
      if (started !== generation) return
      delete frame.dataset.guideLoading
      cache[mode] = true
      if (active === mode) focus(mode)
      else onState(mode, 'idle')
    }
    frame.src = '?guide-demo=' + mode
  }
  function stop({ dispose = false } = {}) {
    if (active) onState(active, 'idle')
    active = null; target = null
    if (!dispose) return
    generation += 1
    for (const mode of Object.keys(frames)) {
      const frame = frames[mode]
      frame.onload = null
      frame.removeAttribute('src')
      delete frame.dataset.guideLoading
      cache[mode] = false
      onState(mode, 'idle')
    }
  }
  return { show, stop }
}

export function createPrumoOnboarding({ root, launcher, document, window, translate = value => value,
  showDemo = () => {}, stopDemos = () => {}, syncMotion = () => {} }) {
  if (!root || !launcher || !document) return null
  const find = id => root.querySelector(id)
  const title = find('#guideTitle'), description = find('#guideDescription')
  const count = find('#guideCount'), stepTitle = find('#guideStepTitle'), announcement = find('#guideAnnouncement')
  const previous = find('#guidePrevious'), next = find('#guideNext'), skip = find('#guideSkip')
  const invitation = document.querySelector('#guideInvitation')
  const invitationOpen = document.querySelector('#guideInvitationOpen')
  const invitationDismiss = document.querySelector('#guideInvitationDismiss')
  const intro = find('#guideIntroPanel'), roles = find('#guideMockRoles')
  const graph = find('#guideExamplePanel'), gain = find('#guideGainPanel'), command = find('#guideCommandPanel')
  const steps = [
    { title: 'Why use Prumo?', heading: 'Overview', panel: 'intro', description: 'An approved plan becomes visible work: clear dependencies, coordinated agents and independent review before completion.', target: 'intro' },
    { title: 'People and roles', heading: 'Entities', panel: 'roles', demos: [
      { title: 'The orchestrator', description: 'The Orchestrator discusses scope and coordinates the work.', target: 'orchestrator' },
      { title: 'The planner', description: 'The Planner records the approved plan as tasks.', target: 'planner' },
      { title: 'The executor', description: 'The Executor works on authorized tasks and records evidence.', target: 'executor' },
      { title: 'The reviewer', description: 'The Reviewer independently checks the result.', target: 'reviewer' },
      { title: 'Spec Security', description: 'After delivery, Spec Security reviews the approved scope with your consent. Open its shield beside the Orchestrator to see its status and report.', target: 'security' },
      { title: 'Spec QA', description: 'Spec QA tests the whole delivery the way a user would. When the report is ready, tick the findings and use Investigate and copy. Each finding is proven in an isolated copy, and only the real ones enter phase FQA as corrections.', target: 'qa' },
    ] },
    { title: 'Spec Entities', heading: 'Spec Entities', panel: 'roles', demos: [
      { title: 'What Spec entities are', description: 'Spec QA and Spec Security are independent specialists outside the build loop. You call them from your main chat; they inspect the delivery without changing code and record a report with evidence.', target: 'specs' },
      { title: 'Spec QA in practice', description: 'Spec QA turns the approved business scope into scenarios and checks them end to end. Ask for it after delivery, or earlier for a partial review of the work in progress.', target: 'qa' },
      { title: 'Spec Security in practice', description: 'Spec Security tests only the approved scope in a local environment and scores each finding with CVSS. An early scan on request is partial; the audit of the finished delivery is still offered.', target: 'security' },
      { title: 'Reading their signals', description: 'A colored status means the report is ready. A pulsing card means there are findings to select: open it, tick them and use Investigate and copy. Then paste the prompt in the main chat. The card stays lit while the findings are proven and until the corrections finish.', target: 'signals' },
    ] },
    { title: 'Explore this dashboard', heading: 'Dashboard', panel: 'board', demos: [
      { title: 'Phases and tasks', description: 'Phases organize the plan. Task IDs identify the work; their colors show the current state. Click a phase or a task.', target: 'board' },
      { title: 'Filters and counts', description: 'Try the filters. They change the visible cards; completed totals exclude skipped tasks and preserve the full plan.', target: 'filters' },
      { title: 'Maximum simultaneous agents', description: 'The default is 3 simultaneous agents per run, shared by discussion, planning, execution and review. Open the agents control to change it. Apply to all runs updates current runs and saves the default for future runs on this computer; leave it unchecked to change only the selected run.', target: 'agents' },
      { title: 'Task card', description: 'Click a task to read its summary, validation, dependencies and stage waiver history. Only your explicit choice can dispense stages. Completion by user decision releases dependencies and identifies the dispensed stages; it is not a validation verdict.', target: 'card' },
      { title: 'Progress and activity', description: 'Green counts completed tasks. The other colored segments show discussion, planning, execution and review in progress, without increasing completion.', target: 'activity' },
      { title: 'Security audit cards', description: 'After delivery is DONE, an independent audit can run with your approval. It has its own results panel and no task cards or task filters. Only correction tasks approved in the main chat, after the report finishes, enter planning, execution and independent review.', target: 'security' },
    ] },
    { title: 'Run results', heading: 'Results', panel: 'results', demos: [
      { title: 'Gain with Prumo', description: 'Compare the full baseline with measured parallel activity and the separate manual coordination estimate.', target: 'gain' },
      { title: 'Recorded agent activity', description: 'Discussion, Planning, Execution and Review count only evidenced activity. Waiting time is excluded.', target: 'times' },
      { title: 'Manual coordination estimate', description: 'Planning, execution and review dispatches use a fixed assumption of 3 minutes per command. Expand the list to inspect the count.', target: 'commands' },
    ] },
    { title: 'Start here', heading: 'How to use', panel: 'command', description: 'First create and approve a plan in your coding environment’s planning mode. Then start Prumo to turn that approved plan into a task graph.', target: 'command' },
  ]
  let stepIndex = 0, demoIndex = 0, dismissed = true
  let fullscreenOwned = false, fullscreenPending = false
  let pendingDemo = null, pendingFrame = null, demoGeneration = 0
  let shownMode = null, shownTarget = null
  function cancelPendingDemo() {
    demoGeneration += 1
    if (pendingFrame !== null) window.cancelAnimationFrame?.(pendingFrame)
    pendingFrame = null
    pendingDemo = null
  }
  function scheduleDemo(mode, target) {
    pendingDemo = { mode, target }
    if (pendingFrame !== null) return
    const generation = ++demoGeneration
    pendingFrame = window.requestAnimationFrame(() => {
      pendingFrame = null
      const latest = pendingDemo
      pendingDemo = null
      if (generation !== demoGeneration || dismissed || !latest) return
      if (shownMode === latest.mode && shownTarget === latest.target) return
      shownMode = latest.mode; shownTarget = latest.target
      showDemo(latest.mode, latest.target)
    })
  }
  function stopDemo(dispose = false) {
    const active = shownMode !== null || pendingDemo !== null
    cancelPendingDemo()
    shownMode = shownTarget = null
    if (active || dispose) stopDemos({ dispose })
  }
  const store = (value) => { try { window.localStorage.setItem('prumoOnboardingDismissed', value) } catch {} }
  const saved = () => { try { return window.localStorage.getItem('prumoOnboardingDismissed') === 'true' } catch { return false } }
  const forced = () => {
    try { return new URLSearchParams(window.location?.search ?? '').get('onboarding') === 'first-run' }
    catch { return false }
  }
  const demo = () => steps[stepIndex].demos?.[demoIndex] ?? steps[stepIndex]
  const mark = (node, on) => node?.classList?.toggle('prumo-guide-target', Boolean(on))
  function render() {
    const content = demo(), demos = steps[stepIndex].demos
    title.textContent = translate(content.title)
    description.textContent = translate(content.description)
    stepTitle.textContent = translate(steps[stepIndex].heading)
    count.textContent = demos
      ? translate('Step {0} of {1} — demo {2} of {3}', stepIndex + 1, steps.length, demoIndex + 1, demos.length)
      : translate('Step {0} of {1}', stepIndex + 1, steps.length)
    announcement.textContent = `${count.textContent}: ${title.textContent}. ${description.textContent}`
    previous.disabled = stepIndex === 0 && demoIndex === 0
    previous.textContent = translate('back')
    next.textContent = translate(stepIndex === steps.length - 1 ? 'finish guide' : 'next')
    const panel = steps[stepIndex].panel
    const roleStep = panel === 'roles', boardStep = panel === 'board', resultsStep = panel === 'results'
    intro.hidden = panel !== 'intro'
    roles.hidden = !roleStep
    graph.hidden = !boardStep
    gain.hidden = !resultsStep
    command.hidden = panel !== 'command'
    for (const role of roles?.querySelectorAll('[data-guide-role]') ?? []) {
      const spec = ['qa', 'security'].includes(role.dataset.guideRole)
      // The overview of the specialists lights both together; a single specialist pulses as on the dashboard when its findings are ready.
      const selected = roleStep && (role.dataset.guideRole === content.target || spec && ['specs', 'signals'].includes(content.target))
      mark(role, selected)
      role.setAttribute('aria-pressed', String(selected))
      if (spec) {
        const working = selected && content.target === 'specs'
        role.classList.toggle('live', working)
        role.classList.toggle('findings-ready', selected && !working)
        const status = role.querySelector?.('.os')
        const key = working ? role.dataset.guideRole === 'qa' ? 'checking business flows' : 'Auditing locally' : selected ? 'Report ready' : 'idle'
        // The dashboard re-translates every [data-i18n] node on refresh, so the key must follow the shown status.
        if (status) { status.textContent = translate(key); status.dataset.i18n = key }
      }
    }
    if (boardStep || resultsStep) scheduleDemo(boardStep ? content.target === 'security' ? 'security' : 'board' : 'results', content.target)
    else stopDemo()
    root.scrollTop = 0
    syncMotion()

  }

  function nextStep() {
    const demos = steps[stepIndex].demos
    if (demos && demoIndex < demos.length - 1) demoIndex += 1
    else if (stepIndex === steps.length - 1) return close()
    else { stepIndex += 1; demoIndex = 0 }
    render()
  }
  function previousStep() {
    if (demoIndex > 0) demoIndex -= 1
    else if (stepIndex > 0) { stepIndex -= 1; demoIndex = (steps[stepIndex].demos?.length ?? 1) - 1 }
    render()
  }
  function hideInvitation(remember = false) {
    if (invitation) invitation.hidden = true
    document.documentElement?.classList?.remove('guide-inviting')
    if (remember) store('true')
  }
  function invite() {
    if (!invitation) return
    invitation.hidden = false
    document.documentElement?.classList?.add('guide-inviting')
    positionInvitation()
  }
  function positionInvitation() {
    if (!invitation || invitation.hidden) return
    const bottom = launcher.getBoundingClientRect?.().bottom
    if (Number.isFinite(bottom) && invitation.style) invitation.style.top = `${bottom + 12}px`
  }
  function leaveFullscreen() {
    if (fullscreenOwned && document.fullscreenElement === root && document.exitFullscreen) {
      try { Promise.resolve(document.exitFullscreen()).catch(() => {}) } catch {}
    }
    fullscreenOwned = false
  }
  function enterFullscreen() {
    if (!root.requestFullscreen || document.fullscreenElement) return
    fullscreenPending = true
    try {
      Promise.resolve(root.requestFullscreen()).then(() => {
        fullscreenPending = false
        if (document.fullscreenElement !== root) return
        fullscreenOwned = true
        if (root.hidden) leaveFullscreen()
      }, () => { fullscreenPending = false })
    } catch { fullscreenPending = false }
  }
  function open() {
    hideInvitation(true)
    dismissed = false
    stepIndex = 0; demoIndex = 0
    render()
    root.hidden = false
    root.classList.add('presenting')
    syncMotion()
    launcher.setAttribute('aria-expanded', 'true')
    next.focus?.()
    enterFullscreen()
  }
  function close() {
    if (dismissed) return
    dismissed = true
    root.hidden = true
    stopDemo(true)
    root.classList.remove('presenting')
    launcher.setAttribute('aria-expanded', 'false')
    store('true')
    leaveFullscreen()
    launcher.focus?.()
  }
  launcher.addEventListener('click', open)
  window.addEventListener?.('resize', positionInvitation)
  invitationOpen?.addEventListener('click', open)
  invitationDismiss?.addEventListener('click', () => { hideInvitation(true); launcher.focus?.() })
  previous.addEventListener('click', previousStep)
  next.addEventListener('click', nextStep)
  skip.addEventListener('click', close)
  for (const role of roles?.querySelectorAll('[data-guide-role]') ?? []) role.addEventListener('click', () => {
    const shows = step => step.panel === 'roles' && step.demos.some(item => item.target === role.dataset.guideRole)
    // A click stays in the current roles step when that step explains the entity.
    if (!shows(steps[stepIndex])) stepIndex = steps.findIndex(shows)
    demoIndex = steps[stepIndex].demos.findIndex(item => item.target === role.dataset.guideRole)
    render()
  })
  document.addEventListener('fullscreenchange', () => {
    if (fullscreenPending && document.fullscreenElement === root) fullscreenOwned = true
    else if (fullscreenOwned && document.fullscreenElement !== root) {
      fullscreenOwned = false
      // Abrir documentação em outra aba pode encerrar a tela cheia sem encerrar o guia.
    }
  })
  document.addEventListener('keydown', event => {
    if (root.hidden) return
    if (event.key === 'Escape') { event.preventDefault?.(); close(); return }
    if (event.target !== root && !root.contains?.(event.target)) return
    if (event.target?.isContentEditable || event.target?.closest?.('[contenteditable="true"]') ||
        ['INPUT', 'SELECT', 'TEXTAREA'].includes(event.target?.tagName)) return
    if (event.key === 'ArrowLeft') { event.preventDefault?.(); previousStep() }
    if (event.key === 'ArrowRight') { event.preventDefault?.(); nextStep() }
  })
  render()
  launcher.setAttribute('aria-expanded', 'false')
  if (forced() || !saved()) invite()
  return { open, close, refreshGains: () => {}, refreshRunAvailability: () => {} }
}
