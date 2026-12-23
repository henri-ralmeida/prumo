import { readFileSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { createTranslator, messages } from './i18n.mjs'
import { taskManualEstimateMinutes, commandMetricsForRun, calculateGain, renderGainPanel, renderManualCoordination, renderSecurityAuditPanel, renderSecurityAuditCards, renderAreaResults, renderFindingProof, renderWeaknessHelp, renderFindingGroups, renderVerdictBadge, verdictClass, verdictLook, renderFindingOverview, renderScenarioResults, renderFindingRow, renderFindingPick, renderTerm } from './dashboard-gains.mjs'
import { createPrumoOnboarding, createGuideDemoFrameController } from './onboarding.mjs'
import { GLOSSARY_NOTICE, SECURITY_GLOSSARY, explainClassification } from './security-glossary.mjs'
import { createGuideDemoData } from './dashboard-guide-demo.mjs'
import { recordedAgentTiming } from './recorded-timing.mjs'
import { isReadyForReview, isReviewRejected } from './review-readiness.mjs'
import { specialistPhaseId } from './task-identifiers.mjs'

export function dashboardWithCatalog(html) {
  // O guia compartilha a identidade das entidades; alterar o SVG real atualiza a demonstracao.
  const roles = { orchNode: ['orchestrator', 'Coordinates the approved plan'], qaNode: ['qa', 'investigating the delivery'], securityNode: ['security', 'investigating the delivery'], planNode: ['planner', 'Turns scope into tasks'], execNode: ['executor', 'Implements and records evidence'], revNode: ['reviewer', 'Verifies independently'] }
  const guideRoles = Object.entries(roles).map(([id, [role, description]]) => {
    const source = html.match(new RegExp('<(?:div|button) id="' + id + '"[^>]*\\bclass="role"[\\s\\S]*?<i class="obar"></i></(?:div|button)>'))?.[0]
    if (!source) throw new Error(`Entidade do dashboard ausente: ${id}`)
    return source.replace(/^<(?:div|button)[^>]*>/, `<button type="button" class="role guide-role role-${role}${['qa', 'security'].includes(role) ? '' : ' live'}" data-guide-role="${role}" aria-pressed="false">`)
      .replace(/<\/(?:div|button)>$/, '</button>').replace(/ id="[^"]*"/g, '')
      .replace(/<span class="os"[^>]*>[\s\S]*?<\/span><\/span>/, `<span class="os" data-i18n="${description}">${description}</span></span>`)
  }).join('')
  const guideConnections = '<svg class="guide-role-connections" viewBox="0 0 732 38" preserveAspectRatio="none" aria-hidden="true">' +
    '<path style="stroke:var(--faint)" d="M366 0V19"/>' +
    [['plan', '#241d3d', 'var(--planning)', 'M366 19H110V38'], ['exec', '#34200f', 'var(--running)', 'M366 19V38'], ['rev', '#12293a', 'var(--review)', 'M366 19H622V38']]
      .map(([role, track, colour, path]) => '<path style="stroke:' + track + '" d="' + path + '"/><path class="s-flow" data-role="' + role + '" style="stroke:' + colour + '" d="' + path.replace('M366 19', 'M366 0V19') + '"/>').join('') + '</svg>'
  const block = '/*PRUMO_I18N_START*/\nconst PRUMO_MESSAGES = ' + JSON.stringify(messages) + '\n' + createTranslator.toString() + '\n/*PRUMO_I18N_END*/'
  // Embedded as plain text and read when a Spec report first needs it, so the size of the dictionary does not delay opening the dashboard.
  const glossaryText = JSON.stringify(SECURITY_GLOSSARY).replace(/[\\']/g, '\\$&').replace(/</g, '\\x3c').replace(/[\u2028\u2029]/g, ' ')
  const glossary = '/*PRUMO_GLOSSARY_START*/\n/* ' + GLOSSARY_NOTICE + ' */\nconst PRUMO_GLOSSARY_TEXT = \'' + glossaryText + '\'\n/*PRUMO_GLOSSARY_END*/'
  const guide = '/*PRUMO_GUIDE_START*/\n' + createGuideDemoData.toString() + '\n' + createGuideDemoFrameController.toString() + '\n' + createPrumoOnboarding.toString() + '\n/*PRUMO_GUIDE_END*/'
  if (!html.includes('/*PRUMO_I18N_START*/')) throw new Error('Dashboard translation marker missing')
  if (!html.includes('/*PRUMO_GAIN_HELPERS_START*/')) throw new Error('Dashboard gain-helper marker missing')
  if (!html.includes('/*PRUMO_GLOSSARY_START*/')) throw new Error('Dashboard glossary marker missing')
  if (!html.includes('/*PRUMO_GUIDE_START*/')) throw new Error('Dashboard onboarding marker missing')
  const helpers = '/*PRUMO_GAIN_HELPERS_START*/\n' +
    [recordedAgentTiming, isReadyForReview, isReviewRejected, taskManualEstimateMinutes, commandMetricsForRun, calculateGain, renderGainPanel, renderManualCoordination, renderSecurityAuditPanel, renderSecurityAuditCards, renderAreaResults, renderFindingProof, renderWeaknessHelp, renderFindingGroups, renderVerdictBadge, verdictClass, verdictLook, renderFindingOverview, renderScenarioResults, renderFindingRow, renderFindingPick, renderTerm, explainClassification, specialistPhaseId].map(fn => fn.toString()).join('\n\n') +
    '\n/*PRUMO_GAIN_HELPERS_END*/'
  return html
    .replace(/\/\*PRUMO_I18N_START\*\/[\s\S]*?\/\*PRUMO_I18N_END\*\//, () => block)
    .replace(/\/\*PRUMO_GAIN_HELPERS_START\*\/[\s\S]*?\/\*PRUMO_GAIN_HELPERS_END\*\//, () => helpers)
    .replace(/\/\*PRUMO_GLOSSARY_START\*\/[\s\S]*?\/\*PRUMO_GLOSSARY_END\*\//, () => glossary)
    .replace(/\/\*PRUMO_GUIDE_START\*\/[\s\S]*?\/\*PRUMO_GUIDE_END\*\//, () => guide)
    .replace(/(<section id="guideMockRoles"[^>]*>)[\s\S]*?<\/section>/, (_match, opening) => opening + guideConnections +
      ['qa', 'security'].map(role => '<svg class="guide-' + role + '-connection" viewBox="0 0 84 2" aria-hidden="true"><path d="M0 1H84"/></svg>').join('') + guideRoles + '</section>')
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const file = new URL('./dashboard.html', import.meta.url)
  const before = readFileSync(file, 'utf8')
  const after = dashboardWithCatalog(before)
  if (process.argv.includes('--write')) writeFileSync(file, after)
  else if (before !== after) throw new Error('Run node scripts/build-dashboard.mjs --write after editing translations')
}
